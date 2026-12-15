import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startDialog } from './server.mjs';
import { localAgentEnvironment } from './agent-selection.mjs';
import { openStore } from './store.mjs';
import { prepareWorkspace, workspaceFile } from './workspace.mjs';

test('Mac sandbox locates the installed agents without redirecting their home to the user profile',
  {skip:process.platform !== 'darwin'}, () => {
  const { HOME, APP_SANDBOX_CONTAINER_ID } = process.env;
  const container = join(tmpdir(),'samereply-container');
  try {
    process.env.APP_SANDBOX_CONTAINER_ID = 'app.samereply.store';
    process.env.HOME = container;
    const env = localAgentEnvironment();
    assert.equal(env.PATH.split(':')[0],join(userInfo().homedir,'.local','bin'));
    assert.equal(env.HOME,container);
  } finally {
    for (const [key,value] of Object.entries({HOME,APP_SANDBOX_CONTAINER_ID})) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('Store startup registers both subscription translators without activating one', async t => {
  const root = mkdtempSync(join(tmpdir(),'samereply-store-providers-'));
  const profile = join(root,'Profile');
  let service;
  t.after(async () => {
    await service?.stop();
    rmSync(root,{recursive:true,force:true});
  });
  await prepareWorkspace(profile,null);
  service = await startDialog({profile,port:0,resume:false,storeKit:{},sessionToken:Buffer.from('store-test'),
    voiceData:join(root,'Voice'),allowVoiceInstall:true});
  const response = await fetch(service.origin+'/api/status',{headers:{'X-Dialog-Session':'store-test'}});
  const status = await response.json();
  assert.equal(status.storeAvailable,true);
  assert.equal(status.voiceInstall,'idle');
  assert.ok(status.codexLogin);
  assert.equal(status.translatorReady,false);
  assert.deepEqual(status.claude,{selection:null});
  assert.deepEqual(status.antigravity,{selection:null});
  assert.ok(status.openai && status.claudeApi && status.geminiApi);
});

test('review chat translates, validates edits and simulates delivery without real channels', async t => {
  const token = 'review-test';
  const demo = await startDialog({ demoLocale:'en', sessionToken:Buffer.from(token), port:0,
    storeKit:{request:() => assert.fail('The review demo must not use StoreKit')} });
  t.after(() => demo.stop());
  const req = (path, body) => fetch(demo.origin+'/api'+path, { method:body ? 'POST' : 'GET',
    headers:{ 'X-Dialog-Session':token, 'Content-Type':'application/json', Origin:demo.origin }, body:JSON.stringify(body) });
  const json = async (path,body) => {
    const res = await req(path,body);
    const data = await res.json();
    assert.equal(res.status,200,JSON.stringify(data));
    return data;
  };
  assert.equal((await fetch(demo.origin+'/api/status')).status,403);
  const { demo:{ id,samples }, whatsapp, email, storeAvailable } = await json('/status');
  assert.equal(storeAvailable,false);
  assert.equal((await req('/store/buy',{})).status,403);
  assert.equal(whatsapp.state,'idle');
  assert.equal(email.state,'idle');
  const board = await json('/board');
  assert.deepEqual(board.contacts.map(c => c.id),[id]);
  const first = (await json('/chats/'+id)).messages[0];
  assert.equal(first.left_text,'Hi! When can I pick up my order?');
  for (const path of ['/whatsapp/connect','/email/discover','/email/connect','/translation/device/start','/contacts']) {
    assert.equal((await req(path,{})).status,403);
  }
  assert.equal((await req(`/contacts/${id}/draft`,{ text:'Attached', attachments:[{ name:'private.txt',base64:'eA==' }] })).status,403);
  const draft = text => json(`/contacts/${id}/draft`,{ text });
  const translate = row => json(`/drafts/${row.id}/translate`,{ revision:row.revision });
  const initial = await translate(await draft(samples[0]));
  assert.equal(initial.right_text,'Tu pedido estará listo el viernes.');
  const edit = await json(`/contacts/${id}/draft`,{ text:samples[1]+' Thanks!', previous:{ id:initial.id,revision:initial.revision } });
  const ready = await translate(edit);
  assert.equal(ready.right_text,'Tu pedido estará listo el sábado. ¡Gracias!');
  const sent = await json(`/drafts/${ready.id}/send`,{ revision:ready.revision, checkRoute:true });
  assert.equal(sent.state,'sent');
  assert.ok((await json('/chats/'+id)).messages.some(m => m.left_text === 'Great, thank you!'));
  const unsupported = await draft('Not a demo phrase.');
  assert.equal((await req(`/drafts/${unsupported.id}/translate`,{revision:unsupported.revision})).status,422);
  const next = await startDialog({ demoLocale:'en', sessionToken:Buffer.from(token), port:0 });
  t.after(() => next.stop());
  const nextBoard = await (await fetch(next.origin+'/api/board',{headers:{'X-Dialog-Session':token}})).json();
  assert.equal(nextBoard.contacts.length,1);
  assert.notEqual(nextBoard.contacts[0].id,id);
});

test('packaged SameReply on Mac opens the review chat and uses the production composer',
  { skip:!process.env.SAMEREPLY_REVIEW_APP || !process.env.BROWSER_DRIVER, timeout:30_000 }, async t => {
    const { _electron } = await import(process.env.BROWSER_DRIVER);
    const root = mkdtempSync(join(tmpdir(),'samereply-review-test-'));
    t.after(() => rmSync(root,{recursive:true,force:true}));
    const profile = join(root,'Profile');
    await prepareWorkspace(profile,null);
    const store = openStore(workspaceFile(profile));
    try { store.setSetting('guide_state','hidden'); }
    finally { store.close(); }
    const app = await _electron.launch({ executablePath:join(process.env.SAMEREPLY_REVIEW_APP,'Contents/MacOS/SameReply'),
      env:{...process.env,DIALOG_DESKTOP_TEST_ROOT:root}, timeout:10_000 });
    t.after(() => app.close());
    const board = await app.firstWindow();
    board.setDefaultTimeout(6000);
    await board.locator('#store-settings:not([hidden])').waitFor({state:'attached'});
    assert.equal(await board.locator('#about-license').getAttribute('hidden'),null);
    const status = await board.evaluate(async () => (await (await fetch('/api/status')).json()));
    assert.equal(status.storeAvailable,true);
    assert.equal(status.voiceInstall,'idle');
    assert.ok(status.codexLogin);
    assert.equal(status.translatorReady,false);
    assert.deepEqual(status.antigravity,{selection:null});
    assert.deepEqual(status.claude,{selection:null});
    assert.ok(status.openai && status.geminiApi && status.claudeApi);
    await board.locator('#settings-open').click();
    await board.locator('#privacy-open').click();
    await board.locator('#privacy-dialog [data-close]').click();
    await board.locator('#openai-open').click();
    const methods = board.locator('#openai-dialog input[name="openai-method"]:visible');
    await methods.first().waitFor();
    assert.deepEqual((await methods.evaluateAll(items => items.map(item => item.value))).sort(),['antigravity','chatgpt','claude']);
    await board.locator('#method-key').click();
    assert.deepEqual((await methods.evaluateAll(items => items.map(item => item.value))).sort(),['api','claude-api','gemini-api']);
    await board.locator('#openai-dialog').press('Escape');
    await board.locator('#settings [data-close]').first().click();
    const opened = app.waitForEvent('window',{ timeout:6000 });
    await board.locator('#review-open').click();
    const demo = await opened;
    demo.setDefaultTimeout(6000);
    const messages = demo.locator('#messages');
    await messages.getByText('Hi! When can I pick up my order?',{exact:true}).waitFor();
    await demo.locator('#review-samples button').first().click();
    await demo.waitForFunction(() => document.getElementById('compose-translation').value === 'Tu pedido estará listo el viernes.');
    const arrow = demo.locator('#create-draft');
    await demo.locator('#compose-text').fill('Your order will be ready on Saturday.');
    assert.equal(await arrow.getAttribute('data-ready'),null);
    await demo.waitForFunction(() => document.getElementById('compose-translation').value === 'Tu pedido estará listo el sábado.');
    await demo.locator('#create-draft[data-ready]').click();
    await messages.getByText('Great, thank you!',{exact:true}).waitFor();
    assert.deepEqual(await board.evaluate(async () => (await (await fetch('/api/board')).json()).contacts),[]);
    const closed = demo.waitForEvent('close');
    await demo.locator('.chat-close').click();
    await closed;
  });
