import assert from 'node:assert/strict';
import { createCipheriv, createHash, createHmac } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { switchVoiceModel, voiceInstaller } from './voice-install.mjs';
import { createVoiceRecognition } from './voice.mjs';
import { cppVoice } from './voice-cpp.mjs';
import { createApp } from './server.mjs';
import { openStore } from './store.mjs';
import { createCodexTranslation, deviceCode } from './translate.mjs';
import { codexRuntime } from './codex-runtime.mjs';
import { createEmail, parseIncomingEmail, replyOptions } from './email.mjs';
import { findMailConfig, isPublicMailAddress } from './email-discovery.mjs';
import { createOpenAITranslation } from './openai-translation.mjs';
import { createAntigravityTranslation } from './antigravity.mjs';
import { createClaudeTranslation } from './claude-translation.mjs';
import { createKeyTranslation } from './key-translation.mjs';
import { DisconnectReason, encodeSyncdPatch, getMediaKeys, makeEventBuffer, newLTHashState, proto } from '@whiskeysockets/baileys';
import { applyWhatsAppReceipts, createWhatsApp, downloadAttachment, incomingMessage, readWhatsAppContacts, sendWhatsAppMessage } from './whatsapp.mjs';
import { exportWorkspace, prepareWorkspace, restoreWorkspace, workspaceFile } from './workspace.mjs';
import { messageAge } from './public/chat-time.js';
import { languages } from './public/languages.js';
import { externalMethods } from './public/providers.js';
import { maxIncomingTranslationChars } from './public/message-limits.js';

const waitForTranslation = (page,text) =>
  page.waitForFunction(expected => document.getElementById('compose-translation').value === expected,text);

async function fixture(t, { timeout = false, translateRequest, login = 'Logged in using ChatGPT', liveCodex = false, codex, createDirect, createAntigravity, createClaude, createKeys,
  discoverMail = async () => null, recognizeVoice, installVoice, sessionToken, waContacts = [], waGroups = [], waStatus = { state:'idle' }, database = ':memory:', createMail, storeKit, websiteLicense } = {}) {
  const store = openStore(database);
  if (!store.getSetting('language_preferences')) store.setLanguagePreferences({ primary:'ru',fluent:['en'] });
  const sent = [], requests = [], mailed = [];
  let hooks, emailHooks, status = waStatus, mailbox = { state:'idle' };
  store.setCodexConfigured(true);
  const cwd = liveCodex ? mkdtempSync(join(tmpdir(), 'dialog-codex-browser-')) : undefined;
  const translation = createCodexTranslation({ configured: store.codexConfigured, setConfigured: store.setCodexConfigured,
    cwd, run: liveCodex ? undefined : async ({ args, input }) => {
      if (args[0] === 'login') return login;
      assert.ok(args.includes('--ephemeral'));
      assert.ok(args.includes('mcp_servers={}'));
      assert.ok(args.includes('shell_tool'));
      const payload = JSON.parse(input);
      assert.equal(Object.hasOwn(payload, 'number'), false);
      requests.push(payload);
      if (translateRequest) return await translateRequest(payload);
      const answer = { 'Привет':'Hola', 'Привет, как дела?':'Hola, ¿cómo estás?', 'Todo bien!':'Всё хорошо!' }[payload.message];
      return JSON.stringify({ translation: answer ?? 'OK' });
    } });
  const service = createApp({ store, translation, codex, direct:createDirect?.(store), antigravity:createAntigravity?.(store), claude:createClaude?.(store),
    ...createKeys?.(store), discoverMail, recognizeVoice, installVoice, sessionToken, storeKit, websiteLicense, transport: handlers => {
    hooks = handlers;
    return {
      status: () => status,
      connect() { status = { state: 'connected', number: '+12025550100' }; hooks.change(); },
      disconnect() { status = { state: 'idle' }; hooks.change(); },
      async groups() {
        if (status.state !== 'connected') throw Object.assign(new Error('WhatsApp disconnected'),{ status:409 });
        return waGroups;
      },
      async contacts() {
        if (status.state !== 'connected') throw Object.assign(new Error('WhatsApp disconnected'), { status:409 });
        return { contacts:waContacts, withoutNumber:2 };
      },
      async send(number, body, claim, thread, files) {
        assert.equal(status.state, 'connected');
        if (files.length > 1) {
          const batch = { number, body, files, wire:[] };
          sent.push(batch);
          return sendWhatsAppMessage({ user:{ id:'12025550100@s.whatsapp.net' },
            async sendMessage(_jid, payload, { messageId, quoted }) {
              if (timeout && batch.wire.length) throw new Error('timeout');
              batch.wire.push({ payload, messageId, ...(quoted ? { quoted } : {}) });
            },
          }, number, body, files, ids => { batch.ids = ids; claim(ids); }, hooks.onReceipt, thread);
        }
        claim('out-' + sent.length);
        sent.push({ number, body, ...(thread ? { thread } : {}), ...(files[0] ? { file:files[0] } : {}) });
        if (timeout) throw new Error('timeout');
      },
    };
  }, emailTransport: handlers => {
    emailHooks = handlers;
    if (createMail) return createMail(handlers,store);
    return {
      status: () => mailbox,
      connect(input) { mailbox = { state:'connected', address:input.address }; },
      async send(address, body, claim, thread, files) {
        assert.equal(mailbox.state, 'connected');
        claim('mail-' + mailed.length);
        mailed.push({ address, body, thread:{ ...thread }, ...(files.length ? { files } : {}) });
      },
    };
  } });
  const server = service.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let stopped = false;
  async function stop() {
    if (stopped) return;
    stopped = true;
    await service.stopVoiceInstall();
    service.closeStreams();
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
    await service.mail.stop?.();
    await service.waitForIncoming();
    store.close();
    if (cwd) rmSync(cwd, { recursive:true, force:true });
  }
  t.after(stop);
  const url = `http://127.0.0.1:${server.address().port}`;
  async function call(path, body, code = 200) {
    if (path === '/contacts' && body) body = { right_lang:'es', ...body };
    const headers = sessionToken ? { 'X-Dialog-Session':sessionToken.toString() } : {};
    const res = await fetch(`${url}/api${path}`, body === undefined ? { headers } : {
      method:'POST', headers:{ ...headers,origin:url, 'Content-Type':'application/json' }, body:JSON.stringify(body),
    });
    const value = await res.json();
    assert.equal(res.status, code, JSON.stringify(value));
    return value;
  }
  return { call, stop, url, sent, mailed, requests, hooks, emailHooks, store, waitForIncoming:service.waitForIncoming, closeStreams:service.closeStreams };
}
const inbound = { number:'+12025550101', name:'Client', body:'Todo bien!', providerId:'incoming-1', timestamp:Date.now() + 2000 };

async function storeFixture(t,options = {},websiteLicense) {
  const sim = { owned:false, elapsed:0, date:new Date(2026,11,11,23,59), mode:'ok', mail:0 };
  const storeKit = {
    today:() => sim.date,
    clock:() => sim.elapsed,
    async request(action) {
      if (action === 'access') return { owned:sim.owned };
      if (action === 'product') return { status:'product',price:'4,99 €',owned:sim.owned };
      return sim.shop(action);
    },
    ...options,
  };
  const f = await fixture(t,{storeKit:websiteLicense ? undefined : storeKit,
    websiteLicense:websiteLicense && {today:storeKit.today,...websiteLicense},createMail:() => ({
    status:() => ({state:'connected'}),
    async send(address,text,claim,thread) {
      sim.thread = thread;
      claim('mail-'+ ++sim.mail);
      if (sim.mode !== 'ok') throw Object.assign(new Error('SMTP'),{status:502,smtpRejected:sim.mode==='error'});
    },
  })});
  await f.call('/whatsapp/connect',{});
  const wa = await f.call('/contacts',{name:'Ana',number:inbound.number,right_lang:'ru'});
  const email = await f.call('/contacts',{name:'Mail',email:'ana@example.com',right_lang:'ru'});
  const draft = contact => f.call('/contacts/'+contact.id+'/draft',{text:'Тест'});
  const send = (row,ticket,status) => f.call('/drafts/'+row.id+'/send',{revision:row.revision,checkRoute:true,ticket},status);
  const first15 = async () => {
    for (let n=1;n<=15;n++) assert.equal((await send(await draft(n%2 ? wa : email))).state,'sent');
    assert.equal(f.sent.length,8);
  };
  return { ...f,sim,wa,email,draft,send,first15 };
}

test('the countdown keeps the email thread approved at the green arrow', async t => {
  const f = await storeFixture(t);
  await f.first15();
  const receive = subject => f.emailHooks.onMessage({ email:f.email.email, providerId:subject,
    mailId:'<'+subject+'@example.com>',subject,body:'Вопрос' });
  receive('Booking');
  const draft = await f.draft(f.email);
  const { delay } = await f.send(draft);
  receive('Invoice');
  f.sim.elapsed += 15000;
  assert.equal((await f.send(draft,delay.ticket)).state,'sent');
  assert.equal(f.sim.thread.mail_id,'<Booking@example.com>');
  assert.equal(f.sim.thread.subject,'Booking');
  await f.send(draft,delay.ticket,409);
});

for (const channel of ['Mac App Store','Direct download']) {
test(channel+': mixed channels, 15/16/17, cancel, one-shot ticket, failed and uncertain sends, local midnight', async t => {
  const adapter = channel === 'Direct download' ? {clock:()=>sim.elapsed,request:async()=>({owned:sim.owned})} : undefined;
  const {first15,sim,wa,email,draft,send,call,hooks,sent} = await storeFixture(t,{},adapter);
  sim.mode = 'error';
  const rejected = await draft(email);
  await send(rejected,undefined,502);
  await call('/drafts/'+rejected.id+'/delete',{revision:rejected.revision});
  sim.mode = 'timeout';
  assert.equal((await send(await draft(email))).state,'uncertain');
  sim.mode = 'ok';
  hooks.onMessage(inbound);
  hooks.onExternalMessage({...inbound,providerId:'external'});
  await first15();
  const a = await draft(wa);
  const first = await send(a);
  assert.equal(first.delay.remaining,15000);
  await call('/store/cancel',{ticket:first.delay.ticket});
  sim.elapsed += 17000;
  await send(a,first.delay.ticket,409);
  assert.equal(sent.length,8);
  const {delay} = await send(a);
  assert.equal(delay.remaining,15000);
  sim.elapsed += 14999;
  assert.equal((await send(a,delay.ticket)).delay.remaining,1);
  sim.elapsed++;
  assert.equal((await send(a,delay.ticket)).state,'sent');
  await send(a,delay.ticket,409);
  assert.equal(sent.length,9);
  const b = await draft(email);
  const other = (await send(b)).delay;
  assert.equal(other.remaining,15000);
  sim.elapsed += 15000;
  assert.equal((await send(b,other.ticket)).state,'sent');
  sim.owned = true;
  assert.equal((await send(await draft(wa))).state,'sent');
  sim.owned = false;
  sim.date = new Date(2026,11,12,0,0);
  for (let i=0;i<15;i++) assert.equal((await send(await draft(wa))).state,'sent');
  assert.equal((await send(await draft(email))).delay.remaining,15000);
});
}

test('Mac App Store: late receipts count once, survive restart and deletion, and a late failure releases the slot', () => {
  const tmp = mkdtempSync(join(tmpdir(),'samereply-daily-'));
  const file = join(tmp,'test.sqlite');
  let store = openStore(file);
  try {
    const count = store.trackDailySends();
    store.setLanguagePreferences({primary:'ru',fluent:[]});
    const c = store.createContact(inbound.number,'Ana',null,'ru');
    const row = store.draft(c.id,'Тест',[]);
    store.claim(row.id,row.revision,'one');
    store.uncertain(row.id);
    assert.equal(count(),0);
    store.receipt('one','sent');
    store.receipt('one','delivered');
    store.receipt('one','read');
    assert.equal(count(),1);
    const other = store.draft(c.id,'Второе',[]);
    store.claim(other.id,other.revision,'two');
    store.sent(other.id);
    assert.equal(count(),2);
    store.receipt('two','failed');
    assert.equal(count(),1);
    store.exit(c.id,'delete');
    store.close();
    store = openStore(file);
    assert.equal(store.trackDailySends()(),1);
  } finally { store.close(); rmSync(tmp,{recursive:true,force:true}); }
});

test('Mac App Store: purchase, redeem and restore freeze the current send and unlock the next only if verified', async t => {
  const {first15,sim,wa,draft,send,call,sent} = await storeFixture(t);
  await first15();
  for (const action of ['buy','redeem','restore']) {
    sim.owned = false;
    const row = await draft(wa);
    const {delay:{ticket}} = await send(row);
    sim.elapsed += 3000;
    const started = Promise.withResolvers(), finish = Promise.withResolvers();
    sim.shop = name => { started.resolve(name); return finish.promise; };
    const shopping = call('/store/'+action,{ticket});
    assert.equal(await started.promise,action);
    sim.elapsed += 30000;
    await send(row,ticket,409);
    sim.owned = true;
    finish.resolve({owned:true});
    assert.equal((await shopping).remaining,12000);
    sim.elapsed += 11999;
    assert.equal((await send(row,ticket)).delay.remaining,1);
    sim.elapsed++;
    assert.equal((await send(row,ticket)).state,'sent');
    assert.equal((await send(await draft(wa))).state,'sent');
  }
  assert.equal(sent.length,14);
  sim.owned = false;
  sim.shop = () => ({status:'pending',owned:false});
  assert.equal((await call('/store/buy',{})).owned,false);
  assert.ok((await send(await draft(wa))).delay);
});

test('Mac App Store: the real fifteen-second countdown sends the edited translation once, even after a double click',
  {skip:!process.env.BROWSER_DRIVER,timeout:32000}, async t => {
  const f = await storeFixture(t,{clock:() => performance.now()});
  await f.first15();
  await f.call('/contacts/'+f.wa.id,{left_lang:'ru',right_lang:'es'});
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4500);
  await page.goto(f.url);
  await page.locator('#chat-list').getByRole('button',{name:/Ana/}).click();
  await page.locator('#compose-text').fill('Привет');
  await page.locator('#create-draft').click();
  await waitForTranslation(page,'Hola');
  await page.locator('#compose-translation').fill('Hola, Ana');
  const start = performance.now();
  await page.locator('#create-draft[data-ready]').dblclick();
  await page.locator('#delay-count').waitFor();
  assert.equal(f.sent.length,8);
  await page.locator('#delay-result').getByText('Отправлено',{exact:true}).waitFor({timeout:20000});
  assert.ok(performance.now()-start >= 15000);
  assert.equal(f.sent.length,9);
  assert.equal(f.sent.at(-1).body,'Hola, Ana');
});

test('a service without a billing adapter never gates sends or exposes purchase operations', async t => {
  const f = await fixture(t);
  assert.equal((await f.call('/status')).storeAvailable,false);
  assert.equal((await fetch(f.url+'/api/store/buy',{method:'POST',headers:{
    'Content-Type':'application/json',origin:f.url},body:'{}'})).status,404);
  await f.call('/whatsapp/connect',{});
  const c = await f.call('/contacts',{number:inbound.number,right_lang:'ru'});
  for (let n=0;n<32;n++) {
    const draft = await f.call('/contacts/'+c.id+'/draft',{text:'Без паузы'});
    assert.equal((await f.call('/drafts/'+draft.id+'/send',{revision:draft.revision})).state,'sent');
  }
  assert.equal(f.sent.length,32);
});

test('Chrome: a click beside a window closes it, a click or a text drag inside does not', {skip:!process.env.BROWSER_DRIVER}, async t => {
  const f = await storeFixture(t);
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(f.url);
  const open = () => page.evaluate(() => document.getElementById('settings').open);
  await page.click('#settings-open');
  const box = await page.locator('#settings').boundingBox();
  await page.mouse.click(box.x+10,box.y+10);
  assert.equal(await open(),true);
  await page.mouse.move(box.x+10,box.y+10);
  await page.mouse.down();
  await page.mouse.move(5,5);
  await page.mouse.up();
  assert.equal(await open(),true);
  await page.mouse.click(5,5);
  assert.equal(await open(),false);
});

test('Chrome: the logo and About say what Plus is and name the matching action', {skip:!process.env.BROWSER_DRIVER}, async t => {
  let access = { owned:false, status:'access' };
  const f = await storeFixture(t,{},{ async request() { return access; }, pass:() => undefined });
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(f.url);
  const paid = Date.now()+20*86400000;
  for (const [reply,line,button] of [
    [{},'Бесплатная версия','Подключить Plus'],
    [{owned:true,subscription:true,expiresAt:paid},'Plus активен · оплачен до','Управление подпиской'],
    [{owned:true,subscription:true,prepaid:true,expiresAt:paid},'Plus активен · оплачен до','Продлить на месяц'],
    [{owned:true,expiresAt:paid},'Plus по промокоду · Осталось: 20',null],
    [{owned:true,expiresAt:null},'Plus активирован навсегда',null],
  ]) {
    access = { owned:false, status:'access', ...reply };
    await page.click('#about-open');
    await page.locator('#about-plus-status',{hasText:line}).waitFor();
    // Two states share a line, so wait for the button of this one.
    if (button) await page.locator('#about-license',{hasText:button}).waitFor();
    assert.equal(await page.locator('#brand-plus').isVisible(),access.owned);
    assert.equal(await page.locator('#about-plus').isVisible(),access.owned);
    assert.equal(await page.locator('#about-license').isVisible(),!!button);
    if (button) assert.equal(await page.locator('#about-license').textContent(),button);
    assert.equal(await page.locator('#about-site').getAttribute('href'),'https://samereply.com/ru/');
    if (process.env.PLUS_SHOTS && reply.subscription && !reply.prepaid) await page.screenshot({path:process.env.PLUS_SHOTS});
    await page.keyboard.press('Escape');
  }
});

test('Chrome: website support and updates, one startup check, manual check and expired access',
  {skip:!process.env.BROWSER_DRIVER,timeout:25000}, async t => {
  let owned = false, response = 'license';
  const messages = [];
  const f = await fixture(t,{websiteLicense:{async request(action,input) {
    if (action === 'feedback') { messages.push(input); return {status:response}; }
    return {owned,enabled:true,status:'product'};
  }}});
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1024,height:710}});
  const errors = [];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(4500);
  await page.addInitScript(()=>{
    window.calls = [];
    window.dialogDesktop = {onPracticeClosed(){}, async desktopUpdate(method,version) {
      window.calls.push([method,version]);
      if (method === 'startup') return {status:'available',version:'0.1.3',critical:true,notes:{ru:'Исправление'}};
      if (method === 'install') return {status:'blocked'};
      return {status:'license'};
    }};
  });
  await page.goto(f.url);
  await page.locator('#update-notice').waitFor();
  if (await page.locator('#welcome-guide').isVisible()) await page.locator('#guide-later').click();
  await page.locator('#update-open').click();
  assert.equal(await page.locator('#update-notes').innerText(),'Исправление');
  await page.locator('#update-install').click();
  await page.getByText(/Обновление скачано/).waitFor();
  await page.locator('#update-close').click();
  await page.locator('#about-open').click();
  await page.locator('#update-check').click();
  await page.locator('#license-choose').waitFor();
  await page.locator('#delay-close').click();
  await page.keyboard.press('Escape');
  await page.locator('#settings-open').click();
  await page.locator('#settings-update-check').click();
  await page.locator('#license-choose').waitFor();
  await page.locator('#delay-close').click();
  await page.keyboard.press('Escape');
  await page.locator('#help-open').click();
  await page.locator('#feedback-open').click();
  await page.locator('#license-help').waitFor();
  assert.equal(await page.locator('#license-help').getAttribute('href'),'https://samereply.com/ru/support');
  assert.equal(await page.locator('#feedback-form').isVisible(),false);
  await page.locator('#delay-close').click();
  owned = true;
  await page.locator('#feedback-open').click();
  const form = page.locator('#feedback-form');
  await form.locator('input').fill('me@example.test');
  await form.locator('select').selectOption('suggestion');
  await form.locator('textarea').fill('Мой текст');
  await form.locator('button[type=submit]').click();
  await page.getByText(/нужна действующая лицензия/).waitFor();
  assert.equal(await form.locator('textarea').inputValue(),'Мой текст');
  response = 'sent';
  await form.locator('button[type=submit]').click();
  await page.getByText(/Обращение отправлено/).waitFor();
  assert.deepEqual(messages[1],{email:'me@example.test',message:'Мой текст',topic:'suggestion',lang:'ru'});
  assert.equal(await form.locator('textarea').inputValue(),'');
  assert.deepEqual(await page.evaluate(()=>window.calls.map(([name,version])=>version || name)),['startup','0.1.3','check','check']);
  assert.deepEqual(errors,[]);
});

test('Chrome: Dodo is independent of Telegram in five languages; card activation never sends the draft',
  {skip:!process.env.BROWSER_DRIVER,timeout:30000}, async t => {
  const visits = [];
  let enabled = false, cardPending = false, owned = false;
  const f = await storeFixture(t,{},{
    async request(action,amount) {
      if (action === 'card') { visits.push(amount); cardPending = true; }
      if (action === 'card-check') { cardPending = false; owned = true; }
      return {owned,card:true,enabled,delivery:true,cardPending,status:cardPending ? 'cardOpen' : 'product'};
    },
  });
  await f.first15();
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1024,height:650}});
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(f.url);
  await page.locator('#settings-open').click();
  const card = page.locator('#license-card');
  for (const [lang,label] of [['en','Pay by card'],['es','Pagar con tarjeta'],['pt','Pagar com cartão'],['fr','Payer par carte'],['ru','Оплатить картой']]) {
    await page.locator('#interface-language').selectOption(lang);
    await page.locator('html[lang^="'+lang+'"]').waitFor();
    await page.locator('#license-open').click();
    await page.locator('#license-choose').click();
    await card.waitFor();
    assert.ok((await card.innerText()).includes(label));
    const copy = await page.locator('#send-delay').innerText();
    assert.match(copy,/Dodo Payments/);
    assert.doesNotMatch(copy,/discount|descuento|desconto|réduction|скидк/i);
    assert.doesNotMatch(copy,/Tribute/);
    if (lang !== 'ru') assert.doesNotMatch(copy,/[а-яё]/i);
    assert.equal(await page.locator('#license-delivery').isVisible(),false);
    assert.equal(await page.locator('#license-checkout').isVisible(),false);
    await page.keyboard.press('Escape');
  }
  enabled = true;
  await page.locator('#settings [data-close]').first().click();
  await page.locator('#chat-list').getByRole('button',{name:/Ana/}).click();
  const input = page.locator('#compose-text');
  await input.fill('16');
  await page.locator('#create-draft[data-ready]').click();
  await page.locator('#license-choose').click();
  await page.locator('#license-checkout').waitFor();
  assert.equal(await page.locator('#license-checkout').innerText(),'Оплатить через Tribute (Telegram) · $5 за месяц');
  assert.deepEqual(visits,[]);
  await card.click();
  await page.locator('#license-check').waitFor();
  assert.equal(await page.locator('#delay-footer').isVisible(),false);
  assert.equal(await page.locator('#license-draft').isVisible(),true);
  assert.equal(await page.locator('#license-delivery').isVisible(),false);
  await page.locator('#delay-store-status').getByText(/Бессрочная лицензия/).waitFor({timeout:8500});
  await page.clock.install();
  await page.clock.fastForward(17000);
  await page.locator('#delay-close').click();
  assert.deepEqual(visits,[5]);
  assert.equal(await input.inputValue(),'16');
  assert.equal(f.sent.length,8);
  assert.deepEqual(errors,[]);
});

test('Chrome: Dodo and Tribute LinkHub are alternative checkouts in the same window in all five languages',
  {skip:!process.env.BROWSER_DRIVER,timeout:25000}, async t => {
  const visits = [];
  const f = await fixture(t,{websiteLicense:{async request(action,dollars) {
    if (action === 'buy' || action === 'card') visits.push([action,dollars]);
    return {owned:false,enabled:true,card:true,delivery:true,status:action==='buy' ? 'checkout' : 'product'};
  }}});
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1024,height:650}});
  page.setDefaultTimeout(4500);
  await page.goto(f.url);
  await page.locator('#settings-open').click();
  const dialog = page.locator('#send-delay');
  for (const lang of ['en','es','pt','fr','ru']) {
    await page.locator('#interface-language').selectOption(lang);
    await page.locator('html[lang^="'+lang+'"]').waitFor();
    await page.locator('#license-open').click();
    await dialog.locator('#license-choose').click();
    const buttons = dialog.locator('#license-options button:visible');
    assert.equal(await buttons.count(),2);
    const [card,telegram] = await buttons.allTextContents();
    assert.match(card,/Dodo.*(\$ ?5|5 \$)/);
    assert.match(telegram,/Tribute.*Telegram.*(\$5 за месяц|\$5 for a month|US\$5 por un mes|US\$ 5 por um mês|5 \$ US pour un mois)/);
    if (lang !== 'ru') assert.doesNotMatch(await dialog.innerText(),/[а-яё]/i);
    const box = await dialog.boundingBox();
    for (const button of await buttons.all()) {
      const rect = await button.boundingBox();
      assert.ok(rect.y >= box.y && rect.y+rect.height <= box.y+box.height,lang+': both payment methods visible before scrolling');
    }
    assert.deepEqual(visits,[]);
    if (lang !== 'ru') await page.keyboard.press('Escape');
  }
  await dialog.getByRole('button',{name:'Оплатить через Tribute (Telegram) · $5 за месяц',exact:true}).click();
  await dialog.locator('#license-key:enabled').waitFor();
  assert.deepEqual(visits,[['buy',5]]);
});

test('Chrome: Dodo checks on return from the browser even after closing the license dialog',
  {skip:!process.env.BROWSER_DRIVER,timeout:15000}, async t => {
  let cardPending = false, owned = false;
  const f = await fixture(t,{websiteLicense:{async request(action) {
    if (action === 'card') cardPending = true;
    if (action === 'card-check' && cardPending) { cardPending = false; owned = true; }
    return {owned,card:true,cardPending,status:cardPending ? 'cardOpen' : 'product'};
  }}});
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4500);
  await page.goto(f.url);
  await page.locator('#settings-open').click();
  await page.locator('#license-open').click();
  await page.locator('#license-choose').click();
  await page.locator('#license-card').click();
  await page.locator('#license-check').waitFor();
  await page.locator('#delay-close').click();
  assert.equal(owned,false);
  const checked = page.waitForResponse(r => r.url().endsWith('/license/card-check'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await checked;
  assert.equal(owned,true);
  assert.equal(await page.locator('#send-delay').isVisible(),false);
});

test('Chrome: Tribute starts only on confirmation, shows only the starting price, keeps key entry when sales are off',
  {skip:!process.env.BROWSER_DRIVER,timeout:25000}, async t => {
  const visits = [];
  let enabled = true;
  const f = await fixture(t,{websiteLicense:{async request(action,dollars) {
    if (action === 'buy') visits.push(dollars);
    return {enabled,delivery:enabled,owned:false,status:!enabled ? 'unconfigured' : action === 'buy' ? 'checkout' : 'product'};
  }}});
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1024,height:650}});
  page.setDefaultTimeout(4500);
  await page.goto(f.url);
  await page.locator('#settings-open').click();
  const open = page.locator('#license-open');
  const checkout = page.locator('#license-checkout');
  const close = page.locator('#delay-close');
  for (const [lang,label,free,refund] of [
    ['en','Go to Tribute',/are free/,/After you cancel.*refunds.*required by law/],
    ['es','Ir a Tribute',/gratuitas/,/Después de cancelar.*reembolsos.*la ley/],
    ['pt','Ir para o Tribute',/gratuitas/,/Após o cancelamento.*reembolso.*em lei/],
    ['fr','Aller sur Tribute',/gratuites/,/Après la résiliation.*remboursement.*la loi/],
    ['ru','Перейти в Tribute',/доступны бесплатно/,/После отмены.*Возврат средств.*законодательством/],
  ]) {
    await page.locator('#interface-language').selectOption(lang);
    await page.locator('html[lang^="'+lang+'"]').waitFor();
    await open.click();
    await page.locator('#license-key:visible').waitFor();
    assert.equal(await page.locator('#delay-title').innerText(),'SameReply Plus');
    assert.match(await page.locator('#license-summary').innerText(),/SameReply Plus.*15/);
    const price = {ru:'$5 в месяц',en:'$5 a month',es:'US$5 por mes',pt:'US$ 5 por mês',fr:'5 $ US par mois'}[lang];
    assert.equal(await page.locator('#license-choose').innerText(),'SameReply Plus · '+price);
    const delivery = page.locator('#license-delivery');
    await delivery.waitFor();
    assert.match(await delivery.innerText(),/\? .+ Telegram$/);
    assert.ok(await delivery.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),lang);
    assert.doesNotMatch(await page.locator('#send-delay').innerText(),/Supporter|Patron|\$10|\$20/);
    assert.equal(await checkout.isVisible(),false);
    await page.locator('#license-choose').click();
    await checkout.waitFor();
    const once = {ru:'$5 за месяц',en:'$5 for a month',es:'US$5 por un mes',pt:'US$ 5 por um mês',fr:'5 $ US pour un mois'}[lang];
    assert.equal(await checkout.innerText(),label+' · '+once);
    assert.equal(await page.locator('#license-options button:visible').count(),1);
    assert.match(await page.locator('#delay-terms').innerText(),/\b15\b.*\b15\b/);
    const instructions = await page.locator('#license-options').innerText();
    assert.match(instructions,/Telegram/);
    assert.match(await page.locator('#license-benefit').innerText(),free);
    assert.match(await page.locator('#license-refund').innerText(),refund);
    const terms = await page.locator('#license-refund').boundingBox();
    const button = await checkout.boundingBox();
    const dialog = await page.locator('#send-delay').boundingBox();
    assert.ok(terms.y >= dialog.y && terms.y+terms.height <= button.y &&
      button.y+button.height <= dialog.y+dialog.height,lang+': refund terms and checkout visible before scrolling');
    assert.doesNotMatch(instructions,/Standard|Supporter|Patron|\$10|\$20/);
    if (lang !== 'ru') assert.doesNotMatch(instructions,/[а-яё]/i);
    await page.keyboard.press('Escape');
  }
  await open.click();
  await page.locator('#license-choose').click();
  await checkout.waitFor();
  assert.deepEqual(visits,[]);
  await checkout.click();
  await page.locator('#license-key:enabled').waitFor();
  assert.deepEqual(visits,[5]);
  await close.click();
  enabled = false;
  await open.click();
  await page.locator('#delay-store-status').getByText(/Покупка пока недоступна/).waitFor();
  assert.equal(await checkout.isVisible(),false);
  await page.locator('#license-key:enabled').waitFor();
  assert.deepEqual(visits,[5]);
  assert.equal(f.sent.length,0);
});

test('Chrome: one key field with sales closed, timed or lifetime licenses, expiry restores the delay and keeps drafts',
  {skip:!process.env.BROWSER_DRIVER,timeout:25000}, async t => {
  let expiresAt, owned = false;
  const now = Date.parse('2026-12-12T12:00:00Z');
  const actions = [];
  const f = await storeFixture(t,{},{
    async request(action,key) {
      actions.push(action);
      if (action === 'activate') {
        if (key === 'invalid') return {status:'invalid',owned:false};
        owned = true;
        expiresAt = key === 'trial' ? now+7*86400000 : null;
      }
      return {enabled:false,owned,expiresAt,status:owned?'owned':'unconfigured'};
    },
  });
  await f.first15();
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.install({time:now});
  page.setDefaultTimeout(4000);
  await page.goto(f.url);
  await page.locator('#chat-list').getByRole('button',{name:/Ana/}).click();
  const box = page.locator('#compose-text'), arrow = page.locator('#create-draft');
  const field = page.locator('#license-key'), close = page.locator('#delay-close');
  const status = page.locator('#delay-store-status');
  await box.fill('Не отправлять');
  await arrow.click();
  await page.getByRole('button',{name:'Ввести ключ или промокод'}).click();
  await page.locator('#license-draft').waitFor();
  assert.equal(await page.locator('#delay-footer').isVisible(),false);
  const enter = async value => {
    await field.fill(value);
    await page.locator('#license-form button').click();
  };
  await enter('invalid');
  await status.getByText(/не подошёл/).waitFor();
  await enter('trial');
  await status.getByText(/Пробная лицензия.*7 дней/).waitFor();
  assert.equal(await field.isVisible(),false);
  await page.clock.fastForward(6*86400000);
  await status.getByText(/Пробная лицензия.*1 день/).waitFor();
  await close.click();
  assert.equal(await box.inputValue(),'Не отправлять');
  assert.equal(f.sent.length,8);
  await page.locator('#settings-open').click();
  await page.locator('#license-open').click();
  await status.getByText(/Пробная лицензия.*1 день/).waitFor();
  owned = false;
  await page.clock.fastForward(86400000);
  await field.waitFor();
  await enter('gift');
  await status.getByText('Бессрочная лицензия · Активирована').waitFor();
  assert.equal(await page.locator('#license-choose').isVisible(),false);
  assert.equal(actions.includes('buy'),false);
  assert.equal(f.sent.length,8);
});

test('Chrome: a subscription can be managed and moved, a lapsed one says why, and phones need Plus',
  {skip:!process.env.BROWSER_DRIVER,timeout:20000}, async t => {
  let state = {enabled:true,card:true,owned:true,subscription:true,status:'owned',expiresAt:Date.now()+20*86400000};
  const actions = [];
  const f = await fixture(t,{websiteLicense:{async request(action) {
    actions.push(action);
    return action === 'key' ? {...state,key:'SR-TEST-KEY'} : state;
  }}});
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1024,height:760}});
  page.setDefaultTimeout(4500);
  await page.addInitScript(() => {
    const phone = {devices:[],count:0,limit:3,paused:false,locked:true,events:[]};
    window.dialogDesktop = {onPracticeClosed(){},phonePairingStatus:async()=>phone,
      onPhonePairingStatus(fn){window.setPhone=change=>fn({...phone,...change});}};
  });
  await page.goto(f.url);
  await page.locator('#settings-open').click();
  const status = page.locator('#delay-store-status');
  await page.locator('#license-open').click();
  await status.getByText('Подписка SameReply Plus активна.').waitFor();
  assert.equal(await page.locator('#license-choose').isVisible(),false);
  await page.getByRole('button',{name:'Управлять подпиской'}).click();
  await page.getByRole('button',{name:'Показать ключ для переноса'}).click();
  await status.getByText(/SR-TEST-KEY/).waitFor();
  assert.deepEqual(actions.filter(a => ['manage','key'].includes(a)),['manage','key']);
  await page.locator('#delay-close').click();
  state = {...state,prepaid:true,expiresAt:new Date(2027,0,27,12).getTime()};
  await page.locator('#license-open').click();
  await status.getByText('SameReply Plus оплачен до 24 января 2027 г.').waitFor();
  await Promise.all([page.waitForResponse(/license\/manage/),page.getByRole('button',{name:'Продлить на месяц'}).click()]);
  await page.locator('#license-manage:visible').waitFor();
  // Coming back from Tribute shows the added month at once.
  state = {...state,expiresAt:new Date(2027,1,27,12).getTime()};
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await status.getByText(/оплачен до 24 февраля 2027/).waitFor();
  await page.locator('#delay-close').click();
  await page.locator('#phone-plan-note').waitFor();
  state = {enabled:true,card:true,owned:false,ended:'lapsed',status:'product'};
  await page.locator('#phone-connect').click();
  await status.getByText(/Подписка закончилась/).waitFor();
  await page.getByRole('button',{name:'Управлять подпиской'}).waitFor();
  assert.equal(await page.locator('#license-show-key').isVisible(),false);
  assert.equal(await page.locator('#license-choose').isVisible(),true);
});

test('Chrome: Telegram activation opens the license dialog, leaves the 16th unsent and keeps manual entry',
  {skip:!process.env.BROWSER_DRIVER,timeout:20000}, async t => {
  let owned = false;
  const calls = [];
  const f = await storeFixture(t,{},{
    async request(action) {
      calls.push(action);
      return {owned,enabled:true,delivery:true,status:({buy:'checkout',delivery:'delivery'})[action] || 'product'};
    },
  });
  await f.first15();
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  await page.exposeFunction('claim',status => {
    owned = status === 'owned';
    return {owned,status,delivery:true,enabled:true};
  });
  await page.addInitScript(() => {
    window.dialogDesktop = {onPracticeClosed(){},onLicenseLink(fn){window.openLink=fn;},
      claimLicenseLink(){return window.claim(window.statusForLink);}};
  });
  await page.goto(f.url);
  await page.locator('#chat-list').getByRole('button',{name:/Ana/}).click();
  const input = page.locator('#compose-text'), send = page.locator('#create-draft[data-ready]');
  const status = page.locator('#delay-store-status');
  const activate = value => page.evaluate(status=>{window.statusForLink=status;window.openLink();},value);
  await activate('stale');
  await status.getByText(/Ссылка истекла/).waitFor();
  await page.locator('#license-key:enabled').waitFor();
  await page.locator('#delay-close').click();
  await input.fill('16');
  await send.click();
  await page.locator('#license-choose').click();
  await page.locator('#license-checkout').click();
  await page.getByRole('button',{name:'Уже оплатили? Активировать через Telegram',exact:true}).click();
  await status.getByText(/В боте нажмите/).waitFor();
  await activate('owned');
  await status.getByText('Бессрочная лицензия · Активирована').waitFor();
  assert.equal(await page.locator('#license-draft').isVisible(),true);
  assert.equal(await page.locator('#delay-footer').isVisible(),false);
  assert.equal(calls.includes('activate'),false);
  assert.deepEqual(calls.filter(action=>['delivery','buy'].includes(action)),['buy','delivery']);
  await page.clock.install();
  await page.clock.fastForward(17000);
  assert.equal(f.sent.length,8);
  await page.locator('#delay-close').click();
  assert.equal(await input.inputValue(),'16');
  await send.click();
  await page.waitForFunction(()=>!document.querySelector('#compose-text').value);
  assert.equal(f.sent.length,9);
  assert.equal(f.sent.at(-1).body,'16');
  assert.deepEqual(errors,[]);
});

test('Chrome: direct download sends the 16th after fifteen seconds, cancels the 17th for Tribute and keeps the draft',
  {skip:!process.env.BROWSER_DRIVER,timeout:40000}, async t => {
  let owned = false, visits = 0;
  const f = await storeFixture(t,{},{
    async request(action,key) {
      if (action === 'buy') { assert.equal(key,5); visits++; }
      if (action === 'activate') owned = key === 'test-activation';
      return {owned,enabled:true,delivery:true,status:action === 'buy' ? 'checkout' : 'product'};
    },
  });
  await f.first15();
  assert.equal((await f.call('/status')).storeAvailable,false);
  assert.equal((await fetch(f.url+'/api/store/buy',{method:'POST',headers:{
    'Content-Type':'application/json',origin:f.url},body:'{}'})).status,404);
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  await page.locator('#settings-open').click();
  assert.equal(await page.locator('#store-settings').isVisible(),false);
  await page.locator('#license-open').waitFor();
  assert.equal(await page.locator('#codex-method').isVisible(),true);
  await page.locator('#settings [data-close]').first().click();
  await page.locator('#chat-list').getByRole('button',{name:/Ana/}).click();
  const input = page.locator('#compose-text');
  const arrow = page.locator('#create-draft[data-ready]');
  await input.fill('16');
  await arrow.click();
  await page.locator('#delay-count').waitFor();
  await page.locator('#license-choose').waitFor();
  assert.equal(await page.locator('#license-checkout').isVisible(),false);
  assert.doesNotMatch(await page.locator('#send-delay').innerText(),/\$10|\$20/);
  assert.equal(await page.locator('#license-store').isVisible(),false);
  assert.equal(await page.locator('#delay-restore').isVisible(),false);
  await page.locator('#delay-result').getByText('Отправлено',{exact:true}).waitFor({timeout:20000});
  assert.equal(await page.locator('#delay-title').innerText(),'SameReply');
  assert.equal(f.sent.length,9);
  await page.locator('#delay-close').click();
  await input.fill('17');
  await arrow.click();
  await page.locator('#license-choose').click();
  assert.equal(await page.locator('#license-refund').isVisible(),true);
  assert.equal(await page.locator('#license-options button:visible').count(),1);
  assert.equal(await page.locator('#delay-footer').isVisible(),false);
  assert.equal(await page.locator('#license-draft').isVisible(),true);
  assert.equal(visits,0);
  await page.getByRole('button',{name:'Перейти в Tribute · $5 за месяц'}).click();
  await page.locator('#license-key:enabled').waitFor();
  assert.equal(visits,1);
  assert.equal(await page.locator('#delay-footer').isVisible(),false);
  await page.clock.install();
  await page.clock.fastForward(17000);
  assert.equal(f.sent.length,9);
  await page.locator('#license-key').fill('test-activation');
  await page.locator('#license-form button').click();
  await page.locator('#delay-store-status').getByText('Бессрочная лицензия · Активирована',{exact:true}).waitFor();
  await page.locator('#delay-close').click();
  assert.equal(await input.inputValue(),'17');
  await arrow.click();
  await page.waitForFunction(() => document.getElementById('compose-text').value === '');
  assert.equal(f.sent.length,10);
  assert.equal(f.sent.at(-1).body,'17');
});

for (const storeKit of [undefined,{}]) test((storeKit ? 'Mac App Store' : 'Desktop')+': reject activation without consent, including a direct finish request', async t => {
  const model = openAIFixture(t);
  const f = await fixture(t,{ ...model,storeKit });
  f.store.setCodexConfigured(false);
  await f.call('/translation/connect',{},403);
  await f.call('/translation/device/start',{allowTextSharing:'true'},403);
  await f.call(directPath+'/key',{key:apiKey});
  const {token} = await f.call(directPath+'/test',{mode:'api',model:'gpt-api'});
  for (const allowTextSharing of [undefined,false,'true']) {
    await f.call(directPath+'/finish',{token,allowTextSharing},403);
  }
  assert.equal((await f.call('/status')).translatorReady,false);
  assert.equal(model.requests.length,1);
  await f.call(directPath+'/finish',{token,allowTextSharing:true});
  assert.equal((await f.call('/status')).translatorReady,true);
  await f.call(directPath+'/off',{});
  assert.equal((await f.call('/status')).translatorReady,false);
  await f.call('/translation/connect',{allowTextSharing:true});
  assert.equal((await f.call('/status')).translationConfigured,true);
  await f.call('/translation/disconnect',{});
  assert.equal((await f.call('/status')).translationConfigured,false);
});

test('Chrome: Mac App Store asks for opt-in after the sample and before enabling automatic translation',
  {skip:!process.env.BROWSER_DRIVER}, async t => {
  const model = openAIFixture(t);
  const f = await fixture(t,{...model,storeKit:{}});
  f.store.setCodexConfigured(false);
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(f.url);
  await page.locator('#settings-open').click();
  await page.locator('#privacy-open').click();
  await page.locator('#privacy-dialog [data-close]').click();
  assert.equal(await page.locator('#codex-method').isVisible(),false);
  await page.locator('#openai-open').click();
  const next = page.locator('#openai-next');
  await page.click('#chatgpt-codex');
  await page.waitForSelector('#translation-device');
  assert.equal(await page.locator('#translation-device').isDisabled(),true);
  await page.locator('#openai-back').click();
  await page.locator('#method-key').click();
  await page.getByRole('radio',{name:'Свой ключ API OpenAI'}).check();
  await next.click();
  await page.locator('#openai-key').fill(apiKey);
  await next.click();
  await page.getByRole('combobox',{name:'Модель переводчика'}).selectOption('gpt-api');
  await next.click();
  await page.locator('#ai-share').waitFor();
  assert.equal(await next.isDisabled(),true);
  assert.match(await page.locator('#ai-share-text').innerText(),/OpenAI/);
  assert.equal((await f.call('/status')).translatorReady,false);
  await page.locator('#ai-share').check();
  await next.click();
  await page.locator('#openai-dialog').waitFor({state:'hidden'});
  assert.equal((await f.call('/status')).translatorReady,true);
  assert.equal(model.requests.length,1);
});

test('Codex download is unavailable to the browser and Store, even with an installer supplied', async t => {
  for (const options of [{},{storeKit:{},sessionToken:Buffer.from('test-session')}]) {
    const codex = {check:async()=>({installed:false}),install:async()=>assert.fail('unexpected install')};
    const f = await fixture(t,{...options,codex});
    assert.deepEqual(await f.call('/translation/codex'),{installed:false,installable:false});
    const result = await fetch(f.url+'/api/translation/codex/install',{method:'POST',headers:{
      'Content-Type':'application/json',origin:f.url,'X-Dialog-Session':'test-session'},body:'{}'});
    assert.equal(result.status,404);
  }
});

test('Chrome: Codex setup installs only on request, retries a broken download and keeps consent separate',
  {skip:!process.env.BROWSER_DRIVER},async t => {
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(()=>browser.close());
  const sessionToken = Buffer.from('test-session');
  let downloads = 0, installed = false;
  const codex = {
    check:async()=>({installed}),
    async install() {
      if (!downloads++) throw new Error('interrupted');
      installed = true;
    }
  };
  const f = await fixture(t,{...openAIFixture(t),sessionToken,codex});
  f.store.setCodexConfigured(false);
  const page = await browser.newPage({extraHTTPHeaders:{'X-Dialog-Session':sessionToken.toString()}});
  page.setDefaultTimeout(6000);
  await page.goto(f.url);
  await page.click('#settings-open');
  await page.click('#openai-open');
  await page.getByRole('button',{name:'Войти через Codex',exact:true}).click();
  await page.waitForSelector('#codex-install');
  assert.equal(downloads,0);
  assert.ok(!await page.isVisible('#codex-share'));
  await page.click('#codex-install');
  await page.getByText(/Не удалось установить Codex/).waitFor();
  await page.click('#codex-install');
  await page.waitForSelector('#codex-share');
  assert.equal(downloads,2);
  assert.ok(await page.isDisabled('#translation-device'));
  assert.equal((await f.call('/status')).translatorReady,false);
  await page.click('#openai-back');
  await page.click('#chatgpt-codex');
  await page.waitForSelector('#codex-share');
  assert.equal(downloads,2);
});

test('Chrome: verified Codex CLI installs in an isolated folder without an account',
  {skip:!process.env.BROWSER_DRIVER || process.env.SAMEREPLY_TEST_CODEX_DOWNLOAD !== '1',timeout:330000},async t => {
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(()=>browser.close());
  const dir = mkdtempSync(join(tmpdir(),'sr-cli-'));
  const env = {HOME:dir,TMPDIR:dir,PATH:'/usr/bin:/bin'};
  const make = () => codexRuntime(join(dir,'Tools'),{allowInstall:true,env,override:''});
  const codex = make();
  t.after(async()=>{await codex.stop();rmSync(dir,{recursive:true,force:true});});
  const sessionToken = Buffer.from('test-session');
  const f = await fixture(t,{...openAIFixture(t),sessionToken,codex});
  f.store.setCodexConfigured(false);
  const page = await browser.newPage({extraHTTPHeaders:{'X-Dialog-Session':sessionToken.toString()}});
  await page.goto(f.url);
  await page.click('#settings-open');
  await page.click('#openai-open');
  await page.click('#chatgpt-codex');
  await page.click('#codex-install');
  await page.waitForSelector('#codex-share',{timeout:310000});
  assert.equal(make().binary(),join(dir,'Tools','codex'));
  assert.ok((await make().check()).installed);
  assert.equal((await f.call('/status')).translatorReady,false);
});

test('Chrome: six translator methods plus Codex fallback on direct and Store builds', {skip:!process.env.BROWSER_DRIVER}, async t => {
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  for (const storeKit of [undefined,{}]) {
    const f = await fixture(t,{...openAIFixture(t),...keyApiFixture(t),...antigravityFixture(),...claudeFixture(),storeKit});
    f.store.setCodexConfigured(false);
    const page = await browser.newPage({viewport:{width:430,height:520}});
    page.setDefaultTimeout(5000);
    await page.goto(f.url);
    await page.click('#settings-open');
    for (const locale of ['en','es','pt','fr','ru']) {
      await page.selectOption('#interface-language',locale);
      await page.waitForFunction(l => document.documentElement.lang.startsWith(l),locale);
      await page.click('#openai-open');
      for (const [group,values] of [['account',['chatgpt','antigravity','claude']],['key',['api','gemini-api','claude-api']]]) {
        await page.click('#method-'+group);
        const methods = page.locator('#openai-method label:visible');
        assert.deepEqual(await methods.locator('input').evaluateAll(nodes => nodes.map(n => n.value)),values);
        assert.ok(await methods.locator('img').evaluateAll(nodes => nodes.every(n => n.complete && n.naturalWidth > 0)));
        if (locale !== 'ru') assert.doesNotMatch(await page.innerText('#openai-method'),/[а-яё]/i);
        assert.ok(await page.locator('#openai-dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
      }
      await page.click('#method-account');
      await page.waitForSelector('#chatgpt-direct');
      await page.click('#chatgpt-codex');
      await page.waitForSelector('#codex-share');
      await page.waitForSelector('#openai-next',{state:'hidden'});
      assert.ok(await page.isDisabled('#translation-connect'));
      if (locale !== 'ru') {
        assert.doesNotMatch(await page.innerText('#openai-connection'),/[а-яё]/i);
        await page.press('#openai-dialog','Escape');
      }
    }
    await page.check('#codex-share');
    await page.click('#translation-connect');
    await page.waitForSelector('#openai-dialog',{state:'hidden'});
    await page.waitForSelector('#translator-connected');
    assert.equal(await page.innerText('#translator-name'),'ChatGPT · Codex');
    assert.equal(await page.isVisible('#codex-method'),false);
    assert.equal((await f.call('/status')).translatorReady,true);
    await page.click('#openai-manage summary');
    await page.click('#translation-stop');
    await page.waitForSelector('#translator-connected',{state:'hidden'});
    assert.equal((await f.call('/status')).translatorReady,false);
    await page.close();
  }
});

test('Chrome: Store subscription login asks for consent to the selected service before translating',
  {skip:!process.env.BROWSER_DRIVER}, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  for (const [provider, agent, name, model] of [
    ['claude',claudeFixture(),'Claude','sonnet'],
    ['antigravity',antigravityFixture(),'Antigravity','gemini-choice'],
  ]) {
    const f = await fixture(t,{...agent,...openAIFixture(t),storeKit:{}});
    f.store.setCodexConfigured(false);
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(f.url);
    await page.locator('#settings-open').click();
    await page.locator('#openai-open').click();
    await page.locator('#'+provider+'-method input').check();
    const next = page.locator('#openai-next');
    await next.click();
    await next.click();
    await page.getByRole('combobox',{name:'Модель переводчика'}).selectOption(model);
    await page.getByLabel('Уровень размышления').selectOption('high');
    const tested = page.waitForResponse(res => res.url().endsWith('/translation/'+provider+'/test'));
    await next.click();
    const {token} = await (await tested).json();
    await page.locator('#ai-share').waitFor();
    assert.ok((await page.locator('#ai-share-text').innerText()).includes(name));
    assert.equal(await next.isDisabled(),true);
    await f.call('/translation/'+provider+'/finish',{token},403);
    assert.equal((await f.call('/status')).translatorReady,false);
    await page.locator('#ai-share').check();
    await next.click();
    await page.locator('#openai-dialog').waitFor({state:'hidden'});
    const status = await f.call('/status');
    assert.equal(status.externalProvider,provider);
    assert.equal(status[provider].selection.model,model);
    assert.equal(status[provider].selection.effort,'high');
    const contact = await f.call('/contacts',{number:inbound.number});
    f.hooks.onMessage({...inbound,body:'¿Todo bien?'});
    await f.waitForIncoming();
    assert.equal((await f.call('/chats/'+contact.id)).messages[0].left_text,'Всё хорошо?');
    assert.equal(f.requests.length,0);
    assert.equal(f.sent.length,0);
    await page.close();
  }
});

test('Mac App Store: SameReply Plus is one monthly subscription with five localizations', () => {
  const config = JSON.parse(readFileSync(new URL('./mac-store/SameReply.storekit',import.meta.url),'utf8'));
  assert.deepEqual(config.products,[]);
  assert.equal(config.subscriptionGroups.length,1);
  assert.equal(config.subscriptionGroups[0].subscriptions.length,1);
  const [product] = config.subscriptionGroups[0].subscriptions;
  assert.equal(product.productID,'app.samereply.store.plus.monthly');
  assert.equal(product.referenceName,'SameReply Plus');
  assert.equal(product.type,'RecurringSubscription');
  assert.equal(product.recurringSubscriptionPeriod,'P1M');
  assert.equal(product.displayPrice,'4.99');
  assert.deepEqual(product.localizations.map(l=>l.locale).sort(),['en_US','es_ES','fr_FR','pt_BR','ru_RU']);
  for (const entry of product.localizations) {
    assert.equal(entry.displayName,'SameReply Plus');
    assert.match(entry.description,/15/);
  }
});

test('Chrome: Apple test receipt distinguishes a free code from another unlock, with no receipt detail in production',
  {skip:!process.env.BROWSER_DRIVER}, async t => {
  let receipt;
  const f = await storeFixture(t,{request:async () => receipt});
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  await page.locator('#settings-open').click();
  receipt = {status:'product',price:'4,99 €',owned:false};
  for (const lang of ['en','es','pt','fr','ru']) {
    await page.locator('#interface-language').selectOption(lang);
    await page.locator('html[lang^="'+lang+'"]').waitFor();
    await page.getByRole('button',{name:'SameReply Plus',exact:true}).click();
    const dialog = page.getByRole('dialog',{name:'SameReply Plus',exact:true});
    await dialog.getByRole('button',{name:/SameReply Plus.*4,99 €/}).waitFor();
    assert.match(await dialog.locator('#delay-apple-copy').innerText(),/SameReply Plus.*15/);
    assert.doesNotMatch(await dialog.innerText(),/Tribute|Telegram|Remove Send Delay|\$4\.99/);
    assert.equal(await dialog.locator('#license-summary').isVisible(),false);
    assert.equal(await dialog.locator('#license-choose').isVisible(),false);
    await dialog.locator('#delay-close').click();
  }
  for (const [result,expected] of [
    [{owned:true,testFreeCode:false},'Задержка отключена. Тест Apple: бесплатный код не подтверждён.'],
    [{owned:true,testFreeCode:true},'Задержка отключена. Тест Apple: бесплатный код подтверждён.'],
    [{owned:true},'Подписка SameReply Plus активна.'],
    [{owned:false,status:'unverified',testFreeCode:true},'Apple не подтвердила покупку.'],
  ]) {
    receipt = result;
    await page.locator('#store-open').click();
    await page.locator('#send-delay').getByText(expected,{exact:true}).waitFor();
    await page.locator('#delay-close').click();
  }
});

test('Chrome: Mac App Store help opens localized support and About opens only Apple Plus',
  {skip:!process.env.BROWSER_DRIVER}, async t => {
  const f = await storeFixture(t);
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.dialogDesktop = {reviewShortcut:true,onPracticeClosed(){}};
    window.open = url => { window.supportPage = url; };
  });
  await page.goto(f.url);
  if (await page.locator('#welcome-guide').isVisible()) await page.locator('#guide-later').click();
  await page.locator('#help-open').click();
  // Support is part of Plus: without it the button opens the subscription, not the public page.
  await page.locator('#feedback-open').click();
  await page.locator('#send-delay').waitFor();
  assert.equal(await page.locator('#feedback-dialog').isVisible(),false);
  assert.equal(await page.evaluate(() => window.supportPage),undefined);
  await page.locator('#delay-close').click();
  await page.keyboard.press('Escape');
  await page.locator('#about-open').click();
  await page.locator('#about-license').click();
  await page.getByRole('button',{name:'SameReply Plus за 4,99 € в месяц'}).waitFor();
  assert.equal(await page.locator('#delay-restore').isVisible(),true);
  assert.equal(await page.locator('#license-choose').isVisible(),false);
});

test('Chrome: Mac App Store countdown cancels safely, pauses for code entry and sends once without a second click',
  {skip:!process.env.BROWSER_DRIVER,timeout:30000}, async t => {
  const f = await storeFixture(t);
  await f.first15();
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.clock.install();
  await page.goto(f.url);
  await page.locator('#chat-list').getByRole('button',{name:/Ana/}).click();
  const box = page.locator('#compose-text'), arrow = page.locator('#create-draft');
  await box.fill('Мой ответ');
  await arrow.click();
  await page.getByRole('dialog',{name:'SameReply Plus'}).waitFor();
  await page.getByRole('button',{name:'SameReply Plus за 4,99 € в месяц'}).waitFor();
  assert.equal(await page.locator('#license-refund').isVisible(),false);
  assert.equal(await page.locator('#delay-terms').isVisible(),false);
  await page.getByText('Отменить отправку').click();
  assert.equal(await box.inputValue(),'Мой ответ');
  await arrow.click();
  await page.locator('#delay-count').waitFor();
  await page.keyboard.press('Escape');
  await page.clock.fastForward(17000);
  assert.equal(f.sent.length,8);
  await arrow.click();
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  f.sim.shop = name => { started.resolve(name); return finish.promise; };
  f.sim.elapsed += 2000;
  await page.locator('#delay-redeem').click();
  assert.equal(await started.promise,'redeem');
  f.sim.elapsed += 15000;
  await page.clock.fastForward(15000);
  assert.equal(f.sent.length,8);
  finish.resolve({status:'cancelled',owned:false});
  await page.getByText(/Ваше сообщение отправится/).waitFor();
  f.sim.elapsed += 15000;
  await page.clock.fastForward(15000);
  await page.locator('#delay-result').getByText('Отправлено',{exact:true}).waitFor();
  assert.equal(f.sent.at(-1).body,'Мой ответ');
  await page.clock.fastForward(15000);
  assert.equal(f.sent.length,9);
  assert.equal(await box.inputValue(),'');
  await page.locator('#chat-list').getByRole('button',{name:/Mail/}).click();
  await box.fill('Ответ по почте');
  f.sim.mode = 'error';
  await arrow.click();
  await page.locator('#delay-count').waitFor();
  f.sim.elapsed += 15000;
  await page.clock.fastForward(15000);
  await page.locator('#delay-result').getByText('Не удалось отправить',{exact:true}).waitFor();
  assert.equal(await box.inputValue(),'Ответ по почте');
  await page.locator('#delay-close').click();
  f.sim.mode = 'timeout';
  await arrow.click();
  await page.locator('#delay-count').waitFor();
  f.sim.elapsed += 15000;
  await page.clock.fastForward(15000);
  await page.locator('#delay-result').getByText('Отправка не подтверждена',{exact:true}).waitFor();
});
const pdf = Buffer.from('%PDF-1.7\noriginal booking attachment\n%%EOF\n');
const apiKey = 'sk-test-dont-send-123456';
const directPath = '/translation/openai';

test('WhatsApp keeps delivery distinct from reading and ignores incoming receipt keys', () => {
  const { SERVER_ACK, DELIVERY_ACK, READ, PLAYED, ERROR, PENDING } = proto.WebMessageInfo.Status;
  const received = [];
  applyWhatsAppReceipts([SERVER_ACK,DELIVERY_ACK,READ,PLAYED,ERROR,PENDING].map(status => ({
    key:{ id:String(status),fromMe:true }, update:{ status },
  })).concat({ key:{ id:'incoming',fromMe:false }, update:{ status:READ } }), (...args) => received.push(args));
  assert.deepEqual(received.map(([,state]) => state),['sent','delivered','read','read','failed']);
});

test('WhatsApp retries after boot until online, keeps its link, and only pairs when needed', { timeout:4000 }, async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const dir = mkdtempSync(join(tmpdir(),'dialog-wa-startup-'));
  const file = join(dir,'creds.json');
  const linked = { id:'12025550100@s.whatsapp.net' };
  writeFileSync(file,JSON.stringify({me:linked}));
  const changes = new EventEmitter();
  let socket, attempts = 0, auth;
  const wa = createWhatsApp({ directory:dir, bind:()=>true,
    codec:{ open:bytes=>bytes.toString(), seal:value=>Buffer.from(value) },
    change() { if (wa.status().state === 'qr') changes.emit('qr'); }, latestVersion:async()=>({}),
    openSocket(opts) {
      attempts++;
      auth = opts.auth;
      return socket = { ev:new EventEmitter(),end(){},user:linked };
    },
  });
  t.after(async () => { await wa.stop(); rmSync(dir,{recursive:true,force:true}); });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const close = reason => socket.ev.emit('connection.update',{connection:'close',lastDisconnect:{error:{output:{statusCode:reason}}}});
  wa.resume();
  await flush();
  assert.equal(attempts,1);
  socket.ev.emit('connection.update',{qr:'unexpected-with-valid-link'});
  await flush();
  assert.equal(wa.status().state,'connecting');
  for (const [i,ms] of [2000,4000,8000,16000,32000,64000,120000,120000].entries()) {
    close(DisconnectReason.connectionLost);
    assert.deepEqual(wa.status(),{state:'connecting',retryAt:Date.now()+ms});
    t.mock.timers.tick(ms-1);
    assert.equal(attempts,i+1);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(attempts,i+2);
    assert.deepEqual(auth.creds.me,linked);
  }
  socket.ev.emit('connection.update',{connection:'open'});
  assert.equal(wa.status().state,'connected');
  close(DisconnectReason.connectionLost);
  assert.equal(wa.status().retryAt - Date.now(),2000);
  wa.disconnect();
  const pausedAt = attempts;
  t.mock.timers.tick(240000);
  await flush();
  assert.equal(attempts,pausedAt);

  wa.connect(); await flush();
  close(DisconnectReason.connectionReplaced);
  assert.match(wa.status().message,/заменил эту сессию/);
  assert.equal(wa.status().retryAt,undefined);
  wa.connect(); await flush();
  assert.deepEqual(auth.creds.me,linked);
  close(DisconnectReason.loggedOut);
  assert.match(wa.status().message,/Привязка снята/);
  const loggedOutAt = attempts;
  t.mock.timers.tick(240000);
  await flush();
  assert.equal(attempts,loggedOutAt);
  wa.connect(); await flush();
  assert.equal(auth.creds.me,undefined);
  const qr = once(changes,'qr');
  socket.ev.emit('connection.update',{qr:'test-pairing'});
  await qr;
  assert.match(wa.status().image,/^data:image\/png/);
});

test('Chrome: WhatsApp counts down to the next retry and clears it once connected', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const now = Date.now();
  const f = await fixture(t,{waStatus:{state:'connecting',retryAt:now + 64_000}});
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.clock.install({time:new Date(now)});
  await page.goto(f.url);
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  const status = page.locator('#wa-status');
  await status.getByText(/Следующая попытка/).waitFor();
  const before = Number((await status.textContent()).match(/через (\d+) с/)[1]);
  await page.clock.runFor(3000);
  const after = Number((await status.textContent()).match(/через (\d+) с/)[1]);
  assert.ok(after < before);
  assert.equal(await page.locator('#qr').isVisible(),false);
  await f.call('/whatsapp/connect',{});
  await page.clock.runFor(200);
  await status.getByText(/Подключён ·/).waitFor();
});

test('WhatsApp keeps pending and offline messages across reconnects and drains them before shutdown', { timeout:5000 }, async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const directory = mkdtempSync(join(tmpdir(),'dialog-wa-queue-'));
  const dbFile = join(directory,'messages.sqlite');
  const store = openStore(dbFile);
  const starts = new EventEmitter(), received = new EventEmitter();
  let openedNumber = '+12025550100', mapping, download;
  const landed = [];
  const wa = createWhatsApp({ directory:join(directory,'auth'), bind:store.bind, change() {}, onExternalMessage() {}, onReceipt() {},
    onMessage(row) { const saved = store.inbound(row); if (saved) landed.push(saved); received.emit(row.providerId); },
    latestVersion:async () => ({}),
    download:() => { download.started.resolve(); return download.answer.promise; },
    openSocket({logger}) {
      const current = { ev:makeEventBuffer(logger), end() {}, user:{ id:openedNumber.slice(1) + '@s.whatsapp.net' },
        signalRepository:{ lidMapping:{ getPNForLID() { mapping.started.resolve(); return mapping.answer.promise; } } } };
      starts.emit('socket',current);
      return current;
    },
  });
  t.after(async () => { mapping?.answer.resolve(null); download?.answer.resolve(Buffer.alloc(0)); await wa.stop(); store.close(); rmSync(directory,{recursive:true,force:true}); });
  const packet = (id,remoteJid = '12025550101@s.whatsapp.net') => ({
    key:{ id,remoteJid }, message:{ conversation:'Hola' }, messageTimestamp:Math.floor(Date.now()/1000),
  });
  const open = sock => sock.ev.emit('connection.update',{connection:'open'});
  const disconnect = (sock,reason) => sock.ev.emit('connection.update',{connection:'close',lastDisconnect:{error:{output:{statusCode:reason}}}});
  const emit = (sock,type,...messages) => sock.ev.emit('messages.upsert',{type,messages});
  const notify = (sock,...messages) => emit(sock,'notify',...messages);
  const ready = once(starts,'socket');
  wa.connect();
  const [first] = await ready;
  notify(first,packet('before-first-open'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(landed,[]);
  open(first);
  mapping = { started:Promise.withResolvers(), answer:Promise.withResolvers() };
  notify(first,packet('resolving','888@lid'),packet('queued'));
  await mapping.started.promise;
  const reopening = once(starts,'socket');
  disconnect(first,DisconnectReason.restartRequired);
  t.mock.timers.tick(500);
  const [interrupted] = await reopening;
  interrupted.ev.buffer();
  emit(interrupted,'append',packet('before-interrupted-open'));
  await new Promise(resolve => setImmediate(resolve));
  interrupted.ev.flush();
  const retry = once(starts,'socket');
  disconnect(interrupted,DisconnectReason.connectionLost);
  t.mock.timers.tick(4000);
  const [second] = await retry;
  emit(second,'append',packet('before-next-open'));
  notify(interrupted,packet('obsolete-socket'));
  second.ev.emit('messaging-history.set',{messages:[packet('old-history')]});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(landed.map(row => row.provider_id),['before-first-open']);
  open(second);
  let seen = 0;
  const replayed = Promise.withResolvers();
  received.on('queued',() => { if (++seen === 2) replayed.resolve(); });
  emit(second,'append',packet('offline-after-open'));
  notify(second,packet('queued'));
  mapping.answer.resolve('12025550101@s.whatsapp.net');
  await replayed.promise;
  const ids = ['before-first-open','resolving','queued','before-interrupted-open','before-next-open','offline-after-open'];
  assert.deepEqual(landed.map(row => row.provider_id),ids);

  download = { started:Promise.withResolvers(), answer:Promise.withResolvers() };
  const failedMedia = packet('failed-media');
  failedMedia.message = { documentMessage:{caption:'PDF',fileName:'sample.pdf'} };
  notify(second,failedMedia,packet('before-shutdown'));
  await download.started.promise;
  let stopped = false;
  const shutdown = wa.stop().then(() => { stopped = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stopped,false);
  download.answer.reject(new Error('CDN unavailable'));
  await shutdown;
  assert.deepEqual(landed.map(row => row.provider_id),[...ids,'failed-media','before-shutdown']);
  assert.equal(landed.at(-2).missing_files,1);
  const reader = new DatabaseSync(dbFile,{readOnly:true});
  try {
    assert.deepEqual(reader.prepare('SELECT provider_id FROM messages ORDER BY rowid').all().map(row => row.provider_id),
      [...ids,'failed-media','before-shutdown']);
  } finally { reader.close(); }
});

test('WhatsApp rejects work from an explicitly disconnected or unconfirmed binding', async t => {
  const directory = mkdtempSync(join(tmpdir(),'dialog-wa-disconnect-'));
  const starts = new EventEmitter(), answer = Promise.withResolvers(), resolving = Promise.withResolvers(), rows = [];
  let allowed = true;
  const wa = createWhatsApp({ directory, bind:() => allowed, change() {}, onMessage:row => rows.push(row), onReceipt() {},
    latestVersion:async () => ({}),
    openSocket() {
      const current = { ev:new EventEmitter(), end() {}, user:{ id:'12025550100@s.whatsapp.net' },
        signalRepository:{ lidMapping:{ getPNForLID() { resolving.resolve(); return answer.promise; } } } };
      starts.emit('socket',current);
      return current;
    },
  });
  t.after(async () => { answer.resolve(null); await wa.stop(); rmSync(directory,{recursive:true,force:true}); });
  function notify(sock,id) {
    sock.ev.emit('messages.upsert',{type:'notify',messages:[{ key:{id,remoteJid:'888@lid'},
      message:{conversation:'Hola'},messageTimestamp:Math.floor(Date.now()/1000) }]});
  }
  async function connect(beforeOpen) {
    const ready = once(starts,'socket');
    wa.connect();
    const [sock] = await ready;
    if (beforeOpen) notify(sock,beforeOpen);
    sock.ev.emit('connection.update',{connection:'open'});
    return sock;
  }
  const first = await connect();
  notify(first,'accepted-but-unpaired');
  await resolving.promise;
  wa.disconnect();
  allowed = false;
  const second = await connect('before-other-account-is-rejected');
  assert.equal(wa.status().state,'error');
  notify(second,'not-our-account');
  answer.resolve('12025550101@s.whatsapp.net');
  await wa.stop();
  assert.deepEqual(rows,[]);
});

test('WhatsApp address book reads authenticated snapshots and patches without asking for old chats', async () => {
  const type = 'critical_unblock_low', keyId = Buffer.from('test').toString('base64');
  const key = { keyData:Buffer.alloc(32,8) }, own = '12025550100@s.whatsapp.net';
  const set = proto.SyncdMutation.SyncdOperation.SET, remove = proto.SyncdMutation.SyncdOperation.REMOVE;
  let state = newLTHashState();
  async function patch(jid, action, operation = set, index = 'contact') {
    const encoded = await encodeSyncdPatch({ type, index:[index,jid], syncAction:action, apiVersion:2, operation }, keyId, state, async () => key);
    state = encoded.state;
    return { ...encoded.patch, version:{ version:state.version } };
  }
  const first = await patch('12025550101@s.whatsapp.net',{ contactAction:{ fullName:'Saved name', lidJid:'101@lid' } });
  const last = await patch('12025550102@s.whatsapp.net',{ contactAction:{ fullName:'Removed' } });
  const snapshot = proto.SyncdSnapshot.encode({ version:last.version, mac:last.snapshotMac, keyId:last.keyId,
    records:[first.mutations[0].record,last.mutations[0].record] }).finish();
  const patches = [
    await patch('12025550102@s.whatsapp.net',{ contactAction:{} },remove),
    await patch('101@lid',{ lidContactAction:{ fullName:'Duplicate' } },set,'lid_contact'),
    await patch('103@lid',{ lidContactAction:{ fullName:'Resolved LID' } },set,'lid_contact'),
    await patch('104@lid',{ lidContactAction:{ fullName:'Unknown LID' } },set,'lid_contact'),
    await patch(own,{ contactAction:{ fullName:'Self' } }),
    await patch('1@g.us',{ contactAction:{ fullName:'Group' } }),
    await patch('12025550106@s.whatsapp.net',{ pushNameSetting:{ name:'Not a saved contact' } }),
  ];
  let page = 0;
  const result = await readWhatsAppContacts({
    user:{ id:own },
    authState:{ keys:{ async get(kind, ids) { assert.equal(kind,'app-state-sync-key'); assert.deepEqual(ids,[keyId]); return { [keyId]:key }; } } },
    signalRepository:{ lidMapping:{ async getPNForLID(lid) { return lid === '103@lid' ? '12025550103@s.whatsapp.net' : null; } } },
    async query(query) {
      const opening = page++ === 0;
      assert.equal(query.attrs.xmlns,'w:sync:app:state');
      assert.deepEqual(query.content[0].content,[{ tag:'collection', attrs:{ name:type,
        version:opening ? '0' : '2', return_snapshot:opening ? 'true' : 'false' } }]);
      return { tag:'iq', attrs:{}, content:[{ tag:'sync', attrs:{}, content:[{ tag:'collection',
        attrs:{ name:type, version:'2', has_more_patches:String(opening) },
        content:opening ? [{ tag:'snapshot', attrs:{}, content:proto.ExternalBlobReference.encode({ directPath:'/test' }).finish() }] :
          [{ tag:'patches', attrs:{}, content:patches.map(p => ({ tag:'patch', attrs:{}, content:proto.SyncdPatch.encode(p).finish() })) }],
      }] }] };
    },
  }, async (blob, kind) => { assert.equal(blob.directPath,'/test'); assert.equal(kind,'md-app-state'); return snapshot; });
  assert.deepEqual(result,{ contacts:[{ number:'+12025550101', name:'Saved name' },{ number:'+12025550103', name:'Resolved LID' }], withoutNumber:1 });
});

const waContacts = [1,2,3,4,5].map(n => ({ number:'+1202555010'+n, name:'Saved contact '+n }));
test('WhatsApp import saves only selected numbers to the address book, not to the board or messages', async t => {
  const f = await fixture(t,{ waContacts });
  const active = await f.call('/contacts',{ number:waContacts[0].number, name:'Custom name' });
  const archived = await f.call('/contacts',{ number:waContacts[1].number });
  await f.call('/contacts/'+archived.id+'/exit',{ outcome:'completed' });
  f.store.saveAddressBook([{ ...waContacts[2],name:'My address book name' }]);
  await f.call('/whatsapp/contacts/preview',{},409);
  await f.call('/whatsapp/connect',{});
  const preview = await f.call('/whatsapp/contacts/preview',{});
  assert.deepEqual(preview.candidates.map(({ key,...contact }) => contact),waContacts.filter((_,i) => i !== 2));
  assert.equal(preview.existing,1);
  assert.equal(preview.skipped,2);
  assert.equal((await f.call('/board')).contacts.length,1);
  await f.call('/address-book/import',{ id:preview.id, keys:[9] },400);
  const keys = [0,0,1,2];
  assert.deepEqual(await f.call('/address-book/import',{ id:preview.id,keys }),{ saved:3 });
  await f.call('/address-book/import',{ id:preview.id,keys },409);
  const book = await f.call('/address-book');
  assert.equal(book.length,4);
  assert.equal(book.find(c => c.number === waContacts[2].number).name,'My address book name');
  assert.equal((await f.call('/board')).contacts.length,1);
  const [lookup] = await f.call('/address-book?q=50104');
  const newChat = await f.call('/address-book/'+lookup.id+'/open-chat',{});
  assert.equal((await f.call('/address-book/'+lookup.id+'/open-chat',{})).id,newChat.id);
  assert.deepEqual((await f.call('/chats/'+newChat.id)).messages,[]);
  const same = book.find(c => c.number === waContacts[0].number);
  assert.equal((await f.call('/address-book/'+same.id+'/open-chat',{})).id,active.id);
  assert.equal((await f.call('/chats/'+active.id)).contact.name,'Custom name');
  f.hooks.onMessage({ number:waContacts[2].number, name:'Provider name', body:'Good morning',providerId:'new-live-wa' });
  await f.waitForIncoming();
  const { contacts } = await f.call('/board');
  assert.equal(contacts.find(c => c.number === waContacts[2].number).name,'My address book name');
  assert.equal(contacts.some(c => c.number === waContacts[1].number),false);
  assert.equal(f.sent.length,0);
});

const contactFile = [
  'BEGIN:VCARD','VERSION:3.0','FN:María \\, Prueba','EMAIL:backup@example.com',
  'item1.EMAIL;TYPE=INTERNET,PREF:Maria@EXAMPLE.COM','item1.X-ABLabel:Work',
  'item2.TEL;TYPE=CELL:+1 (202) 555-0102','NOTE:ignored','END:VCARD',
  'BEGIN:VCARD','VERSION:4.0','FN:Élodie Le',' grand','EMAIL:elodie@example.com','END:VCARD',
  'BEGIN:VCARD','VERSION:4.0','FN:No usable address','TEL:555-0101','END:VCARD',
].join('\r\n');

test('vCard imports main email and international number, enriches a matching contact, and names new mail chats', async t => {
  const f = await fixture(t);
  f.store.saveAddressBook([{ number:waContacts[1].number,name:'María guardada' }]);
  const preview = await f.call('/address-book/preview-file',{ text:contactFile });
  assert.equal(preview.skipped,1);
  assert.deepEqual(preview.candidates,[
    { key:0,name:'María , Prueba',email:'maria@example.com',number:waContacts[1].number },
    { key:1,name:'Élodie Legrand',email:'elodie@example.com',number:null },
  ]);
  assert.equal((await f.call('/board')).contacts.length,0);
  assert.deepEqual(await f.call('/address-book/import',{ id:preview.id,all:true }),{ saved:2 });
  const [maria] = await f.call('/address-book?q=MARIA%40EXAMPLE');
  assert.equal(maria.name,'María guardada');
  assert.equal(maria.number,waContacts[1].number);
  assert.equal((await f.call('/address-book/preview-file',{ text:contactFile })).existing,2);
  f.emailHooks.onMessage({ email:'elodie@example.com', name:'Different sender name', body:'Bonjour', providerId:'new-mail' });
  await f.waitForIncoming();
  const { contacts } = await f.call('/board');
  assert.equal(contacts.length,1);
  assert.equal(contacts[0].name,'Élodie Legrand');
  const manual = await f.call('/address-book/'+maria.id+'/open-chat',{});
  assert.equal(manual.email,'maria@example.com');
  assert.equal(manual.number,waContacts[1].number);
  await f.call('/address-book/preview-file',{ text:'This is not a vCard' },400);
});

test('Chrome: select all WhatsApp contacts into the address book, find one, and open it on the board', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t,{ waContacts });
  await f.call('/whatsapp/connect',{});
  const browser = await chromium.launch({ channel:'chrome',headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(f.url);
  await page.locator('#settings-open').click();
  await page.locator('#wa-import-open').click();
  const dialog = page.locator('#wa-import-dialog');
  await dialog.waitFor();
  assert.equal(await dialog.getByRole('checkbox').count(),6);
  assert.equal(await page.locator('#wa-import-submit').isDisabled(),true);
  await dialog.getByRole('checkbox',{ name:/Saved contact 1/ }).check();
  await dialog.getByRole('button',{ name:'Отмена' }).click();
  assert.equal((await f.call('/board')).contacts.length,0);
  assert.equal((await f.call('/address-book')).length,0);
  await page.locator('#wa-import-open').click();
  await dialog.waitFor();
  assert.equal(await page.locator('#wa-import-submit').isDisabled(),true);
  await dialog.getByRole('checkbox',{ name:/Saved contact 1/ }).check();
  await page.locator('#wa-import-search').fill('50105');
  assert.equal(await page.locator('#wa-import-list').getByRole('checkbox').count(),1);
  await dialog.getByRole('checkbox',{ name:'Выбрать всех' }).check();
  await page.locator('#wa-import-submit').click();
  await page.getByText('Сохранено контактов: 5',{ exact:true }).waitFor();
  assert.equal((await f.call('/board')).contacts.length,0);
  assert.equal(await page.locator('#book-rows tr').count(),5);
  await page.locator('#search').fill('50103');
  await page.locator('#book-rows tr').first().getByText('Saved contact 3',{ exact:true }).waitFor();
  assert.equal(await page.locator('#book-rows tr').count(),1);
  await page.getByRole('button',{ name:'В воронку' }).click();
  await page.locator('#chat[open]').waitFor();
  const { contacts } = await f.call('/board');
  assert.deepEqual(contacts.map(c => c.number),[waContacts[2].number]);
});

test('Chrome: a vCard file is previewed and selected email contacts stay off the board', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  const browser = await chromium.launch({ channel:'chrome',headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:430,height:740 } });
  await page.goto(f.url);
  await page.getByRole('button',{ name:'Контакты',exact:true }).click();
  const openImport = page.getByRole('button',{ name:'Импортировать адресную книгу' });
  await openImport.click();
  const help = page.getByRole('dialog',{ name:'Импортировать адресную книгу' });
  await help.getByText(/vCard \(\.vcf\)/).waitFor();
  await help.getByText('CSV пока не поддерживается.',{ exact:true }).waitFor();
  const guide = help.getByRole('link',{ name:'Где взять файл контактов?' });
  assert.equal(await guide.getAttribute('href'),'https://secria.me/blog/how-to-export-contacts/');
  assert.equal(await guide.getAttribute('target'),'_blank');
  await page.keyboard.press('Escape');
  await help.waitFor({ state:'hidden' });
  await openImport.click();
  const chooser = page.waitForEvent('filechooser');
  await help.getByRole('button',{ name:'Выбрать файл' }).click();
  await (await chooser).setFiles({ name:'contacts.vcf', mimeType:'text/vcard', buffer:Buffer.from(contactFile) });
  const dialog = page.locator('#wa-import-dialog');
  await dialog.getByRole('checkbox',{ name:/elodie@example.com/ }).check();
  await help.waitFor({ state:'hidden' });
  await dialog.getByRole('button',{ name:'Добавить выбранные' }).click();
  await page.getByText('Сохранено контактов: 1',{ exact:true }).waitFor();
  await page.locator('#book-rows').getByText('elodie@example.com',{ exact:true }).waitFor();
  assert.equal(await page.locator('#book-rows tr').count(),1);
  assert.equal((await f.call('/board')).contacts.length,0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
});

test('incoming sound: a fresh message rings once, not a receipt, duplicate, replay or outgoing copy', async t => {
  const f = await fixture(t);
  assert.deepEqual((await f.call('/interface')).sound,{enabled:true,volume:50});
  await f.call('/sound',{enabled:false,volume:101},400);
  await f.call('/sound',{enabled:false,volume:25});
  assert.deepEqual((await f.call('/interface')).sound,{enabled:false,volume:25});
  const response = await fetch(f.url+'/api/events');
  f.hooks.onMessage(inbound);
  f.hooks.onMessage(inbound);
  f.hooks.onReceipt('out-0','delivered');
  f.hooks.onExternalMessage({...inbound,providerId:'from-phone'});
  const mail = {email:'ana@example.com',body:'Hola',providerId:'email-1'};
  f.emailHooks.onMessage({...mail,replayed:true});
  f.emailHooks.onMessage({...mail,providerId:'email-2'});
  await f.waitForIncoming();
  f.closeStreams();
  assert.equal((await response.text()).match(/event: incoming/g).length,2);
});

test('Chrome: notification chime follows volume and mute after reload', {skip:!process.env.BROWSER_DRIVER}, async t => {
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const f = await fixture(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.levels = [];
    const ramp = AudioParam.prototype.linearRampToValueAtTime;
    AudioParam.prototype.linearRampToValueAtTime = function(value,at) {
      window.levels.push(value);
      return ramp.call(this,value,at);
    };
  });
  await page.goto(f.url);
  await page.click('#settings-open');
  const save = () => page.waitForResponse(r => r.url().endsWith('/api/sound') && r.ok());
  const saved = save();
  await page.locator('#sound-volume').press('ArrowRight');
  await saved;
  f.hooks.onMessage(inbound);
  await page.waitForFunction(() => window.levels.length === 2);
  assert.deepEqual(await page.evaluate(() => window.levels),[0.0016*51,0.0016*51]);
  await page.click('#sound-preview');
  await page.waitForFunction(() => window.levels.length === 4);
  const muted = save();
  await page.uncheck('#sound-enabled');
  await muted;
  await page.reload();
  await page.click('#settings-open');
  await page.waitForSelector('#sound-volume:disabled');
  assert.equal(await page.inputValue('#sound-volume'),'51');
  f.emailHooks.onMessage({email:'quiet@example.com',body:'Silencio',providerId:'quiet-1'});
  await page.locator('#chat-list').getByText('quiet@example.com').first().waitFor();
  assert.deepEqual(await page.evaluate(() => window.levels),[]);
});

test('interface and conversation languages are independent, including languages outside the original four', async t => {
  const f = await fixture(t);
  const c = await f.call('/contacts',{ number:inbound.number, right_lang:'ja' });
  await f.call('/contacts/'+c.id,{ left_lang:'ar' });
  await f.call('/interface',{ locale:'fr' });
  assert.equal((await f.call('/interface')).locale,'fr');
  await f.call('/interface',{ locale:'ja' },400);
  const chat = await f.call('/chats/'+c.id);
  assert.deepEqual([chat.contact.left_lang,chat.contact.right_lang],['ar','ja']);
  const draft = await f.call('/contacts/'+c.id+'/draft',{ text:'مرحبا بالعالم' });
  await f.call('/drafts/'+draft.id+'/translate',{ revision:draft.revision });
  assert.deepEqual([f.requests[0].from,f.requests[0].to],[languages.ar,languages.ja]);
  assert.equal(Object.keys(languages).length,61);
});

test('Chrome: switch all five interface languages without losing the current chat or draft', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  await f.call('/contacts',{ number:inbound.number,name:'Contact QA',right_lang:'en' });
  const browser = await chromium.launch({ channel:'chrome',headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1280,height:800 } });
  await page.goto(f.url);
  await page.locator('#layout-list').click();
  await page.locator('#chat-list').getByText('Contact QA',{ exact:true }).click();
  const input = page.locator('#compose-text');
  await page.locator('#create-draft:not([disabled])').waitFor();
  await input.fill('Unsent text');
  assert.equal(await input.inputValue(),'Unsent text','after typing');
  await page.locator('#settings-open').click();
  assert.equal(await input.inputValue(),'Unsent text','after opening settings');
  const select = page.locator('#interface-language');
  for (const [locale, displayed, title, formLabel, newLane] of [
    ['en','en','Settings','Interface language','New'],
    ['es','es-AR','Ajustes','Idioma de la interfaz','Nuevos'],
    ['pt','pt-BR','Configurações','Idioma da interface','Novos'],
    ['fr','fr','Paramètres','Langue de l’interface','Nouveaux'],
    ['ru','ru','Настройки','Язык интерфейса','Новые'],
  ]) {
    await select.selectOption(locale);
    await page.locator(`html[lang="${displayed}"]`).waitFor();
    assert.equal(await page.locator('#settings-title').textContent(),title);
    assert.equal(await page.locator('#settings-open').getAttribute('title'),title);
    assert.equal(await page.locator('#settings-open').getAttribute('aria-label'),title);
    assert.equal(await page.locator('label[for="interface-language"]').textContent(),formLabel);
    await page.locator('#chat-list').getByText(newLane,{ exact:false }).first().waitFor();
    assert.equal(await input.inputValue(),'Unsent text',`after switching to ${locale}`);
  }
  await select.selectOption('fr');
  await page.locator('html[lang=fr]').waitFor();
  assert.equal(await page.locator('#add-email').getAttribute('title'),'Ajouter une adresse e-mail');
  assert.equal(await page.locator('#right-lang option').count(),62);
  assert.equal(await page.locator('#right-lang option[value=ja]').textContent(),'japonais');
  assert.equal(await page.locator('#right-lang').inputValue(),'en');
  await page.reload();
  await page.getByRole('button',{ name:'Paramètres',exact:true }).click();
  assert.equal(await select.inputValue(),'fr');
  assert.equal((await f.call('/interface')).locale,'fr');
  assert.equal(f.sent.length,0);
});

function openAIFixture(t, { sharing = true, expires = 3600 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dialog-openai-'));
  const file = join(dir,'credentials.json');
  const requests = [], controls = { failure:0, incomplete:false, refreshError:null, refreshSharing:sharing }, auth = [];
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  return { file, requests, controls, auth,
    createDirect:store => createOpenAITranslation({ file, getSetting:store.getSetting, setSetting:store.setSetting,
      async verify(token, clientId, nonce) {
        assert.equal(token,'id-token');
        assert.equal(clientId,'oaiapp_dialog_test');
        auth.push(nonce);
        return { sub:'test-user', email:'user@example.com' };
      },
      async http(url, options) {
        const u = new URL(url), headers = new Headers(options.headers), bearer = headers.get('authorization');
        assert.equal(options.redirect,'error');
        if (u.pathname === '/api/accounts/oauth/token') {
          const params = new URLSearchParams(options.body);
          auth.push(params);
          assert.equal(params.get('resource'),'https://api.openai.com/v1');
          assert.equal(params.get('client_id'),'oaiapp_dialog_test');
          const grant = params.get('grant_type');
          if (grant === 'refresh_token') {
            assert.equal(params.get('refresh_token'),'refresh-token');
            if (controls.refreshError) return Response.json(controls.refreshError.body,{ status:controls.refreshError.status });
          }
          return Response.json({ access_token:grant === 'refresh_token' ? 'renewed-token' : 'plan-token',
            refresh_token:'refresh-token', expires_in:grant === 'refresh_token' ? 3600 : expires, token_type:'Bearer',
            id_token:'id-token', scope:(grant === 'refresh_token' ? controls.refreshSharing : sharing)
              ? 'openid chatgpt.tokens.use.direct' : 'openid' });
        }
        if (u.pathname === '/api/accounts/oauth/revoke') {
          assert.equal(new URLSearchParams(options.body).get('token'),'refresh-token');
          auth.push('revoked');
          return new Response(null, { status:200 });
        }
        assert.equal(u.origin,'https://api.openai.com');
        assert.ok([apiKey,'plan-token','renewed-token'].some(token => bearer === 'Bearer ' + token), 'Unexpected auth path');
        if (u.pathname === '/v1/models') return Response.json(bearer === 'Bearer ' + apiKey ?
          { data:[{ id:'gpt-api' }, { id:'gpt-realtime' }] } : { models:[
            { slug:'gpt-first',display_name:'First Plan Model',visibility:'list' },
            { slug:'gpt-6-luna',display_name:'GPT-6 Luna',visibility:'list' },
            { slug:'gpt-private',display_name:'Hidden Model',visibility:'hide' },
          ] });
        assert.equal(u.pathname,'/v1/responses');
        const body = JSON.parse(options.body);
        requests.push({ bearer,body });
        if (controls.failure) return Response.json({ error:{ message:'private provider detail' } }, { status:controls.failure });
        const sse = event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
        const input = JSON.parse(body.input[0].content);
        const translation = input.from === 'Español' ? 'Всё хорошо!' : 'Hola, ¿cómo estás?';
        return new Response(
          sse({ type:'response.output_text.delta', delta:'ignore partial' }) +
          (controls.incomplete ? '' : sse({ type:'response.completed', response:{ output:[{ role:'assistant',
            type:'message',content:[{ type:'output_text',text:JSON.stringify(mockSpeech(input) ?? { translation }) }] }] } })),
          { headers:{ 'Content-Type':'text/event-stream' } });
      },
    }),
  };
}

async function connectPlan(f) {
  const started = await f.call(directPath + '/sign-in', {});
  const sign = new URL(started.url);
  assert.equal(sign.origin,'https://auth.openai.com');
  assert.equal(sign.searchParams.get('client_id'),'dynamic_agent_client');
  assert.equal(sign.searchParams.get('agent_name_hint'),'SameReply');
  assert.equal(sign.searchParams.get('redirect_uri'), f.url + '/auth/callback');
  const parent = f.url + '/auth/callback?code=code-from-openai&client_id=oaiapp_dialog_test&state=';
  assert.equal((await fetch(parent + 'bad-state',{ redirect:'manual' })).status,400);
  const callback = await fetch(parent + sign.searchParams.get('state'), { redirect:'manual' });
  assert.equal(callback.status,303);
  assert.equal(callback.headers.get('location'),'/?ai=1');
  assert.equal((await fetch(parent + sign.searchParams.get('state'), { redirect:'manual' })).status,400);
  return sign;
}

test('restoring a legacy workspace never activates its OpenAI API key or replaces the translator', async t => {
  const root = mkdtempSync(join(tmpdir(),'dialog-restored-translator-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const profile = join(root,'profile');
  await prepareWorkspace(profile);
  const openai = openAIFixture(t), database = workspaceFile(profile);
  const f = await fixture(t,{...openai,database});
  await f.call(directPath+'/key',{key:apiKey});
  const trial = await f.call(directPath+'/test',{mode:'api',model:'gpt-api',effort:''});
  await f.call(directPath+'/finish',{allowTextSharing:true,token:trial.token});
  const archive = join(profile,'legacy.dialog-backup');
  await exportWorkspace(profile,archive);
  const old = new DatabaseSync(archive);
  assert.equal(old.prepare("SELECT value FROM settings WHERE name='direct_selection'").get(),undefined);
  old.prepare('INSERT INTO settings VALUES (?,?)').run('direct_selection',JSON.stringify({mode:'api',model:'gpt-api',effort:''}));
  old.prepare('INSERT INTO settings VALUES (?,?)').run('direct_model','from-backup');
  old.close();
  await connectPlan(f);
  const plan = {mode:'chatgpt',model:'gpt-6-luna',effort:'medium'};
  const checked = await f.call(directPath+'/test',plan);
  await f.call(directPath+'/finish',{allowTextSharing:true,token:checked.token});
  const callCount = openai.requests.length;
  await f.stop();
  await restoreWorkspace(profile,archive);
  const reopened = await fixture(t,{...openai,database});
  const status = (await reopened.call('/status')).openai;
  assert.equal(status.api,true);
  for (const [key,value] of Object.entries(plan)) assert.equal(status[key],value);
  const contact = await reopened.call('/contacts',{number:inbound.number});
  const draft = await reopened.call(`/contacts/${contact.id}/draft`,{text:'Привет'});
  const result = await reopened.call(`/drafts/${draft.id}/translate`,{revision:draft.revision});
  assert.equal(result.right_text,'Hola, ¿cómo estás?');
  assert.deepEqual(openai.requests.slice(callCount).map(r => r.bearer),['Bearer plan-token']);
  await reopened.stop();
  for (const [mode,external] of [['off',''],['api',''],['chatgpt','claude-api']]) {
    const saved = openStore(database);
    saved.setSetting('direct_selection',JSON.stringify({mode,model:'keep-model'}));
    saved.setSetting('direct_model','keep-legacy-model');
    saved.setSetting('external_translation',external);
    saved.close();
    await restoreWorkspace(profile,archive);
    const restored = openStore(database);
    assert.equal(JSON.parse(restored.getSetting('direct_selection')).mode,mode);
    assert.equal(restored.getSetting('direct_model'),'keep-legacy-model');
    assert.equal(restored.getSetting('external_translation'),external);
    restored.close();
  }
});

test('direct ChatGPT authorization, model selection, bidirectional translation and no paid fallback', async t => {
  const model = openAIFixture(t, { expires:5 }), f = await fixture(t, model);
  const sign = await connectPlan(f);
  assert.equal(model.auth[1],sign.searchParams.get('nonce'));
  assert.equal(model.auth[0].get('redirect_uri'),sign.searchParams.get('redirect_uri'));
  assert.equal(createHash('sha256').update(model.auth[0].get('code_verifier')).digest('base64url'), sign.searchParams.get('code_challenge'));
  assert.equal(statSync(model.file).mode & 0o777,0o600);
  assert.equal(JSON.stringify(await f.call('/status')).includes('plan-token'),false);
  const lists = await Promise.all([f.call(directPath + '/models/chatgpt'), f.call(directPath + '/models/chatgpt')]);
  assert.deepEqual(lists.map(l => l.models.map(m => m.id)), [['gpt-first','gpt-6-luna'],['gpt-first','gpt-6-luna']]);
  assert.ok(lists[0].models[1].efforts.includes('low'));
  assert.equal(model.auth.length,3);
  await f.call(directPath + '/key', { key:apiKey });
  assert.equal(JSON.stringify(await f.call('/status')).includes(apiKey),false);
  await f.call(directPath + '/test',{ mode:'chatgpt',model:'gpt-private' },409);
  await f.call(directPath + '/test',{ mode:'chatgpt',model:'gpt-first',effort:'low' },400);
  assert.equal(model.requests.length,0);
  const check = await f.call(directPath + '/test',{ mode:'chatgpt',model:'gpt-6-luna',effort:'low' });
  assert.equal((await f.call('/status')).openai.mode,'');
  await f.call(directPath + '/finish',{allowTextSharing:true, token:'not-the-verified-setup' },409);
  await f.call(directPath + '/finish',{allowTextSharing:true, token:check.token });
  await f.call(directPath + '/finish',{allowTextSharing:true, token:check.token },409);
  const c = await f.call('/contacts',{ number:inbound.number });
  const draft = await f.call(`/contacts/${c.id}/draft`,{ text:'Не меняй договор № 14' });
  await f.call(`/drafts/${draft.id}/translate`,{ revision:draft.revision });
  f.hooks.onMessage(inbound);
  await f.waitForIncoming();
  const delivery = await f.call(`/chats/${c.id}`);
  assert.equal(delivery.messages[1].left_text,'Всё хорошо!');
  assert.deepEqual(model.requests.map(r => r.body.model),['gpt-6-luna','gpt-6-luna','gpt-6-luna']);
  assert.ok(model.requests.every(r => r.body.reasoning?.effort === 'low'));
  assert.ok(model.requests.every(r => r.bearer === 'Bearer renewed-token' && r.body.store === false && r.body.stream === true &&
    !r.body.tools && r.body.instructions === model.requests[0].body.instructions));
  assert.deepEqual(JSON.parse(model.requests[1].body.input[0].content),{ from:'Русский',to:'Español',message:'Не меняй договор № 14' });
  assert.deepEqual(JSON.parse(model.requests[2].body.input[0].content),{ from:'Español',to:'Русский',message:'Todo bien!' });
  model.controls.failure = 429;
  const second = await f.call(`/contacts/${c.id}/draft`,{ text:'Другой текст' });
  const limited = await f.call(`/drafts/${second.id}/translate`,{ revision:second.revision },429);
  assert.match(limited.error,/Лимит ChatGPT/);
  assert.equal(model.requests.length,4);
  assert.equal(model.requests[3].bearer,'Bearer renewed-token');
  model.controls.failure = 401;
  assert.equal((await f.call(`/drafts/${second.id}/translate`,{revision:0},401)).error,'Войди в ChatGPT снова.');
  assert.equal((await f.call('/status')).openai.chatgptReconnect,'Войди в ChatGPT снова.');
  assert.equal(f.requests.length,0);
  assert.equal(f.sent.length,0);
  await f.call(directPath + '/disconnect',{ mode:'chatgpt' });
  assert.equal(model.auth.at(-1),'revoked');
  assert.equal((await f.call('/status')).openai.mode,'off');
  await f.call(`/drafts/${second.id}/translate`,{ revision:0 },409);
  assert.equal(f.requests.length,0);
});

test('denied plan scope cannot call models; the API key requires a complete trial before activation', async t => {
  const model = openAIFixture(t,{ sharing:false }), f = await fixture(t,model);
  await connectPlan(f);
  await f.call(directPath + '/models/chatgpt',undefined,409);
  assert.deepEqual((await f.call(directPath + '/key',{ key:apiKey })).models,[{ id:'gpt-api', name:'gpt-api', efforts:[] }]);
  assert.equal((await f.call('/status')).openai.mode,'');
  model.controls.incomplete = true;
  await f.call(directPath + '/test',{ mode:'api',model:'gpt-api' },502);
  assert.equal((await f.call('/status')).openai.mode,'');
  model.controls.incomplete = false;
  const trial = await f.call(directPath + '/test',{ mode:'api',model:'gpt-api' });
  assert.equal(trial.text,'Hola, ¿cómo estás?');
  assert.equal((await f.call('/status')).openai.mode,'');
  await f.call(directPath + '/finish',{allowTextSharing:true, token:trial.token });
  assert.equal((await f.call('/status')).openai.mode,'api');
  model.controls.failure = 401;
  const keyError = await f.call(directPath + '/test',{ mode:'api',model:'gpt-api' },401);
  assert.equal(keyError.error,'OpenAI не принял API-ключ.');
  assert.equal((await f.call('/status')).openai.chatgptReconnect,'');
  await f.call('/translation/connect',{allowTextSharing:true});
  assert.equal((await f.call('/status')).openai.mode,'');
});

test('an invalid ChatGPT refresh requires sign-in and survives restart without paid fallback', async t => {
  const model = openAIFixture(t,{expires:5});
  const database = join(dirname(model.file),'messages.sqlite');
  const f = await fixture(t,{...model,database});
  await connectPlan(f);
  await f.call(directPath+'/key',{key:apiKey});
  const selection = {mode:'chatgpt',model:'gpt-6-luna',effort:'high'};
  f.store.setSetting('direct_selection',JSON.stringify(selection));
  const c = await f.call('/contacts',{number:inbound.number});
  const draft = await f.call('/contacts/'+c.id+'/draft',{text:'Сохрани это сообщение'});
  const path = '/drafts/'+draft.id+'/translate';
  const body = {revision:draft.revision};
  for (const [status,error] of [[500,'server_error'],[400,'invalid_request']]) {
    model.controls.refreshError = {status,body:{error}};
    await f.call(path,body,502);
    assert.equal((await f.call('/status')).openai.chatgpt,true);
  }
  model.controls.refreshError = { status:400, body:{error:'invalid_grant',error_description:'private provider detail'} };
  assert.equal((await f.call(path,body,401)).error,'Войди в ChatGPT снова.');
  const authCount = model.auth.length;
  await f.stop();
  const reopened = await fixture(t,{...model,database});
  const status = (await reopened.call('/status')).openai;
  for (const [key,value] of Object.entries(selection)) assert.equal(status[key],value);
  assert.equal(status.api,true);
  assert.equal(status.chatgpt,false);
  assert.equal(status.chatgptLinked,true);
  assert.equal(status.chatgptReconnect,'Войди в ChatGPT снова.');
  await reopened.call(path,body,401);
  assert.equal(model.auth.length,authCount);
  assert.equal(model.requests.length,0);
  assert.equal(reopened.requests.length,0);
  assert.equal((await reopened.call('/chats/'+c.id)).messages[0].left_text,draft.left_text);
});

test('revoked ChatGPT plan permission has a distinct reconnect message', async t => {
  const model = openAIFixture(t,{expires:5}), f = await fixture(t,model);
  await connectPlan(f);
  model.controls.refreshSharing = false;
  const noScope = await f.call(directPath+'/models/chatgpt',undefined,403);
  assert.equal(noScope.error,'ChatGPT отозвал доступ к подписке. Подключись заново.');
  assert.equal((await f.call('/status')).openai.chatgptReconnect,noScope.error);
  assert.equal(model.requests.length,0);
  const authCount = model.auth.length;
  await f.call(directPath+'/models/chatgpt',undefined,403);
  assert.equal(model.auth.length,authCount);
});

test('Chrome: ChatGPT reconnect opens the existing sign-in flow and keeps the draft and model', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const model = openAIFixture(t,{expires:5}), f = await fixture(t,model);
  await connectPlan(f);
  f.store.setSetting('direct_selection',JSON.stringify({mode:'chatgpt',model:'gpt-6-luna',effort:'high'}));
  model.controls.refreshError = { status:400, body:{error:{code:'refresh_token_invalidated'}} };
  const c = await f.call('/contacts',{name:'ChatGPT reconnect test',number:inbound.number});
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6500);
  let signIns = 0;
  await page.route(url => url.origin === 'https://auth.openai.com' && url.pathname === '/api/accounts/authorize', async route => {
    signIns++;
    const sign = new URL(route.request().url());
    assert.equal(sign.searchParams.get('client_id'),'oaiapp_dialog_test');
    assert.equal(sign.searchParams.has('agent_name_hint'),false);
    assert.equal(sign.searchParams.get('prompt'),'consent');
    const cb = new URL(sign.searchParams.get('redirect_uri'));
    assert.equal(cb.origin,f.url);
    cb.search = new URLSearchParams({code:'new-code',state:sign.searchParams.get('state')});
    await route.fulfill({status:302,headers:{Location:cb.href}});
  });
  await page.goto(f.url);
  const card = page.locator('#chat-list').getByText('ChatGPT reconnect test',{exact:true});
  await card.click();
  const text = page.locator('#compose-text');
  const value = 'Привет, как дела?';
  await text.fill(value);
  await page.locator('#create-draft').click();
  const reconnect = page.locator('#chatgpt-reconnect');
  await reconnect.waitFor();
  assert.equal(await text.inputValue(),value);
  assert.equal(signIns,0);
  await reconnect.click();
  const dialog = page.locator('#openai-dialog');
  await dialog.getByText('Войди в ChatGPT снова.',{exact:true}).waitFor();
  assert.equal(signIns,0);
  model.controls.refreshError = null;
  await dialog.getByRole('button',{name:'Войти через ChatGPT',exact:true}).click();
  await dialog.getByRole('heading',{name:'Модель переводчика'}).waitFor();
  assert.equal(await dialog.getByRole('combobox',{name:'Модель переводчика'}).inputValue(),'gpt-6-luna');
  assert.equal(await dialog.getByLabel('Уровень размышления').inputValue(),'high');
  assert.equal(signIns,1);
  assert.equal((await f.call('/status')).openai.chatgptReconnect,'');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await card.click();
  await page.waitForFunction(expected => document.querySelector('#compose-text').value === expected,value);
  await reconnect.waitFor({state:'hidden'});
  await page.locator('#create-draft').click();
  await waitForTranslation(page,'Hola, ¿cómo estás?');
  assert.equal(f.sent.length + f.mailed.length,0);
  assert.equal((await f.call('/chats/'+c.id)).messages[0].state,'draft');
});

test('Chrome: official sign-in returns to model picker; test enables chosen plan model without sending', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const model = openAIFixture(t), f = await fixture(t, model);
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.route(url => url.origin === 'https://auth.openai.com' && url.pathname === '/api/accounts/authorize', async route => {
    const request = new URL(route.request().url());
    const cb = new URL(request.searchParams.get('redirect_uri'));
    assert.equal(cb.origin, f.url);
    cb.search = new URLSearchParams({ code:'code-from-openai', client_id:'oaiapp_dialog_test', state:request.searchParams.get('state') });
    await route.fulfill({ status:302, headers:{ Location:cb.href } });
  });
  await page.goto(f.url);
  await page.getByRole('button',{ name:'Настройки' }).click();
  await page.getByRole('button',{ name:'Сменить переводчик' }).click();
  const dialog = page.locator('#openai-dialog');
  await dialog.getByRole('heading',{ name:'Способ подключения' }).waitFor();
  await Promise.all([
    page.waitForResponse(res => new URL(res.url()).pathname === '/auth/callback' && res.status() === 303),
    page.getByRole('button',{ name:'Войти напрямую', exact:true }).click(),
  ]);
  await dialog.getByRole('heading',{ name:'Модель переводчика' }).waitFor();
  await dialog.getByRole('combobox',{name:'Модель переводчика'}).selectOption('gpt-6-luna');
  assert.equal(await dialog.getByLabel('Уровень размышления').inputValue(),'low');
  await dialog.getByLabel('Уровень размышления').selectOption('high');
  await dialog.getByRole('button',{ name:'Проверить', exact:true }).click();
  await dialog.getByRole('heading',{ name:'Переводчик настроен' }).waitFor();
  assert.equal((await f.call('/status')).openai.mode,'');
  assert.equal(await dialog.locator('#openai-next').isDisabled(),true);
  await dialog.locator('[data-translation-terms]').click();
  await page.locator('#privacy-dialog [data-close]').click();
  assert.equal(await dialog.locator('#ai-share').isChecked(),false);
  await dialog.getByRole('button',{ name:'Назад' }).click();
  assert.equal(await dialog.getByLabel('Уровень размышления').inputValue(),'high');
  assert.equal(await dialog.getByRole('button',{ name:'Готово' }).isVisible(),false);
  await dialog.getByLabel('Уровень размышления').selectOption('low');
  await dialog.getByRole('button',{ name:'Проверить', exact:true }).click();
  await dialog.getByRole('heading',{ name:'Переводчик настроен' }).waitFor();
  await dialog.locator('#ai-share').check();
  await dialog.getByRole('button',{ name:'Готово' }).click();
  await page.locator('#translator-indicator').getByText('gpt-6-luna · Низкий',{exact:true}).waitFor();
  assert.equal(await page.locator('#translator-indicator').getAttribute('title'),'ChatGPT · gpt-6-luna · Низкий (Low)');
  assert.equal(model.requests.length,2);
  assert.equal(model.requests[0].body.model,'gpt-6-luna');
  assert.deepEqual(model.requests.map(r => r.body.reasoning.effort),['high','low']);
  assert.equal(f.sent.length + f.mailed.length,0);
  assert.equal((await f.call('/status')).openai.mode,'chatgpt');
  await page.locator('#translator-indicator').click();
  await dialog.locator('#method-key').click();
  await dialog.getByRole('radio',{ name:'Свой ключ API OpenAI' }).check();
  await dialog.getByRole('button',{ name:'Далее' }).click();
  await dialog.getByLabel('Свой API-ключ').fill(apiKey);
  await dialog.getByRole('button',{ name:'Далее' }).click();
  await dialog.getByRole('combobox',{name:'Модель переводчика'}).selectOption('gpt-api');
  assert.ok(await dialog.getByLabel('Уровень размышления').isDisabled());
  await dialog.getByRole('button',{ name:'Проверить', exact:true }).click();
  await dialog.getByRole('heading',{ name:'Переводчик настроен' }).waitFor();
  await dialog.locator('#ai-share').check();
  await dialog.getByRole('button',{ name:'Готово' }).click();
  await page.locator('#translator-indicator').getByText('gpt-api · По умолчанию').waitFor();
  assert.equal((await f.call('/status')).openai.mode,'api');
});

function antigravityFixture() {
  const prompts = [];
  const flags = { signedIn:true, tool:false, logins:0 };
  function launch(_binary,args,{ cwd,env }) {
    assert.deepEqual(args,['acp','--agent','samereply-translation','--add-dir',cwd,'--sandbox','--disable-telemetry']);
    assert.equal(env.GEMINI_API_KEY,undefined);
    assert.equal(env.GOOGLE_APPLICATION_CREDENTIALS,undefined);
    const definition = readFileSync(join(cwd,'.agents/agents/samereply-translation.md'),'utf8');
    assert.match(definition,/tools: \[\]\ninheritMcp: false\ninheritCustomizations: false/);
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.kill = () => child.emit('close',0);
    let model = 'gemini-default', effort = 'medium';
    const options = () => [
      { id:'model',type:'select',category:'model',currentValue:model,options:[
        { value:'gemini-default',name:'Gemini Default' },{ value:'gemini-choice',name:'Gemini Choice' },
      ] },
      { id:'think',type:'select',category:'thought_level',currentValue:effort,options:[
        {value:'low',name:'Low'},{value:'medium',name:'Medium'},{value:'high',name:'High'},
      ] },
    ];
    const send = message => child.stdout.write(JSON.stringify({ jsonrpc:'2.0',...message })+'\n');
    child.stdin.on('data',input => {
      const { id,method,params } = JSON.parse(input);
      const reply = result => send({id,result});
      const update = details => send({ method:'session/update',params:{sessionId:'isolated',update:details} });
      if (method === 'initialize') return reply({protocolVersion:1,authMethods:[{id:'oauth-personal'},{id:'gemini-api-key'}]});
      if (method === 'authenticate') {
        assert.deepEqual(params,{methodId:'oauth-personal'});
        flags.signedIn = true;
        flags.logins++;
        return reply({});
      }
      if (method === 'session/new') {
        assert.deepEqual(params.mcpServers,[]);
        assert.equal(params.cwd,cwd);
        if (!flags.signedIn) return send({ id,error:{code:-32000,message:'Authentication required'} });
        return reply({sessionId:'isolated',configOptions:options()});
      }
      if (method === 'session/set_config_option') {
        if (params.configId === 'model') model = params.value;
        else if (params.configId === 'think') effort = params.value;
        else assert.fail('Unexpected option');
        return reply({configOptions:options()});
      }
      assert.equal(method,'session/prompt');
      const inputText = JSON.parse(params.prompt[0].text);
      prompts.push({model,effort,...inputText});
      if (flags.holdPrompt?.()) return;
      if (flags.tool) update({sessionUpdate:'tool_call'});
      const text = JSON.stringify(mockSpeech(inputText) ?? {translation:inputText.message.replace('Привет','Hola').replace('¿Todo bien?','Всё хорошо?')});
      for (const piece of [text.slice(0,10),text.slice(10)]) update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:piece}});
      reply({stopReason:'end_turn'});
    });
    return child;
  }
  return { prompts,flags,createAntigravity:store => createAntigravityTranslation({
    launch,getSetting:store.getSetting,setSetting:store.setSetting,
  }) };
}

test('Antigravity translates concurrent incoming texts and voice without a paid fallback or automatic send', async t => {
  const agy = antigravityFixture(), path = '/translation/antigravity';
  const f = await fixture(t,{ ...agy,recognizeVoice:async () => ({text:'¿Todo bien?',language:'es'}) });
  agy.flags.signedIn = false;
  assert.match((await f.call(path+'/models',{},403)).error,/личный аккаунт Google/);
  agy.flags.signedIn = true;
  assert.equal((await f.call(path+'/models',{})).models[1].id,'gemini-choice');
  await f.call(path+'/finish',{allowTextSharing:true,token:'no-test'},409);
  const selection = { model:'gemini-choice',effort:'high' };
  const checked = await f.call(path+'/test',selection);
  assert.equal((await f.call('/status')).antigravity.selection,null);
  await f.call(path+'/finish',{allowTextSharing:true,token:checked.token});
  assert.deepEqual((await f.call('/status')).antigravity.selection,{...selection,name:'Gemini Choice'});
  const contact = await f.call('/contacts',{number:inbound.number});
  const draft = await f.call(`/contacts/${contact.id}/draft`,{text:'Привет https://example.com/a'});
  const endpoint = `/drafts/${draft.id}/translate`;
  const first = await f.call(endpoint,{revision:draft.revision});
  assert.equal(first.right_text,'Hola https://example.com/a');
  f.hooks.onMessage({...inbound,body:'¿Todo bien?'});
  f.hooks.onMessage({...inbound,body:'¿Todo bien? 🙂',providerId:'wa-second'});
  f.hooks.onMessage({...inbound,body:'',providerId:'wa-voice',voice:true,
    files:[{name:'voice.ogg',mime:'audio/ogg',content:Buffer.from('OggS')}]});
  const english = await f.call('/contacts',{number:'+12025550102',right_lang:'en'});
  await f.call(`/contacts/${english.id}`,{left_lang:'en',right_lang:'en'});
  f.hooks.onMessage({number:english.number,body:'Good morning!',providerId:'wa-english'});
  await f.waitForIncoming();
  const incoming = (await f.call(`/chats/${contact.id}`)).messages.filter(row => row.direction === 'in');
  assert.deepEqual(incoming.map(row => row.left_text),['Всё хорошо?','Всё хорошо? 🙂','Всё хорошо?']);
  assert.equal(incoming[2].voice_state,'ready');
  assert.equal((await f.call(`/chats/${english.id}`)).messages[0].left_text,'');
  assert.equal(agy.prompts.length,5);
  f.hooks.onExternalMessage({...inbound,body:'',providerId:'phone-voice',voice:true,
    files:[{name:'voice.ogg',mime:'audio/ogg',content:Buffer.from('OggS')}]});
  await f.waitForIncoming();
  const phone = (await f.call('/chats/'+contact.id)).messages.find(row => row.provider_id === 'phone-voice');
  assert.deepEqual([phone.left_text,phone.right_text,phone.voice_state],['¿Todo bien?','Всё хорошо?','ready']);
  agy.flags.tool = true;
  const request = {revision:first.revision,provider:'antigravity'};
  assert.match((await f.call(endpoint,request,502)).error,/запросил инструмент/);
  assert.equal(f.requests.length,0);
  agy.flags.tool = false;
  assert.equal((await f.call(endpoint,request)).right_text,'Hola https://example.com/a');
  assert.ok(agy.prompts.every(prompt => prompt.model === selection.model && prompt.effort === selection.effort));
  assert.doesNotMatch(agy.prompts.at(-1).message,/example\.com/);
  assert.equal(f.sent.length,0);
  await f.call(path+'/off',{});
  await f.call(endpoint,request,409);
  assert.equal(f.requests.length,0);
});

test('Antigravity shutdown cancels an active translation and does not start queued translations', { timeout:4000 }, async () => {
  const agy = antigravityFixture();
  const started = Promise.withResolvers();
  agy.flags.holdPrompt = () => { started.resolve(); return true; };
  const engine = agy.createAntigravity({
    getSetting:() => JSON.stringify({model:'gemini-choice',effort:'high'}),
  });
  const active = assert.rejects(engine.translate('¿Todo bien?','es','ru'),{status:502});
  const queued = assert.rejects(engine.translate('Otro mensaje','es','ru'),{status:502});
  await started.promise;
  engine.stop();
  await Promise.all([active,queued]);
  assert.equal(agy.prompts.length,1);
});

test('Chrome: Google sign-in, thinking, automatic preview and explicit send of the edited translation', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const agy = antigravityFixture(), f = await fixture(t,agy);
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  await f.call('/whatsapp/connect',{});
  await f.call('/contacts',{number:inbound.number,name:'Ana'});
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  await page.getByRole('button',{name:'Настройки'}).click();
  await page.getByRole('button',{name:'Сменить переводчик'}).click();
  const dialog = page.locator('#openai-dialog');
  await dialog.getByRole('radio',{name:/Google Gemini/}).check();
  await dialog.getByRole('button',{name:'Далее'}).click();
  await dialog.getByRole('link',{name:'Установка и вход в Antigravity CLI'}).waitFor();
  agy.flags.signedIn = false;
  await dialog.getByRole('button',{name:'Войти через Google'}).click();
  await dialog.getByRole('combobox',{name:'Модель переводчика'}).selectOption('gemini-choice');
  assert.equal(agy.flags.logins,1);
  await dialog.getByLabel('Уровень размышления').selectOption('high');
  await dialog.getByRole('button',{name:'Проверить',exact:true}).click();
  await dialog.getByText('✓ Проверка прошла').waitFor();
  await dialog.locator('#ai-share').check();
  await dialog.getByRole('button',{name:'Готово'}).click();
  await page.locator('#translator-indicator').getByText('Gemini Choice · Высокий',{exact:true}).waitFor();
  await page.reload();
  await page.locator('#translator-indicator').getByText('Gemini Choice · Высокий',{exact:true}).waitFor();
  assert.equal(await page.locator('#translator-indicator').getAttribute('title'),'Antigravity · Gemini Choice · Высокий (High)');
  await page.locator('#chat-list').getByRole('button',{name:/Ana/}).click();
  f.hooks.onMessage({...inbound,body:'¿Todo bien?'});
  await page.getByLabel('Сообщения').getByText('Всё хорошо?',{exact:true}).waitFor();
  assert.equal(await page.getByText('Перевод по нажатию',{exact:true}).count(),0);
  assert.equal(f.sent.length,0);
  await page.clock.install();
  await page.locator('#compose-text').fill('Привет');
  await page.clock.runFor(2000);
  assert.equal(await page.locator('#compose-preview').isVisible(),false);
  assert.equal(agy.prompts.length,2);
  const arrow = page.locator('#create-draft');
  await page.clock.runFor(650);
  await waitForTranslation(page,'Hola');
  assert.equal(agy.prompts.length,3);
  assert.equal(await arrow.getAttribute('aria-label'),'Отправить');
  assert.equal(f.sent.length,0);
  const right = page.getByRole('textbox',{name:'Перевод для отправки'});
  const saved = page.waitForResponse(response => response.url().endsWith('/edit-translation') && response.ok());
  await right.fill('Hola, ¿qué tal?');
  assert.equal(await arrow.getAttribute('data-ready'),'');
  await saved;
  await page.reload();
  await page.locator('#chat-list').getByRole('button',{name:/Ana/}).click();
  await waitForTranslation(page,'Hola, ¿qué tal?');
  await page.locator('#create-draft[data-ready]').waitFor();
  await right.fill('');
  assert.equal(await arrow.isDisabled(),true);
  await right.press('Enter');
  assert.equal(f.sent.length,0);
  await right.fill('Hola, ¿qué tal?');
  await right.press('Shift+Enter');
  await page.keyboard.insertText('lol ');
  await page.getByRole('button',{name:'Добавить смайлик'}).click();
  await page.getByRole('button',{name:'Лёгкая улыбка'}).click();
  assert.equal(await right.inputValue(),'Hola, ¿qué tal?\nlol 🙂');
  assert.equal(await page.locator('#compose-text').inputValue(),'Привет');
  assert.equal(await arrow.getAttribute('data-ready'),'');
  await right.press('Enter');
  await page.getByRole('img',{ name:'Отправлено',exact:true }).waitFor();
  assert.deepEqual(f.sent,[{number:inbound.number,body:'Hola, ¿qué tal?\nlol 🙂'}]);
  assert.equal(agy.prompts.length,3);
  assert.equal(f.requests.length,0);
});

function claudeFixture() {
  const requests = [];
  const flags = { signedIn:false,apiKey:false,logins:0 };
  async function run(_binary,args,{input}) {
    if (args[0] === 'auth') {
      assert.deepEqual(args,['auth','login','--claudeai']);
      flags.signedIn = true;
      flags.logins++;
      return '';
    }
    assert.equal(args[args.indexOf('--tools')+1],'');
    assert.ok(args.includes('--strict-mcp-config') && args.includes('--no-session-persistence'));
    if (args.includes('stream-json')) {
      const initializer = JSON.parse(input);
      assert.equal(initializer.request.subtype,'initialize');
      return JSON.stringify({ type:'control_response',response:{ subtype:'success',request_id:initializer.request_id,response:{
        account:flags.signedIn ? { subscriptionType:'pro',tokenSource:'none',apiProvider:'firstParty',apiKeySource:flags.apiKey ? 'ANTHROPIC_API_KEY' : 'none' } : {tokenSource:'none'},
        models:[{value:'sonnet',displayName:'Sonnet',supportedEffortLevels:['low','high']},{value:'haiku',displayName:'Haiku'}],
      } } });
    }
    const task = JSON.parse(input);
    requests.push({ model:args[args.indexOf('--model')+1],effort:args.includes('--effort') ? args[args.indexOf('--effort')+1] : '',task });
    return JSON.stringify({ subtype:'success',structured_output:mockSpeech(task) ?? {
      translation:task.message.replace('Привет','Hola').replace('¿Todo bien?','Всё хорошо?'),
    } });
  }
  return { flags,requests,createClaude:store => createClaudeTranslation({run,getSetting:store.getSetting,setSetting:store.setSetting}) };
}

test('provider settings survive restart and switching between ChatGPT, Claude, and Antigravity', async t => {
  const tmp = mkdtempSync(join(tmpdir(),'samereply-providers-'));
  const database = join(tmp,'workspace.sqlite');
  const claude = claudeFixture(), agy = antigravityFixture();
  const options = {database,...claude,...agy,...openAIFixture(t)};
  const f = await fixture(t,options);
  t.after(async () => { await f.stop(); rmSync(tmp,{recursive:true,force:true}); });
  const directTerms = {mode:'chatgpt',model:'gpt-6-luna',effort:'medium'};
  f.store.setSetting('direct_selection',JSON.stringify(directTerms));
  const path = '/translation/claude';
  await f.call(path+'/models',{},403);
  assert.equal((await f.call(path+'/sign-in',{})).models[0].id,'sonnet');
  claude.flags.apiKey = true;
  await f.call(path+'/test',{model:'sonnet',effort:'high'},403);
  assert.equal(claude.requests.length,0);
  claude.flags.apiKey = false;
  await f.call(path+'/test',{model:'haiku',effort:'high'},409);
  const trial = await f.call(path+'/test',{model:'sonnet',effort:'high'});
  await f.call(path+'/finish',{allowTextSharing:true,token:trial.token});
  const agyTrial = await f.call('/translation/antigravity/test',{model:'gemini-choice',effort:'low'});
  await f.call('/translation/antigravity/finish',{allowTextSharing:true,token:agyTrial.token});
  await f.stop();
  const reopened = await fixture(t,options);
  t.after(() => reopened.stop());
  const status = await reopened.call('/status');
  assert.equal(status.externalProvider,'antigravity');
  assert.equal(status.antigravity.selection.effort,'low');
  assert.deepEqual(status.claude.selection,{model:'sonnet',name:'Sonnet',effort:'high'});
  for (const [key,value] of Object.entries(directTerms)) assert.equal(status.openai[key],value);
  const confirm = await reopened.call(path+'/test',status.claude.selection);
  await reopened.call(path+'/finish',{allowTextSharing:true,token:confirm.token});
  const mailbox = await reopened.call('/contacts',{email:'ana@example.com'});
  reopened.emailHooks.onMessage({email:mailbox.email,body:'¿Todo bien?',providerId:'mail-first'});
  await reopened.waitForIncoming();
  assert.equal((await reopened.call(`/chats/${mailbox.id}`)).messages[0].left_text,'Всё хорошо?');
  assert.equal(reopened.mailed.length,0);
  const contact = await reopened.call('/contacts',{number:inbound.number});
  const draft = await reopened.call(`/contacts/${contact.id}/draft`,{text:'Привет'});
  const endpoint = `/drafts/${draft.id}/translate`;
  await reopened.call(endpoint,{revision:draft.revision,fingerprint:status.translatorFingerprint},409);
  assert.equal((await reopened.call(endpoint,{revision:draft.revision,provider:'claude'})).right_text,'Hola');
  assert.equal(claude.requests.at(-1).effort,'high');
  assert.equal(reopened.requests.length,0);
  assert.equal(reopened.sent.length,0);
  await reopened.stop();
});

test('Chrome: Claude subscription sign-in is in settings and restores the chosen model and thinking', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const claude = claudeFixture(), f = await fixture(t,claude);
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  await page.getByRole('button',{name:'Настройки'}).click();
  await page.getByRole('button',{name:'Сменить переводчик'}).click();
  const dialog = page.locator('#openai-dialog');
  await dialog.getByRole('radio',{name:/Claude Code/}).check();
  await dialog.getByRole('button',{name:'Далее'}).click();
  assert.equal(await dialog.getByLabel('Свой API-ключ').isVisible(),false);
  await dialog.getByRole('button',{name:'Войти через Claude'}).click();
  const model = dialog.getByRole('combobox',{name:'Модель переводчика'}), effort = dialog.getByLabel('Уровень размышления');
  await model.selectOption('haiku');
  assert.equal(await effort.isDisabled(),true);
  await model.selectOption('sonnet');
  await effort.selectOption('high');
  await dialog.getByRole('button',{name:'Проверить',exact:true}).click();
  await dialog.locator('#ai-share').check();
  await dialog.getByRole('button',{name:'Готово'}).click();
  const badge = page.locator('#translator-indicator');
  await badge.getByText('Sonnet · Высокий',{exact:true}).waitFor();
  await page.reload();
  await badge.getByText('Sonnet · Высокий',{exact:true}).waitFor();
  assert.equal(await badge.getAttribute('title'),'Claude · Sonnet · Высокий (High)');
  await badge.click();
  assert.equal(await dialog.getByRole('radio',{name:/Claude Code/}).isChecked(),true);
  await dialog.getByRole('button',{name:'Далее'}).click();
  await dialog.getByRole('button',{name:'Использовать существующий вход'}).click();
  await model.waitFor();
  assert.equal(await model.inputValue(),'sonnet');
  assert.equal(await effort.inputValue(),'high');
  assert.equal(claude.flags.logins,1);
  assert.equal(f.sent.length,0);
});

function keyApiFixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'samereply-api-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const key = 'local-fake-key-for-tests-only', calls = [], flags = { failure:0 };
  const codec = { seal:value => Buffer.from(value).reverse(),open:value => value.reverse().toString() };
  const file = provider => join(dir,provider+'.json');
  function engine(store,provider) {
    const claude = provider === 'claude-api';
    return createKeyTranslation({provider,file:file(provider),codec,getSetting:store.getSetting,setSetting:store.setSetting,
      async http(url,options) {
        const u = new URL(url), headers = new Headers(options.headers);
        assert.equal(u.origin,claude ? 'https://api.anthropic.com' : 'https://generativelanguage.googleapis.com');
        assert.equal(options.redirect,'error');
        assert.ok(!url.includes(key));
        assert.equal(headers.get(claude ? 'anthropic-version' : 'api-revision'),claude ? '2026-10-21' : '2026-05-20');
        if (headers.get(claude ? 'authorization' : 'x-goog-api-key') !== (claude ? 'Bearer ' : '')+key) {
          return Response.json({error:'private provider error'}, {status:401});
        }
        if (!options.body) {
          if (claude) return u.searchParams.has('after_id')
            ? Response.json({data:[{type:'model',id:'claude-haiku',display_name:'Haiku'}]})
            : Response.json({has_more:true,last_id:'sonnet',data:[{type:'model',id:'claude-sonnet',display_name:'Sonnet',capabilities:{
              effort:{low:{supported:true},high:{supported:true}},structured_outputs:{supported:true},
              thinking:{types:{adaptive:{supported:true}}},
            }}]});
          return Response.json({models:[
            {name:'models/gemini-4-neon',displayName:'Gemini Neon',supportedGenerationMethods:['generateContent']},
            {name:'models/gemini-2.5-flash',displayName:'Gemini Flash',supportedGenerationMethods:['generateContent']},
            {name:'models/gemini-3-image',supportedGenerationMethods:['generateContent']},
          ]});
        }
        assert.equal(u.pathname,claude ? '/v1/messages' : '/v1beta/interactions');
        const body = JSON.parse(options.body);
        const input = JSON.parse(claude ? body.messages[0].content : body.input);
        calls.push({provider,body,input});
        if (flags.failure) return Response.json({error:'private provider error'}, {status:flags.failure});
        const label = claude ? 'Claude' : 'Gemini';
        const translation = input.message.replace(/[\p{Script=Cyrillic}]+/gu,label);
        const output = {type:'text',text:JSON.stringify(mockSpeech(input) ?? {translation})};
        return Response.json(claude ? {stop_reason:'end_turn',content:[{type:'thinking',thinking:'private thought'},output]} :
          {status:'completed',steps:[{type:'thought',content:[{type:'text',text:'private thought'}]},
            {type:'model_output',content:[output]}]});
      },
    });
  }
  return {key,calls,flags,file,database:join(dir,'dialog.sqlite'),
    createKeys:store => ({claudeApi:engine(store,'claude-api'),geminiApi:engine(store,'gemini-api')})};
}

test('Claude and Gemini API keys stay scoped, persist, and activate only after a test and finish', async t => {
  const api = keyApiFixture(t), f = await fixture(t,api);
  const claude = '/translation/claude-api', gemini = '/translation/gemini-api';
  assert.doesNotMatch((await f.call(claude+'/key',{key:'wrong-key-no-such-credential'},403)).error,/private/);
  const {models} = await f.call(claude+'/key',{key:api.key});
  assert.deepEqual(models.map(m => [m.id,m.efforts]),[['claude-sonnet',['low','high']],['claude-haiku',[]]]);
  assert.doesNotMatch(readFileSync(api.file('claude-api'),'utf8'),new RegExp(api.key));
  const g = await f.call(gemini+'/key',{key:api.key});
  assert.deepEqual(g.models.map(m => m.id),['gemini-4-neon','gemini-2.5-flash']);
  assert.equal((await f.call('/status')).externalProvider,'');
  assert.equal(api.calls.length,0);
  await f.call(claude+'/finish',{allowTextSharing:true,token:'bogus'},409);
  await f.call(claude+'/test',{model:'claude-haiku',effort:'high'},409);
  const trial = await f.call(claude+'/test',{model:'claude-sonnet',effort:'high'});
  assert.equal((await f.call('/status')).externalProvider,'');
  await f.call(claude+'/finish',{allowTextSharing:true,token:trial.token});
  const contact = await f.call('/contacts',{number:inbound.number});
  const draftPath = `/contacts/${contact.id}/draft`;
  const draft = await f.call(draftPath,{text:'Привет https://example.com/a'});
  const endpoint = `/drafts/${draft.id}/translate`;
  const translated = await f.call(endpoint,{revision:draft.revision,provider:'claude-api'});
  assert.equal(translated.right_text,'Claude https://example.com/a');
  const last = api.calls.at(-1);
  assert.equal(last.body.model,'claude-sonnet');
  assert.equal(last.body.output_config.effort,'high');
  assert.equal(last.body.thinking.type,'adaptive');
  assert.doesNotMatch(last.input.message,/example\.com/);
  const next = await f.call(gemini+'/test',{model:'gemini-4-neon',effort:'xhigh'});
  await f.call(gemini+'/finish',{allowTextSharing:true,token:next.token});
  const edited = await f.call(draftPath,{text:draft.left_text,previous:{id:draft.id,revision:translated.revision}});
  await f.call(endpoint,{revision:edited.revision,provider:'claude-api'},409);
  assert.equal((await f.call(endpoint,{revision:edited.revision,provider:'gemini-api'})).right_text,'Gemini https://example.com/a');
  assert.equal(api.calls.at(-1).body.generation_config.thinking_level,'xhigh');
  assert.equal(api.calls.at(-1).body.store,false);
  assert.equal(f.requests.length,0);
  assert.equal(f.sent.length,0);
  await f.stop();
  const reopened = await fixture(t,api);
  const status = await reopened.call('/status');
  assert.equal(status.externalProvider,'gemini-api');
  assert.deepEqual(status.geminiApi,{key:true,selection:{model:'gemini-4-neon',name:'Gemini Neon',effort:'xhigh'}});
  assert.equal(status.claudeApi.selection.effort,'high');
  assert.doesNotMatch(JSON.stringify(status),new RegExp(api.key));
  api.flags.failure = 429;
  const retry = await reopened.call(draftPath,{text:'Заново'});
  assert.doesNotMatch((await reopened.call(`/drafts/${retry.id}/translate`,{revision:retry.revision},429)).error,/private/);
  assert.equal(reopened.requests.length,0);
  await reopened.call(gemini+'/disconnect',{});
  assert.equal((await reopened.call('/status')).geminiApi.key,false);
  assert.equal((await reopened.call('/status')).claudeApi.key,true);
  assert.equal(readFileSync(api.file('gemini-api')).reverse().toString(),'{}');
  await reopened.stop();
});

test('Chrome: choose an API provider, model and thinking, then restore them after reload', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const api = keyApiFixture(t), f = await fixture(t,{...api,...openAIFixture(t)});
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  await page.getByRole('button',{name:'Настройки'}).click();
  await page.getByRole('button',{name:'Сменить переводчик'}).click();
  const dialog = page.locator('#openai-dialog');
  await dialog.locator('#method-key').click();
  for (const name of ['OpenAI','Claude','Gemini']) await dialog.getByRole('radio',{name:'Свой ключ API '+name}).waitFor();
  await dialog.getByRole('radio',{name:'Свой ключ API Gemini'}).check();
  await dialog.getByRole('button',{name:'Далее'}).click();
  const key = dialog.getByLabel('Свой API-ключ');
  assert.equal(await key.getAttribute('type'),'password');
  await key.fill(api.key);
  await dialog.getByRole('button',{name:'Далее'}).click();
  const model = dialog.getByRole('combobox',{name:'Модель переводчика'}), effort = dialog.getByLabel('Уровень размышления');
  await model.selectOption('gemini-2.5-flash');
  assert.equal(await effort.isVisible(),false);
  await model.selectOption('gemini-4-neon');
  await effort.selectOption('xhigh');
  await dialog.getByRole('button',{name:'Проверить',exact:true}).click();
  await dialog.locator('#ai-share').check();
  await dialog.getByRole('button',{name:'Готово'}).click();
  const badge = page.locator('#translator-indicator');
  await badge.getByText('Gemini Neon · Очень высокий',{exact:true}).waitFor();
  assert.equal(await badge.getAttribute('title'),'Gemini API · Gemini Neon · Очень высокий (Extra High)');
  await page.reload();
  await badge.click();
  await dialog.waitFor();
  assert.equal(await dialog.getByRole('radio',{name:'Свой ключ API Gemini'}).isChecked(),true);
  await dialog.getByRole('button',{name:'Далее'}).click();
  assert.equal(await key.isVisible(),false);
  await dialog.getByRole('button',{name:'Далее'}).click();
  await model.waitFor();
  assert.equal(await model.inputValue(),'gemini-4-neon');
  assert.equal(await effort.inputValue(),'xhigh');
  assert.equal(f.sent.length,0);
});

test('translator readiness requires credentials, not just a saved model; no fallback', async t => {
  const f = await fixture(t,{...keyApiFixture(t),...openAIFixture(t)});
  for (const id of ['claude-api','gemini-api','api','chatgpt']) {
    const external = id.endsWith('-api');
    f.store.setSetting('external_translation',external ? id : '');
    f.store.setSetting(external ? id+'_selection' : 'direct_selection',JSON.stringify({mode:id,model:'remembered'}));
    assert.equal((await f.call('/status')).translatorReady,false,id);
  }
  assert.equal(f.requests.length,0);
});

test('a new adapter inherits consent, automatic incoming translation, draft context and chat lock', async t => {
  const calls = [];
  const method = ['future-api',{name:'Test',adapter:'futureApi',kind:'key'}];
  externalMethods.push(method);
  t.after(() => externalMethods.splice(externalMethods.indexOf(method),1));
  let selected;
  const f = await fixture(t,{createKeys:() => ({futureApi:{
    status:() => selected, hasKey:() => true,
    finish() { selected = {model:'example'}; },
    async translate(text,from,to,context) {
      calls.push({text,from,to,context});
      return to === 'es' ? 'Hola' : 'Всё хорошо!';
    },
  }})});
  await f.call('/translation/future-api/finish',{},403);
  assert.equal(selected,undefined);
  await f.call('/translation/future-api/finish',{allowTextSharing:true});
  assert.equal((await f.call('/status')).translatorReady,true);
  const c = await f.call('/contacts',{number:inbound.number,left_lang:'ru',right_lang:'es'});
  f.hooks.onMessage(inbound);
  await f.waitForIncoming();
  const draft = await f.call('/contacts/'+c.id+'/draft',{text:'Привет'});
  const preview = await f.call('/drafts/'+draft.id+'/translate',{revision:draft.revision});
  assert.equal(preview.right_text,'Hola');
  assert.deepEqual(calls.map(({text,from,to}) => [text,from,to]),[
    [inbound.body,'es','ru'],['Привет','ru','es']]);
  assert.equal(calls[1].context.history.at(-1).text,inbound.body);
  await f.call('/contacts/'+c.id+'/ai-lock',{locked:true});
  f.hooks.onMessage({...inbound,providerId:'private',body:'Privado'});
  await f.waitForIncoming();
  assert.equal(calls.length,2);
  assert.equal(f.requests.length,0);
  assert.equal(f.sent.length,0);
});

test('translator queue prioritizes a draft, cancels pending work and rejects late results after off', async t => {
  const calls = [], first = Promise.withResolvers(), draft = Promise.withResolvers();
  const f = await fixture(t,{createClaude:() => ({
    status:() => ({model:'mock'}), concurrency:1,
    async translate(text,from,to,context,signal) {
      calls.push({text,signal});
      return calls.length === 1 ? first.promise : draft.promise;
    },
  })});
  f.store.setSetting('external_translation','claude');
  const contact = await f.call('/contacts',{number:inbound.number});
  const d = await f.call('/contacts/'+contact.id+'/draft',{text:'Привет'});
  f.hooks.onMessage(inbound);
  f.hooks.onMessage({...inbound,providerId:'second',body:'Hola, amigo!'});
  const started = Promise.withResolvers();
  const original = f.store.translationParts;
  f.store.translationParts = (...args) => { started.resolve(); return original(...args); };
  const response = f.call('/drafts/'+d.id+'/translate',{revision:d.revision},409);
  await started.promise;
  assert.equal(calls.length,1);
  first.resolve('Первый');
  await delay(0);
  assert.deepEqual(calls.map(c => c.text),[inbound.body,'Привет']);
  await f.call('/translation/claude/off',{});
  assert.ok(calls[1].signal.aborted);
  draft.resolve('late');
  await response;
  await f.waitForIncoming();
  assert.equal(calls.length,2);
  assert.equal(f.requests.length,0);
  assert.ok(!f.store.draftAt(d.id,d.revision).right_text);
});

test('translation opt-in accepts local ChatGPT sign-in, not an API-key login', async t => {
  const { call, requests } = await fixture(t);
  await call('/translation/disconnect', {});
  assert.equal((await call('/status')).translationConfigured, false);
  await call('/translation/connect', {allowTextSharing:true});
  assert.equal((await call('/status')).translationConfigured, true);
  assert.equal(requests.length, 0);
  const other = await fixture(t, { login:'Logged in using an API key' });
  await other.call('/translation/disconnect', {});
  await other.call('/translation/connect', {allowTextSharing:true}, 503);
  assert.equal((await other.call('/status')).translationConfigured, false);
});

test('HTTP: edit invalidates translation; explicit send and reply keep one contact and manual lane', async t => {
  const f = await fixture(t), { call, sent, hooks, requests } = f;
  const start = await call('/board');
  assert.equal(start.lanes.length, 3);
  const { id: lane } = await call('/lanes', { name:'Архив' });
  await call(`/lanes/${lane}`, { name:'Мои клиенты' });
  const c = await call('/contacts', { number:'+1 (202) 555-0101', name:'Клиент' });
  assert.equal((await call('/contacts', { number:c.number })).id, c.id);
  await call(`/contacts/${c.id}`, { lane, name:'Клиент Анна' });
  await call('/whatsapp/connect', {});
  assert.equal((await call('/status')).whatsapp.state, 'connected');
  const draft = await call(`/contacts/${c.id}/draft`, { text:'Привет' });
  const path = `/drafts/${draft.id}`;
  await call(`${path}/send`, { revision:0 }, 409);
  await call(`${path}/edit-translation`, { revision:0, text:'Hola' }, 409);
  const first = await call(`${path}/translate`, { revision:0 });
  assert.equal(first.right_text, 'Hola');
  const edited = await call(`${path}/edit`, { revision:first.revision, text:'Привет, как дела?' });
  assert.equal(edited.right_text, '');
  await call(`${path}/send`, { revision:first.revision }, 409);
  assert.equal(sent.length, 0);
  const second = await call(`${path}/translate`, { revision:edited.revision });
  await call(`${path}/edit-translation`, { revision:second.revision, text:' ' }, 400);
  const manual = await call(`${path}/edit-translation`, { revision:second.revision, text:'Hola, ¿cómo estás? 🙂' });
  assert.equal(manual.left_text,edited.left_text);
  await call(`${path}/send`, { revision:second.revision }, 409);
  const result = await call(`${path}/send`, { revision:manual.revision });
  assert.equal(result.state, 'sent');
  assert.deepEqual(sent, [{ number:c.number, body:'Hola, ¿cómo estás? 🙂' }]);
  assert.equal((await call('/board')).contacts[0].direction, 'out');
  await call(`${path}/edit`, { revision:second.revision, text:'Нет' }, 409);
  await call(`${path}/send`, { revision:second.revision }, 409);
  hooks.onReceipt('out-0','delivered');
  hooks.onMessage(inbound); hooks.onMessage(inbound);
  await delay(5);
  const chat = await call(`/chats/${c.id}`);
  assert.equal(chat.contact.lane, lane);
  assert.equal(chat.contact.name, 'Клиент Анна');
  assert.equal(chat.messages.length, 2);
  assert.equal(chat.messages[0].state, 'delivered');
  assert.equal(chat.messages[1].right_text, 'Todo bien!');
  assert.equal(chat.messages[1].left_text, 'Всё хорошо!');
  assert.deepEqual([requests[2].from, requests[2].to], ['Español', 'Русский']);
  for (const query of ['ВСЁ ХОРОШО', 'TODO BIEN', 'АННА', '+1 (202) 555-0101']) {
    assert.equal((await call(`/board?q=${encodeURIComponent(query)}`)).contacts[0].direction, 'in');
  }
  hooks.onMessage({ ...inbound, number:'+12025550103' });
  const board = await call('/board');
  assert.equal(board.contacts.find(contact => contact.number === '+12025550103').lane, start.lanes[0].id);
  assert.equal(board.contacts.find(contact => contact.number === c.number).lane, lane);
});

test('each contact keeps language A and B, and incoming translation reverses only its own pair', async t => {
  const { call, hooks, requests } = await fixture(t);
  const a = await call('/contacts', { number:inbound.number });
  const b = await call('/contacts', { number:'+12025550103' });
  await call(`/contacts/${a.id}`, { left_lang:'ru', right_lang:'en' });
  await call(`/contacts/${b.id}`, { left_lang:'es', right_lang:'ru' });
  for (const id of [a.id, b.id]) {
    const d = await call(`/contacts/${id}/draft`, { text:'Same text in both test cases' });
    await call(`/drafts/${d.id}/translate`, { revision:d.revision });
  }
  hooks.onMessage(inbound);
  hooks.onMessage({ ...inbound, number:b.number });
  for (let i = 0; i < 25 && requests.length < 4; i++) await delay(10);
  assert.deepEqual(requests.slice(0, 2).map(r => [r.from, r.to]), [['Русский','English'], ['Español','Русский']]);
  assert.deepEqual(requests.slice(2).map(r => `${r.from}:${r.to}`).sort(), ['English:Русский', 'Русский:Español'].sort());
  assert.match(requests[0].policy, /language A.*language B/);
  assert.equal(requests[0].skills[0].name, 'translation');
});

test('first clear language wins, English skips translation, and only future cards use new preferences', async t => {
  const f = await fixture(t);
  const pair = c => [c.left_lang, c.right_lang];
  const english = 'I need some things from you, can you help me with this?';
  const portuguese = 'Olá, tudo bem? Você pode me ajudar com este pedido?';
  const spanish = 'Hola, ¿me puedes ayudar con este pedido?';
  const ada = 'ada@example.com', bia = 'bia@example.com', ana = 'ana@example.com';
  const mail = (email, body, id) => f.emailHooks.onMessage({ email, body, providerId:id });
  const getContact = async email => (await f.call('/board')).contacts.find(c => c.email === email);
  const chat = async email => f.call(`/chats/${(await getContact(email)).id}`);
  assert.deepEqual(await f.call('/languages'), { primary:'ru', fluent:['en'] });
  mail(ada,'OK','short');
  assert.deepEqual(pair((await chat(ada)).contact),['ru','']);
  assert.equal(f.requests.length,0);
  const unknown = await f.call(`/contacts/${(await getContact(ada)).id}/draft`, { text:'Не отправляй' });
  await f.call(`/drafts/${unknown.id}/send`, { revision:unknown.revision }, 409);
  mail(ada,english,'en');
  let history = await chat(ada);
  assert.deepEqual(pair(history.contact),['en','en']);
  const received = history.messages.find(message => message.provider_id === 'en');
  assert.equal(received.right_text,english);
  assert.equal(received.left_text,'');
  assert.equal(f.requests.length,0);
  await f.call('/email/connect',{ address:'owner@example.com' });
  const original = 'Yes, I can help.';
  const raw = await f.call(`/contacts/${history.contact.id}/draft`, { text:original });
  assert.equal((await f.call(`/drafts/${raw.id}/send`, { revision:raw.revision, checkRoute:true })).state,'sent');
  assert.equal(f.mailed[0].body,original);
  assert.equal(f.requests.length,0);
  await f.call(`/contacts/${history.contact.id}`, { left_lang:'ru', right_lang:'en' });
  mail(ada,english,'en-again');
  mail(bia,portuguese,'pt');
  mail(ana,spanish,'es');
  await f.waitForIncoming();
  assert.deepEqual(pair((await chat(ada)).contact),['ru','en']);
  assert.deepEqual(pair((await chat(bia)).contact),['ru','pt']);
  assert.deepEqual(pair((await chat(ana)).contact),['ru','es']);
  assert.deepEqual(f.requests.map(r => `${r.from}:${r.to}`).sort(), ['English:Русский','Español:Русский','Português:Русский']);
  await f.call('/languages', { primary:'en', fluent:['pt','en'] });
  assert.deepEqual(await f.call('/languages'), { primary:'en', fluent:['pt'] });
  mail('bia2@example.com',portuguese,'pt-2');
  assert.deepEqual(pair((await chat('bia2@example.com')).contact),['pt','pt']);
  mail(bia,english,'en-from-bia');
  assert.deepEqual(pair((await chat(bia)).contact),['ru','pt']);
  await f.call('/languages', { primary:'XX', fluent:[] }, 400);
  history = await chat(ada);
  assert.equal(history.messages.find(m => m.provider_id === 'en').left_text,'');
});

test('a live own WhatsApp message mirrors into an existing card once without re-sending it', async t => {
  const f = await fixture(t);
  const card = await f.call('/contacts', { number:inbound.number, email:'ana@example.com' });
  await f.call('/whatsapp/connect',{});
  const draft = await f.call(`/contacts/${card.id}/draft`, { text:'Привет' });
  const translated = await f.call(`/drafts/${draft.id}/translate`, { revision:draft.revision });
  const sent = await f.call(`/drafts/${draft.id}/send`, { revision:translated.revision });
  f.hooks.onExternalMessage({ ...inbound, providerId:sent.provider_id });
  const raw = { key:{ id:'from-phone', fromMe:true, remoteJid:'12025550101@s.whatsapp.net' },
    message:{ conversation:'I have just answered you on my phone.' }, messageTimestamp:1234567890, pushName:'Owner' };
  assert.equal(await incomingMessage(raw),undefined);
  const own = await incomingMessage(raw, undefined, undefined, true);
  f.hooks.onExternalMessage(own);
  f.hooks.onExternalMessage(own);
  f.hooks.onExternalMessage({ ...own, providerId:'no-contact', number:'+12025550109' });
  const { messages } = await f.call(`/chats/${card.id}`);
  assert.equal(messages.length,2);
  assert.equal(messages[1].direction,'out');
  assert.equal(messages[1].external,1);
  assert.equal(messages[1].left_text,own.body);
  assert.equal(messages[1].left_lang,'en');
  assert.equal((await f.call('/board')).contacts[0].unread,0);
  assert.equal((await f.call('/board')).contacts.length,1);
  assert.equal(f.sent.length,1);
  assert.equal(f.requests.length,1);
});

test('transport timeout never automatically resends; late receipt reconciles the same row', async t => {
  const { call, sent, hooks } = await fixture(t, { timeout:true });
  const c = await call('/contacts', { number:inbound.number });
  await call('/whatsapp/connect', {});
  const d = await call(`/contacts/${c.id}/draft`, { text:'Привет' });
  const translated = await call(`/drafts/${d.id}/translate`, { revision:d.revision });
  const { state } = await call(`/drafts/${d.id}/send`, { revision:translated.revision });
  assert.equal(state, 'uncertain');
  await call(`/drafts/${d.id}/send`, { revision:translated.revision }, 409);
  assert.equal(sent.length, 1);
  hooks.onReceipt('out-0', 'delivered');
  assert.equal((await call(`/chats/${c.id}`)).messages[0].state, 'delivered');
});

test('a reply in the same WhatsApp second follows the sent message and calls for an answer', async t => {
  const now = 1796610416789;
  t.mock.method(Date, 'now', () => now);
  const { call, hooks } = await fixture(t);
  const c = await call('/contacts', { number:inbound.number });
  await call('/whatsapp/connect', {});
  const draft = await call(`/contacts/${c.id}/draft`, { text:'Привет' });
  const { revision } = await call(`/drafts/${draft.id}/translate`, { revision:draft.revision });
  await call(`/drafts/${draft.id}/send`, { revision });
  hooks.onMessage({ ...inbound, timestamp:Math.floor(now / 1000) * 1000 });
  const { messages } = await call(`/chats/${c.id}`);
  assert.deepEqual(messages.map(message => message.direction), ['out', 'in']);
  const { contacts } = await call('/board');
  assert.equal(contacts[0].direction, 'in');
});

test('late translation cannot overwrite an edited source; foreign origin cannot send commands', async t => {
  let release, ready;
  const started = new Promise(resolve => { ready = resolve; });
  const { call, url } = await fixture(t, { translateRequest: async () => {
    ready();
    return await new Promise(resolve => { release = () => resolve(JSON.stringify({ translation:'Hola' })); });
  } });
  const c = await call('/contacts', { number:inbound.number });
  const d = await call(`/contacts/${c.id}/draft`, { text:'Привет' });
  const translating = call(`/drafts/${d.id}/translate`, { revision:0 }, 409);
  await started;
  const revised = await call(`/drafts/${d.id}/edit`, { revision:0, text:'До свидания' });
  release(); await translating;
  assert.equal((await call(`/chats/${c.id}`)).messages[0].right_text, revised.right_text);
  const result = await fetch(`${url}/api/whatsapp/connect`, { method:'POST', headers:{ origin:'https://elsewhere.invalid', 'Content-Type':'application/json' }, body:'{}' });
  assert.equal(result.status,403);
  assert.equal((await call('/status')).whatsapp.state,'idle');
});

test('Baileys incoming parser: unknown direct LID, id, time, sender; ignores groups and own messages', async () => {
  const raw = { key:{ id:'ABC', remoteJid:'777777@lid' }, message:{ conversation:'Todo bien!' }, messageTimestamp:1234567890, pushName:'Ana' };
  assert.deepEqual(await incomingMessage(raw, () => '12025550101:4@s.whatsapp.net'),
    { ...inbound, name:'Ana', providerId:'ABC', timestamp:1234567890000 });
  assert.equal(await incomingMessage({ ...raw, key:{ ...raw.key, fromMe:true } }, () => ''), undefined);
  assert.equal(await incomingMessage({ ...raw, key:{ ...raw.key, remoteJid:'123@g.us' } }, () => ''), undefined);
});

const schoolGroup = { jid:'120363040000000101@g.us',name:'Родители 4-Б' };
const neighbourGroup = { jid:'120363040000000102@g.us',name:'Объявления дома' };

test('selected WhatsApp groups start at opt-in, translate only new messages, and keep replies in the group', async t => {
  const f = await fixture(t,{ waGroups:[schoolGroup,neighbourGroup] });
  await f.call('/whatsapp/groups/list',{},409);
  await f.call('/whatsapp/connect',{});
  assert.deepEqual(await f.call('/whatsapp/groups/list',{}),[schoolGroup,neighbourGroup]);
  assert.deepEqual((await f.call('/board?view=groups')).contacts,[]);
  await f.call('/whatsapp/groups/enable',{ jid:'1@g.us',language:'es' },404);
  const group = await f.call('/whatsapp/groups/enable',{ jid:schoolGroup.jid,language:'es' });
  assert.equal((await f.call('/whatsapp/groups/enable',{ jid:schoolGroup.jid,language:'es' })).group_since,group.group_since);
  const incomingGroup = { group:schoolGroup.jid, name:'Lucía', participant:'12025550101@s.whatsapp.net',
    body:'Mañana los chicos tienen que traer la hoja firmada a la escuela.',timestamp:group.group_since + 2000 };
  f.hooks.onMessage({ ...incomingGroup,providerId:'history',timestamp:group.group_since-1000 });
  f.hooks.onMessage({ ...incomingGroup,providerId:'other-group',group:neighbourGroup.jid });
  f.hooks.onMessage({ ...incomingGroup,providerId:'fresh' });
  f.hooks.onMessage({ ...incomingGroup,providerId:'english',name:'Max',body:'Please bring the signed form to school tomorrow morning.' });
  await f.waitForIncoming();
  const groupChat = await f.call(`/chats/${group.id}`);
  const [spanish,english] = groupChat.messages;
  assert.deepEqual(groupChat.messages.map(m => m.provider_id),['fresh','english']);
  assert.equal(spanish.group_sender,'Lucía');
  assert.equal(spanish.left_text,'OK');
  assert.equal(english.left_text,'');
  assert.equal(english.group_sender,'Max');
  assert.equal(f.requests.length,1);
  const board = await f.call('/board');
  assert.deepEqual(board.contacts.map(c => [c.id,c.group_sender,c.unread]),[[group.id,'Max',2]]);
  assert.equal(board.lanes[0].total,1);
  assert.deepEqual((await f.call('/board?view=archive')).contacts,[]);
  await f.call(`/contacts/${group.id}`,{ email:'wrong@example.com' },400);
  const draft = await f.call(`/contacts/${group.id}/draft`,{ text:'Привет',replyTo:spanish.id });
  await f.call(`/drafts/${draft.id}/send`,{ revision:draft.revision },409);
  assert.equal(f.sent.length,0);
  const translated = await f.call(`/drafts/${draft.id}/translate`,{ revision:draft.revision });
  assert.equal(f.sent.length,0);
  await f.call(`/drafts/${draft.id}/send`,{ revision:translated.revision,checkRoute:true });
  assert.deepEqual(f.sent,[{ number:schoolGroup.jid,body:'Hola',thread:{ id:'fresh',text:incomingGroup.body,participant:incomingGroup.participant } }]);
  const next = await f.call(`/contacts/${group.id}/draft`,{ text:'Привет' });
  const preview = await f.call(`/drafts/${next.id}/translate`,{ revision:next.revision });
  await f.call(`/whatsapp/groups/${group.id}/disable`,{});
  assert.equal(f.hooks.groupEnabled(schoolGroup.jid),false);
  assert.deepEqual((await f.call('/board')).contacts,[]);
  assert.deepEqual((await f.call('/board?view=archive&status=disconnected')).contacts.map(c => c.id),[group.id]);
  f.hooks.onMessage({ ...incomingGroup,providerId:'paused',timestamp:group.group_since+10000 });
  assert.equal((await f.call(`/chats/${group.id}`)).messages.length,4);
  await f.call(`/drafts/${next.id}/send`,{ revision:preview.revision },409);
  assert.equal(f.sent.length,1);
});

test('group attachment is skipped before download unless selected and new', async () => {
  const packet = { key:{ id:'group-file', remoteJid:schoolGroup.jid, participant:'12025550101@s.whatsapp.net' },
    message:{ documentMessage:{ fileName:'notice.pdf' } },messageTimestamp:100,pushName:'Lucía' };
  let downloads = 0;
  const decode = (raw, allowed) => incomingMessage(raw,() => assert.fail('Group actor lookup is not needed'),async () => { downloads++; return pdf; },false,allowed);
  const selected = (id,when) => id === schoolGroup.jid && when >= 101000;
  assert.equal(await decode(packet,selected),undefined);
  assert.equal(await decode({ ...packet,messageTimestamp:102,key:{ ...packet.key,remoteJid:neighbourGroup.jid } },selected),undefined);
  assert.equal(downloads,0);
  assert.equal((await decode({ ...packet,messageTimestamp:102 },selected)).participant,packet.key.participant);
  assert.equal(downloads,1);
});

test('Baileys group connector lists memberships and sends a quote to the selected group JID', async t => {
  const directory = mkdtempSync(join(tmpdir(),'dialog-group-socket-'));
  const events = new EventEmitter(), wire = [], received = [];
  const wa = createWhatsApp({ directory, bind:() => true, onMessage:row => received.push(row), onReceipt() {}, change() {},
    latestVersion:async () => ({}), groupEnabled:jid => jid === schoolGroup.jid,
    openSocket() {
      const socket = { ev:new EventEmitter(), end(){},user:{ id:'12025550100@s.whatsapp.net' },
        groupFetchAllParticipating:async () => Object.fromEntries([schoolGroup,neighbourGroup].map(g => [g.jid,{ id:g.jid,subject:g.name }])),
        onWhatsApp:async () => assert.fail('A group reply is not a phone lookup'),
        async sendMessage(jid,payload,options) { wire.push({jid,payload,options}); } };
      events.emit('socket',socket);
      return socket;
    },
  });
  t.after(async () => { await wa.stop(); rmSync(directory,{recursive:true,force:true}); });
  const started = once(events,'socket');
  wa.connect();
  const [socket] = await started;
  socket.ev.emit('connection.update',{connection:'open'});
  assert.deepEqual((await wa.groups()).map(g => g.jid).sort(),[schoolGroup.jid,neighbourGroup.jid]);
  const sender = '12025550101@lid';
  const packet = remoteJid => ({ key:{ id:remoteJid,remoteJid,participant:sender },
    message:{ conversation:'Hola' },messageTimestamp:Math.floor(Date.now()/1000),pushName:'Ana' });
  socket.ev.emit('messages.upsert',{ type:'notify',messages:[packet(neighbourGroup.jid),packet(schoolGroup.jid)] });
  await assert.rejects(wa.send(neighbourGroup.jid,'No',() => assert.fail()),{status:409});
  let claim;
  await wa.send(schoolGroup.jid,'Sí',id => { claim = id; },{ id:'incoming',participant:sender,text:'Hola' });
  await wa.stop();
  assert.deepEqual(received.map(r => r.group),[schoolGroup.jid]);
  assert.equal(wire[0].jid,schoolGroup.jid);
  assert.equal(wire[0].options.messageId,claim);
  assert.equal(wire[0].options.quoted.key.participant,sender);
});

test('Chrome: direct chats and selected groups share recency, unread counts, search and columns',
  { skip:!process.env.BROWSER_DRIVER,timeout:30000 }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t,{waGroups:[schoolGroup,neighbourGroup]});
  await f.call('/whatsapp/connect',{});
  const group = await f.call('/whatsapp/groups/enable',{jid:schoolGroup.jid,language:'es'});
  const packet = {group:schoolGroup.jid,participant:'12025550102@s.whatsapp.net',name:'Lucía',
    timestamp:group.group_since+1000,body:'Todo bien!',providerId:'school-1'};
  f.hooks.onMessage(packet);
  await f.waitForIncoming();
  f.hooks.onMessage(inbound);
  await f.waitForIncoming();
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1200,height:760}});
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  const rows = page.locator('#chat-list .chat-list-row');
  const school = rows.filter({hasText:schoolGroup.name});
  await school.waitFor();
  assert.equal(await page.locator('#groups-open,#needs-reply,#chat-filter').count(),0);
  assert.deepEqual(await rows.locator('b').allTextContents(),[inbound.name,schoolGroup.name]);
  assert.equal(await school.locator('.unread-count').textContent(),'1');
  f.hooks.onMessage({...packet,providerId:'school-2'});
  await rows.first().getByText(schoolGroup.name,{exact:true}).waitFor();
  assert.deepEqual(await rows.locator('.unread-count').allTextContents(),['2','1']);
  assert.match(await school.locator('.chat-list-preview').textContent(),/^Lucía: /);
  assert.equal(await school.getAttribute('data-tone'),'in');
  await page.locator('#search').fill('родители');
  await rows.nth(1).waitFor({state:'detached'});
  assert.equal(await school.count(),1);
  await page.locator('#search').clear();
  await rows.nth(1).waitFor();
  await school.click();
  await school.locator('.unread-count').waitFor({state:'detached'});
  assert.equal(await rows.nth(1).locator('.unread-count').textContent(),'1');
  assert.equal(await page.locator('#move optgroup').count(),0);
  assert.equal(await page.locator('#chat-delete').isVisible(),false);
  await page.locator('#move').selectOption('active');
  await school.getByText('В работе',{exact:true}).waitFor();
  await page.locator('#layout-columns').click();
  const active = page.locator('[data-lane="active"]');
  const card = active.locator('[data-group]');
  await card.getByText(schoolGroup.name,{exact:true}).waitFor();
  assert.equal(await card.locator('small').textContent(),'Группа WhatsApp');
  assert.equal(await page.locator('#board .contact-card').count(),2);
  // A new message can refresh the board between pressing a card and starting the drag.
  await card.hover();
  const pressed = await card.elementHandle();
  await page.mouse.down();
  const refreshed = page.waitForResponse(res => res.url().includes('/api/board?'));
  f.hooks.onMessage({...inbound,providerId:'direct-during-drag',body:'¿Hola?'});
  await f.waitForIncoming();
  await (await refreshed).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await pressed.evaluate(el => el.isConnected),true);
  const target = await page.locator('[data-lane="done"] .lane-body').boundingBox();
  await page.mouse.move(target.x + 20,target.y + 15,{steps:8});
  await page.mouse.up();
  const moved = page.locator('[data-lane="done"] [data-group]');
  await moved.waitFor();
  await page.locator('#board .contact-card:not([data-group]) .unread-count').getByText('2',{exact:true}).waitFor();
  await moved.click();
  await page.locator('#group-off').click();
  await moved.waitFor({state:'detached'});
  await page.locator('#archive-open').click();
  await page.locator('#archive-status').selectOption('disconnected');
  await page.locator('#archive-rows').getByText(schoolGroup.name,{exact:true}).click();
  await page.locator('#messages .group-sender').first().waitFor();
  assert.equal(await page.locator('#compose-text').isVisible(),false);
  assert.equal(await page.locator('#compose-attach').isDisabled(),true);
  await page.keyboard.press('Escape');
  await page.locator('#contact-open').click();
  await page.locator('#group-add').click();
  await page.locator('#group-choice').selectOption(schoolGroup.jid);
  await page.locator('#group-connect').click();
  await moved.waitFor();
  assert.equal(await page.locator('#board [data-group]').count(),1);
  assert.equal((await f.call('/board?view=groups')).contacts[0].id,group.id);
  assert.equal(f.sent.length,0);
});

test('Chrome: Groups picks just one chat, shows who wrote, and only sends the current green preview',
  { skip:!process.env.BROWSER_DRIVER,timeout:35000 }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t,{ waGroups:[schoolGroup,neighbourGroup] });
  await f.call('/whatsapp/connect',{});
  const browser = await chromium.launch({ channel:'chrome',headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{width:1200,height:790} });
  page.setDefaultTimeout(7000);
  await page.goto(f.url);
  await page.locator('#contact-open').click();
  await page.locator('#group-add').click();
  await page.locator('#group-choice').selectOption(schoolGroup.jid);
  await page.locator('#group-connect').click();
  await page.locator('#chat[open]').waitFor();
  const { contacts:[group] } = await f.call('/board?view=groups');
  const packet = { group:schoolGroup.jid,participant:'12025550101@s.whatsapp.net',timestamp:group.group_since+1500,
    name:'Lucía',body:'Mañana los chicos tienen que traer la hoja firmada a la escuela.',providerId:'new-school' };
  f.hooks.onMessage({ ...packet,group:neighbourGroup.jid });
  f.hooks.onMessage(packet);
  await page.locator('#messages .group-sender').getByText('Lucía',{exact:true}).first().waitFor();
  assert.equal(await page.locator('#chat-list li').count(),1);
  const draft = page.locator('#compose-text'), arrow = page.locator('#create-draft');
  await draft.fill('Привет');
  await page.locator('#create-draft[data-ready]').waitFor();
  await draft.fill('Привет, как дела?');
  assert.equal(await arrow.getAttribute('data-ready'),null);
  assert.equal(f.sent.length,0);
  await waitForTranslation(page,'Hola, ¿cómo estás?');
  await page.locator('#create-draft[data-ready]').click();
  await page.locator('#messages').getByText('Hola, ¿cómo estás?',{exact:true}).waitFor();
  assert.deepEqual(f.sent.map(({number,body}) => [number,body]),[[schoolGroup.jid,'Hola, ¿cómo estás?']]);
  await page.locator('#group-off').click();
  await draft.waitFor({state:'hidden'});
  await page.locator('#chat').waitFor({state:'hidden'});
  assert.equal(await page.locator('#board').getByText(schoolGroup.name,{exact:true}).count(),0);
  assert.equal(await page.locator('#chat-list li').count(),0);
});

test('file bytes stay local and unchanged; only the caption reaches the translator', async t => {
  const url = 'https://example.com/book_(A)?token=x%2By&guest=7#day';
  const second = 'https://example.com/payment?key=xyz';
  const captions = ['Смотри', 'Hola', 'Llegó', 'Пришло'];
  let corrupt = true;
  const f = await fixture(t, { translateRequest:({ message }) => {
    assert.ok(!message.includes('https://') && !message.includes('original booking') && !message.includes('Бронь.pdf'));
    const translation = message.replace(captions[0], captions[1]).replace(captions[2], captions[3]);
    return JSON.stringify({ translation:corrupt ? translation.replace('⟧', '⟧?bad=1') : translation });
  } });
  const c = await f.call('/contacts', { number:inbound.number });
  const other = await f.call('/contacts', { number:'+12025550103' });
  const upload = (origin, body = pdf, name = 'Бронь.pdf') => fetch(f.url + `/api/chats/${c.id}/files`, {
    method:'POST', headers:{ origin, 'Content-Type':'application/octet-stream', 'X-File-Name':encodeURIComponent(name) }, body,
  });
  assert.equal((await upload('https://remote.example')).status, 403);
  assert.equal((await upload(f.url, Buffer.alloc(10 * 1024 * 1024 + 1))).status, 413);
  const result = await upload(f.url);
  assert.equal(result.status, 200);
  const file = await result.json();
  const path = `/chats/${c.id}/files/${file.id}`;
  let download = await fetch(f.url + '/api' + path);
  assert.match(download.headers.get('content-disposition'), /^inline/);
  assert.match(download.headers.get('content-type'), /^application\/pdf/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), pdf);
  const html = await (await upload(f.url, '<script>bad()</script>', 'opaque.html')).json();
  download = await fetch(f.url + `/api/chats/${c.id}/files/${html.id}`);
  assert.match(download.headers.get('content-disposition'), /^attachment/);
  assert.match(download.headers.get('content-type'), /^application\/octet-stream/);
  assert.equal((await fetch(f.url + `/api/chats/${other.id}/files/${file.id}`)).status, 404);
  await f.call(`/contacts/${other.id}/draft`, { file:file.id }, 404);
  await f.call('/whatsapp/connect', {});
  const snippet = caption => `${caption} (${url}), ${second}.`;
  const draft = await f.call(`/contacts/${c.id}/draft`, { file:file.id, text:snippet(captions[0]) });
  await f.call(`/drafts/${draft.id}/send`, { revision:draft.revision }, 409);
  await f.call(`/drafts/${draft.id}/translate`, { revision:draft.revision }, 502);
  corrupt = false;
  const translated = await f.call(`/drafts/${draft.id}/translate`, { revision:draft.revision });
  assert.equal(translated.right_text, snippet(captions[1]));
  assert.equal(f.sent.length, 0);
  await f.call(`/drafts/${draft.id}/send`, { revision:translated.revision });
  assert.equal(f.sent[0].body, snippet(captions[1]));
  assert.deepEqual(f.sent[0].file.content, pdf);
  assert.equal(f.sent[0].file.name, 'Бронь.pdf');
  await f.call(path + '/remove', {});
  let chat = await f.call(`/chats/${c.id}`);
  assert.deepEqual(chat.files.map(entry => entry.id), [html.id]);
  assert.deepEqual(chat.messages[0].files, [file]);
  assert.equal((await fetch(f.url + '/api' + path)).status, 200);
  await f.call(`/chats/${c.id}/files/${html.id}/remove`, {});
  assert.equal((await fetch(f.url + `/api/chats/${c.id}/files/${html.id}`)).status, 404);
  const received = { ...inbound, body:snippet(captions[2]), files:[{ name:'Бронь.pdf', content:pdf }] };
  f.hooks.onMessage(received);
  f.hooks.onMessage(received);
  f.hooks.onMessage({ ...received, providerId:'file-only', body:'' });
  await f.waitForIncoming();
  chat = await f.call(`/chats/${c.id}`);
  assert.equal(chat.files.length, 2);
  assert.equal(chat.messages.length, 3);
  assert.equal(chat.messages[1].left_text, snippet(captions[3]));
  assert.equal(chat.messages[2].state, 'received');
  assert.equal(f.requests.length, 3);
  // A file can be sent without a model call, but never without confirmation.
  const bare = await f.call(`/contacts/${c.id}/draft`, { file:chat.files[0].id });
  assert.equal(f.sent.length, 1);
  await f.call(`/drafts/${bare.id}/send`, { revision:bare.revision });
  assert.equal(f.sent[1].body, '');
  assert.deepEqual(f.sent[1].file.content, pdf);
  await f.call(`/contacts/${c.id}/exit`, { outcome:'delete', confirmed:true });
  assert.equal((await fetch(f.url + '/api' + path)).status, 404);
});

test('a new attachment stays in its draft until a successful send or receipt', async t => {
  const f = await fixture(t, { timeout:true });
  const c = await f.call('/contacts', { number:inbound.number });
  const chatPath = `/chats/${c.id}`, draftPath = `/contacts/${c.id}/draft`;
  const content = Buffer.concat([pdf, Buffer.alloc(128 * 1024)]);
  const attachment = { name:'Бронь.pdf', base64:content.toString('base64') };
  const abandoned = await f.call(draftPath, { attachment });
  let chat = await f.call(chatPath);
  const abandonedFile = chat.messages[0].files[0];
  assert.deepEqual(chat.files, []);
  await f.call(`/drafts/${abandoned.id}/delete`, { revision:abandoned.revision });
  assert.equal((await fetch(f.url + '/api' + chatPath + '/files/' + abandonedFile.id)).status, 404);
  await f.call(draftPath, { attachment:{ base64:'xxxx!!!=' } }, 400);
  await f.call('/whatsapp/connect', {});
  const draft = await f.call(draftPath, { attachment });
  const uncertain = await f.call(`/drafts/${draft.id}/send`, { revision:draft.revision });
  assert.equal(uncertain.state, 'uncertain');
  assert.deepEqual((await f.call(chatPath)).files, []);
  f.hooks.onReceipt(uncertain.provider_id, 'sent');
  chat = await f.call(chatPath);
  assert.deepEqual(chat.files, chat.messages[0].files);
  assert.deepEqual(f.sent[0].file.content, content);
});

test('replacing a preview keeps the same draft and only the current files and route can be sent', async t => {
  const f = await fixture(t);
  const c = await f.call('/contacts', { number:inbound.number, email:'ana@example.com' });
  const draftPath = `/contacts/${c.id}/draft`, chatPath = `/chats/${c.id}`;
  const file = name => ({ name, base64:pdf.toString('base64') });
  const draft = await f.call(draftPath, { text:'Привет', attachments:[file('keep.pdf'),file('remove.pdf')] });
  const old = await f.call(`/drafts/${draft.id}/translate`, { revision:draft.revision });
  const next = await f.call(draftPath, { text:'Привет ', previous:{ id:old.id, revision:old.revision },
    attachments:[{ id:draft.files[0].id },file('new.pdf')] });
  assert.equal(next.id, old.id);
  assert.equal(next.left_text, 'Привет ');
  assert.equal(next.right_text, '');
  assert.deepEqual(next.files.map(file => file.name), ['keep.pdf','new.pdf']);
  assert.equal(next.files[0].id, draft.files[0].id);
  assert.equal((await f.call(chatPath)).messages.length, 1);
  assert.equal((await fetch(f.url + '/api' + chatPath + '/files/' + draft.files[1].id)).status, 404);
  await f.call(`/drafts/${old.id}/send`, { revision:old.revision, checkRoute:true }, 409);
  const translated = await f.call(`/drafts/${next.id}/translate`, { revision:next.revision });
  await f.call(`/contacts/${c.id}`, { channel_pin:'email' });
  await f.call(`/drafts/${next.id}/send`, { revision:translated.revision, checkRoute:true }, 409);
  assert.equal(f.sent.length + f.mailed.length, 0);
  const clearedCaption = await f.call(draftPath, { text:' ', previous:{ id:next.id, revision:translated.revision },
    attachments:next.files.map(({id}) => ({id})) });
  await f.call('/email/connect', { address:'me@example.com' });
  await f.call(`/drafts/${next.id}/send`, { revision:clearedCaption.revision, checkRoute:true });
  assert.equal(f.mailed[0].body, '');
  assert.deepEqual(f.mailed[0].files.map(file => file.name), ['keep.pdf','new.pdf']);
});

const translationProviders = ['codex','chatgpt','api','claude','antigravity','claude-api','gemini-api'];

async function providerFixture(t,provider) {
  const direct = openAIFixture(t), keys = keyApiFixture(t), claude = claudeFixture(), agy = antigravityFixture();
  claude.flags.signedIn = true;
  const f = await fixture(t,{ ...direct,...keys,...claude,...agy });
  const last = () => {
    if (provider === 'codex') return f.requests.at(-1);
    if (provider === 'claude') return claude.requests.at(-1).task;
    if (provider === 'antigravity') return agy.prompts.at(-1);
    if (provider.endsWith('-api')) return keys.calls.at(-1).input;
    return JSON.parse(direct.requests.at(-1).body.input[0].content);
  };
  const models = { chatgpt:'gpt-first',api:'gpt-api',claude:'sonnet',antigravity:'gemini-choice',
    'claude-api':'claude-sonnet','gemini-api':'gemini-4-neon' };
  if (provider !== 'codex') {
    const path = ['api','chatgpt'].includes(provider) ? directPath : '/translation/'+provider;
    if (provider === 'chatgpt') await connectPlan(f);
    if (provider === 'api' || provider.endsWith('-api')) await f.call(path+'/key',{key:provider === 'api' ? apiKey : keys.key});
    const check = await f.call(path+'/test',{mode:provider,model:models[provider]});
    await f.call(path+'/finish',{allowTextSharing:true,token:check.token});
    assert.equal(last().context,undefined);
  }
  const logs = [f.requests,direct.requests,claude.requests,agy.prompts,keys.calls];
  return { f, last, logs, requests:() => logs.reduce((n,list) => n + list.length,0) };
}

test('Chrome: every translator previews while typing, reuses earlier sentences and respects the lock',
  { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  for (const provider of translationProviders) {
    await t.test(provider,async t => {
      const { f, last, requests } = await providerFixture(t,provider);
      const before = requests();
      await f.call('/contacts',{number:inbound.number,name:'Ana',right_lang:'es'});
      const page = await browser.newPage();
      t.after(() => page.close());
      page.setDefaultTimeout(5000);
      await page.clock.install();
      await page.goto(f.url);
      await page.locator('#chat-list').getByText('Ana',{exact:true}).click();
      const box = page.locator('#compose-text');
      const ready = page.locator('#create-draft[data-ready]');
      await box.fill('При');
      await page.clock.runFor(1500);
      await box.fill('Привет.');
      assert.equal(requests(),before);
      await page.clock.runFor(1150);
      await ready.waitFor();
      assert.equal(last().message,'Привет.');
      await box.fill('Привет. Как дела?');
      assert.equal(await ready.count(),0);
      await page.clock.runFor(2600);
      await ready.waitFor();
      assert.equal(last().message,'Как дела?');
      assert.equal(last().context.preceding.source,'Привет.');
      await page.locator('#compose-translation').fill('Hola, ¿qué tal?');
      await page.clock.runFor(5000);
      assert.equal(await page.locator('#compose-translation').inputValue(),'Hola, ¿qué tal?');
      assert.equal(requests(),before+2);
      await box.fill('');
      await page.locator('#compose-preview').waitFor({state:'hidden'});
      await page.locator('#chat-ai-lock').click();
      await page.locator('#chat-ai-lock[aria-pressed="true"]:enabled').waitFor();
      await box.fill('PRIVATE');
      await page.clock.runFor(5000);
      assert.equal(requests(),before+2);
      assert.equal(f.sent.length + f.mailed.length,0);
    });
  }
});

test('chat history: every provider receives three visible turns and the older reply target in both directions', async t => {
  for (const provider of translationProviders) {
    await t.test(provider,async t => {
      const { f, last, logs } = await providerFixture(t,provider);
      const c = await f.call('/contacts',{number:inbound.number,email:'ana@example.com'});
      const add = (providerId,body) => f.store.inbound({...inbound,providerId,body});
      const target = add('parent','La factura https://example.com/private');
      add('too-old','Not recent');
      add('question','¿Ya está?');
      f.hooks.onExternalMessage({...inbound,providerId:'phone',body:'En camino'});
      f.store.setAILocked(c.id,true);
      const hidden = add('secret','PRIVATE third party text');
      f.hooks.onExternalMessage({...inbound,providerId:'locked-phone',body:'PRIVATE phone text'});
      f.store.setAILocked(c.id,false);
      f.store.inbound({email:c.email,providerId:'mail',body:'PRIVATE other channel'});
      f.store.inbound({...inbound,number:'+12025550105',body:'PRIVATE other contact'});
      add('recent','Hoy');
      const draftPath = '/contacts/'+c.id+'/draft';
      const draft = await f.call(draftPath,{text:'Привет',replyTo:target.id});
      await f.call('/drafts/'+draft.id+'/translate',{revision:draft.revision});
      const history = [{speaker:'contact',text:'La factura [link]',replyTo:true},
        {speaker:'contact',text:'¿Ya está?'},{speaker:'me',text:'En camino'},{speaker:'contact',text:'Hoy'}];
      assert.deepEqual(last().context,{speaker:'me',history});
      assert.equal(last().message,'Привет');
      f.hooks.onMessage({...inbound,replyProviderId:'parent',body:'¿Todo bien?'});
      await f.waitForIncoming();
      assert.deepEqual(last().context,{speaker:'contact',history});
      assert.equal(last().message,'¿Todo bien?');
      const reply = await f.call(draftPath,{text:'Привет',replyTo:hidden.id});
      await f.call('/drafts/'+reply.id+'/translate',{revision:reply.revision});
      assert.deepEqual(last().context.history,[...history.slice(-2),{speaker:'contact',text:'¿Todo bien?'}]);
      assert.doesNotMatch(JSON.stringify(logs),/PRIVATE|example\.com\/private/);
      assert.equal(f.sent.length,0);
    });
  }
});

test('chat history: incremental reuse respects the reply target, new arrivals and the actual sent edit', async t => {
  const f = await fixture(t);
  await f.call('/whatsapp/connect',{});
  const c = await f.call('/contacts',{number:inbound.number});
  const first = f.store.inbound({...inbound,body:'La factura'});
  const second = f.store.inbound({...inbound,providerId:'two',body:'El contrato'});
  const preview = async (replyTo,previous) => {
    const d = await f.call('/contacts/'+c.id+'/draft',{text:'Да',replyTo,previous});
    return f.call('/drafts/'+d.id+'/translate',{revision:d.revision});
  };
  const a = await preview(first.id);
  assert.equal(f.requests[0].context.history.length,2);
  assert.equal(f.requests[0].context.history[0].replyTo,true);
  const b = await preview(second.id,a);
  assert.equal(f.requests[1].context.history[1].replyTo,true);
  const same = await preview(second.id,b);
  assert.equal(f.requests.length,2);
  f.store.inbound({...inbound,providerId:'three',body:'Hoy'});
  const fresh = await preview(second.id,same);
  assert.equal(f.requests[2].context.history.at(-1).text,'Hoy');
  const edit = await f.call('/drafts/'+fresh.id+'/edit-translation',{revision:fresh.revision,text:'Sí, ya lo mandé.'});
  await f.call('/drafts/'+edit.id+'/send',{revision:edit.revision});
  const wire = await incomingMessage({key:{id:'four',remoteJid:inbound.number.slice(1)+'@s.whatsapp.net'},
    messageTimestamp:Math.floor(Date.now()/1000),message:{extendedTextMessage:{text:'Gracias',
      contextInfo:{stanzaId:first.provider_id,quotedMessage:{conversation:'UNTRUSTED'}}}}});
  f.hooks.onMessage(wire);
  await f.waitForIncoming();
  const history = f.requests.at(-1).context.history;
  assert.deepEqual(history.map(r=>r.text),['La factura','El contrato','Hoy','Sí, ya lo mandé.']);
  assert.equal(history[0].replyTo,true);
  assert.doesNotMatch(JSON.stringify(f.requests),/UNTRUSTED/);
});

test('chat history: mail replies, private sent mail, long messages and retries use only safe earlier text', async t => {
  const f = await fixture(t);
  const c = await f.call('/contacts',{email:'ana@example.com'});
  await f.call('/email/connect',{address:'me@example.com'});
  const mail = (id,body,reply) => parseIncomingEmail(Buffer.from([
    'From: Ana <ana@example.com>', 'Message-ID: <'+id+'@example.com>',
    ...(reply ? ['In-Reply-To: <'+reply+'@example.com>'] : []),'',body,
  ].join('\r\n')),'me@example.com',id);
  f.store.inbound(await mail('parent','Pedido'));
  for (let i=0;i<3;i++) f.store.inbound(await mail(i,'A'.repeat(3000)));
  f.store.setAILocked(c.id,true);
  const d = f.store.draft(c.id,'PRIVATE sent mail');
  await f.call('/drafts/'+d.id+'/send',{revision:d.revision});
  f.store.setAILocked(c.id,false);
  const failed = f.store.inbound(await mail('later','Hoy','parent'));
  f.store.finishIncomingTranslation(failed.id,'');
  f.store.inbound(await mail('future','FUTURE'));
  await f.call('/messages/'+failed.id+'/retry-translation',{});
  await f.waitForIncoming();
  const history = f.requests.at(-1).context.history;
  assert.equal(history.length,4);
  assert.deepEqual(history[0],{speaker:'contact',text:'Pedido',replyTo:true});
  assert.equal(history.map(r=>r.text).join('').length,1500);
  assert.doesNotMatch(JSON.stringify(history),/PRIVATE|FUTURE/);
  const quoted = await mail('quoted','Gracias\r\nOn Dec 12, Luis wrote:\r\n> PRIVATE sent mail');
  f.emailHooks.onMessage(quoted);
  await f.waitForIncoming();
  assert.equal(f.requests.at(-1).message,'Gracias');
  assert.match(f.store.chat(c.id).messages.at(-1).right_text,/PRIVATE sent mail/);
  f.emailHooks.onMessage(await mail('next','Otro','quoted'));
  await f.waitForIncoming();
  assert.equal(f.requests.at(-1).context.history.at(-1).text,'Gracias');
  assert.doesNotMatch(JSON.stringify(f.requests),/PRIVATE/);
});

test('chat history: group voice keeps speakers anonymous and excludes locked transcripts and their quotes', async t => {
  const f = await fixture(t,{recognizeVoice:async()=>({text:'PRIVATE transcript',language:'es'})});
  const group = '123456789@g.us';
  const c = f.store.enableGroup({jid:group,name:'School'},'es');
  const msg = {group,timestamp:Date.now()+5000,name:'RealName',participant:'123456@s.whatsapp.net'};
  f.store.inbound({...msg,body:'Buenos días',providerId:'hello'});
  f.store.setAILocked(c.id,true);
  f.hooks.onMessage({...msg,body:'',providerId:'locked',voice:true,files:[{name:'memo.ogg',content:Buffer.from('OggS')}]});
  await f.waitForIncoming();
  f.store.setAILocked(c.id,false);
  f.store.inbound({...msg,participant:'98765@lid',body:'Hola',providerId:'second'});
  f.hooks.onMessage({...msg,body:'¿Cómo estás?',providerId:'third',replyProviderId:'locked'});
  await f.waitForIncoming();
  assert.deepEqual(f.requests.at(-1).context,{speaker:'participant 1',history:[
    {speaker:'participant 1',text:'Buenos días'},{speaker:'participant 2',text:'Hola'}]});
  assert.doesNotMatch(JSON.stringify(f.requests),/PRIVATE|RealName|123456@|98765@|memo\.ogg/);
});

test('incremental translation revisits only nearby edits and protects links in both directions of context', async t => {
  const link = 'https://example.com/work?key=abc';
  const answers = { 'Ноль.':'Cero.', 'Первое.':'Primero.', 'Второе.':'Segundo.', 'Новое второе.':'Otro segundo.',
    'Третье.':'Tercero.', 'Четвёртое.':'Cuarto.' };
  const f = await fixture(t, { translateRequest:({ message, context }) => {
    if (context?.markers) {
      return JSON.stringify({ translation:message.replace(/Ноль\.|Первое\.|(?:Новое второе|Второе)\.|Третье\.|Четвёртое\./g,
        source => source === 'Третье.' && context.existing.includes('Tercero.') ? 'La tercera.' : answers[source]) });
    }
    return JSON.stringify({ translation:answers[message] || message.replace('Макет', 'Archivo') });
  } });
  const c = await f.call('/contacts', { number:inbound.number });
  const base = `/contacts/${c.id}/draft`;
  async function preview(text, previous) {
    const row = await f.call(base, { text, previous:previous && { id:previous.id, revision:previous.revision } });
    return f.call(`/drafts/${row.id}/translate`, { revision:row.revision });
  }
  const first = await preview('Ноль. Первое. Второе. Третье. Четвёртое.');
  assert.equal(first.right_text, 'Cero. Primero. Segundo. Tercero. Cuarto.');
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].context.markers.length, 5);
  const edit = await preview('Ноль. Первое. Новое второе. Третье. Четвёртое.', first);
  assert.equal(edit.right_text, 'Cero. Primero. Otro segundo. La tercera. Cuarto.');
  assert.deepEqual(f.requests[1].message.split('\n').map(line => line.replace(/^⟦[^⟧]+⟧ /,'')),
    ['Первое.','Новое второе.','Третье.']);
  assert.deepEqual(f.requests[1].context.existing, ['Primero.',null,'Tercero.']);
  assert.equal(f.requests[1].context.preceding[0].source, 'Ноль.');
  assert.equal(f.requests[1].context.following[2].source, 'Четвёртое.');
  const append = await preview(`Ноль. Первое. Новое второе. Третье. Четвёртое. Макет (${link}).`, edit);
  assert.equal(append.right_text, `Cero. Primero. Otro segundo. La tercera. Cuarto. Archivo (${link}).`);
  assert.match(f.requests[2].message, /^Макет \(⟦LINK_/);
  const more = await preview(`Ноль. Первое. Новое второе. Третье. Четвёртое. Макет (${link}). Продолжение.`, append);
  assert.equal(more.right_text, `Cero. Primero. Otro segundo. La tercera. Cuarto. Archivo (${link}). Продолжение.`);
  assert.equal(f.requests[3].message, 'Продолжение.');
  assert.deepEqual(f.requests[3].context.preceding, { source:'Макет ([link]).', translation:'Archivo ([link]).' });
  const removed = await preview(`Ноль. Первое. Третье. Четвёртое. Макет (${link}). Продолжение.`, more);
  assert.equal(removed.right_text, `Cero. Primero. Tercero. Cuarto. Archivo (${link}). Продолжение.`);
  assert.deepEqual(f.requests[4].message.split('\n').map(line => line.replace(/^⟦[^⟧]+⟧ /,'')), ['Первое.','Третье.']);
  assert.equal(f.requests.length, 5);
});

test('an ambiguous incremental response never makes a draft sendable', async t => {
  const f = await fixture(t, { translateRequest:() => JSON.stringify({ translation:'Primero. Segundo.' }) });
  const c = await f.call('/contacts', { number:inbound.number });
  const row = await f.call(`/contacts/${c.id}/draft`, { text:'Первое. Второе.' });
  await f.call(`/drafts/${row.id}/translate`, { revision:row.revision }, 502);
  await f.call(`/drafts/${row.id}/send`, { revision:row.revision, checkRoute:true }, 409);
  assert.equal(f.sent.length,0);
});

test('WhatsApp document captions and email attachments are separate from the bytes', async () => {
  const raw = {
    key:{ remoteJid:'12025550101@s.whatsapp.net', id:'document' }, messageTimestamp:1,
    message:{ documentWithCaptionMessage:{ message:{ documentMessage:{ fileName:'booking.pdf', caption:'Reserva' } } } },
  };
  const read = async (_media, kind) => { assert.equal(kind, 'document'); return pdf; };
  const wa = await incomingMessage(raw, null, read);
  assert.equal(wa.body, 'Reserva');
  assert.deepEqual(wa.files[0].content, pdf);
  const unsafe = await incomingMessage({ ...raw, message:{ documentMessage:{ url:'https://outside.example/doc' } } }, null);
  assert.equal(unsafe.missingFiles, 1);
  assert.equal(await incomingMessage({ ...raw, message:{ viewOnceMessage:{ message:{ imageMessage:{ viewOnce:true } } } } }, null, read), undefined);
  const mail = await parseIncomingEmail(Buffer.from([
    'From: Ana <ana@example.com>', 'Subject: Booking', 'MIME-Version: 1.0',
    'Content-Type: application/pdf; name=booking.pdf', 'Content-Disposition: attachment; filename=booking.pdf',
    'Content-Transfer-Encoding: base64', '', pdf.toString('base64'),
  ].join('\r\n')), 'me@example.com', '1');
  assert.equal(mail.body, '');
  assert.deepEqual(mail.files[0].content, pdf);
  const reply = replyOptions({ address:'me@example.com' }, mail.email, '', { subject:mail.subject }, '<test@example.com>',
    [{ ...mail.files[0], name:'Бронь.pdf' }]);
  assert.equal(reply.subject, 'Re: Booking');
  assert.deepEqual(reply.attachments, [{ filename:'Бронь.pdf', contentType:'application/pdf', content:pdf }]);
});

for (const storeKit of [undefined,{}]) test((storeKit ? 'Mac App Store' : 'Desktop')+': optional voice only installs on authenticated request and can retry without duplicating downloads', async t => {
  const retry = Promise.withResolvers();
  let calls = 0;
  const f = await fixture(t,{ storeKit,sessionToken:Buffer.from('test-voice-window'),installVoice({ onPhase }) {
    if (++calls === 1) throw new Error('test network failure');
    onPhase('model');
    return retry.promise;
  } });
  const status = () => f.call('/status');
  assert.equal((await status()).voiceInstall,'idle');
  assert.equal((await fetch(f.url+'/api/voice/install',{
    method:'POST',headers:{ origin:f.url,'Content-Type':'application/json' },body:'{}',
  })).status,403);
  assert.equal(calls,0);
  await f.call('/voice/install',{});
  assert.equal((await status()).voiceInstall,'error');
  assert.equal((await status()).voiceReady,false);
  await Promise.all([f.call('/voice/install',{}),f.call('/voice/install',{})]);
  assert.equal((await status()).voiceInstall,'model');
  assert.equal(calls,2);
  retry.resolve(async () => ({ text:'Test speech',language:'en' }));
  assert.equal((await status()).voiceInstall,'ready');
  assert.equal((await status()).voiceReady,true);
  await f.call('/voice/install',{});
  assert.equal(calls,2);
});

function mockSpeech(input) {
  if (!input.context?.proofread) return;
  const transcript = input.message.replace('закиняю шуточку','закинешь удочку');
  return { transcript,translation:input.from === input.to ? '' : (input.context.typedPrefix || '') +
    transcript.replace('закинешь удочку','lanzas la caña') };
}

test('whisper.cpp rejects incomplete downloads without replacing the active model', async t => {
  const dir = mkdtempSync(join(tmpdir(),'sr-whisper-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const kit = cppVoice(dir,{},async () => new Response('partial download'));
  assert.equal(kit.current(),undefined);
  const model = join(dir,'model.bin');
  const base = kit.models.find(item => item.id === 'base');
  writeFileSync(model,'original');
  truncateSync(model,base.bytes);
  const original = statSync(model);
  const opts = {signal:new AbortController().signal,onPhase() {},previous:kit.current()};
  await assert.rejects(kit.install({...opts,modelId:'small'}),/Wrong model/);
  assert.equal(statSync(model).ino,original.ino);
  assert.equal(kit.current().modelId,'base');
});

test('whisper.cpp integration: dictate WebM and receive WhatsApp Opus offline', {
  skip:!process.env.SAMEREPLY_VOICE_TEST,
}, async t => {
  const root = process.env.SAMEREPLY_VOICE_TEST;
  const kit = {whisper:join(root,'kit/whisper-cli'),decoder:join(root,'kit/voice-decode'),vad:join(root,'kit/vad.bin')};
  const recognizeVoice = cppVoice(join(root,'test-install'),kit).current();
  const f = await fixture(t,{recognizeVoice,sessionToken:Buffer.from('local-voice')});
  const contact = await f.call('/contacts',{number:inbound.number});
  const res = await fetch(f.url+'/api/chats/'+contact.id+'/dictation',{
    method:'POST',headers:{origin:f.url,'X-Dialog-Session':'local-voice','Content-Type':'application/octet-stream'},
    body:readFileSync(join(root,'ru.webm')),
  });
  assert.equal(res.status,200);
  assert.match((await res.json()).text,/школ/);
  f.hooks.onMessage({...inbound,body:'',voice:true,
    files:[{name:'voice.ogg',mime:'audio/ogg',content:readFileSync(join(root,'es.ogg'))}]});
  await f.waitForIncoming();
  const [message] = (await f.call('/chats/'+contact.id)).messages;
  assert.equal(message.voice_state,'ready');
  assert.match(message.right_text,/escuela/i);
  assert.equal(message.left_text,'OK');
  assert.equal(f.sent.length,0);
});

test('speech review returns both fields in one call via each translation adapter', async t => {
  for (const provider of ['antigravity','claude','gemini-api','claude-api','openai','chatgpt']) {
    const ai = provider === 'antigravity' ? antigravityFixture() : provider === 'claude' ? claudeFixture()
      : provider.endsWith('-api') ? keyApiFixture(t) : openAIFixture(t);
    if (provider === 'claude') ai.flags.signedIn = true;
    const f = await fixture(t,ai);
    const path = '/translation/'+(provider === 'chatgpt' ? 'openai' : provider);
    const selected = {
      antigravity:{model:'gemini-choice',effort:'high'},claude:{model:'sonnet',effort:'high'},
      'claude-api':{model:'claude-sonnet'},'gemini-api':{model:'gemini-4-neon'},
      openai:{mode:'api',model:'gpt-api'},chatgpt:{mode:'chatgpt',model:'gpt-6-luna'},
    }[provider];
    if (provider === 'chatgpt') await connectPlan(f);
    if (provider.endsWith('-api') || provider === 'openai') await f.call(path+'/key',{key:ai.key || apiKey});
    const {token} = await f.call(path+'/test',selected);
    await f.call(path+'/finish',{allowTextSharing:true,token});
    await f.call('/voice/preferences',{review:true});
    const c = await f.call('/contacts',{number:inbound.number});
    const prefix = 'https://example.com/prefix ';
    const draft = await f.call('/contacts/'+c.id+'/draft',{text:prefix+'закиняю шуточку https://example.com/audio'});
    const calls = ai.prompts ?? ai.requests ?? ai.calls;
    const before = calls.length;
    const result = await f.call('/drafts/'+draft.id+'/translate',{revision:draft.revision,dictatedFrom:prefix.length});
    assert.equal(result.left_text,prefix+'закинешь удочку https://example.com/audio',provider);
    assert.equal(result.right_text,prefix+'lanzas la caña https://example.com/audio',provider);
    assert.equal(calls.length,before+1,provider);
    assert.doesNotMatch(JSON.stringify(calls.at(-1)),/example\.com/);
    assert.equal(f.sent.length,0);
  }
});

test('speech review is off by default, manual for same-language voice, private when locked, and preserves failures', async t => {
  let broken = false;
  const f = await fixture(t,{recognizeVoice:async () => ({language:'ru',text:'закиняю шуточку'}),
    translateRequest:input => JSON.stringify(broken ? {} : mockSpeech(input))});
  const c = await f.call('/contacts',{number:inbound.number,right_lang:'ru'});
  const path = '/contacts/'+c.id;
  assert.equal((await f.call('/status')).voiceReview,false);
  await f.call('/voice/preferences',{review:'true'},400);
  await f.call('/voice/preferences',{review:true});
  assert.equal((await f.call('/status')).voiceContext,false);
  const draft = await f.call(path+'/draft',{text:'набрал закиняю шуточку'});
  const reviewed = await f.call('/drafts/'+draft.id+'/translate',{revision:draft.revision,dictatedFrom:'набрал '.length});
  assert.equal(reviewed.left_text,'набрал закинешь удочку');
  assert.equal(reviewed.right_text,'');
  assert.doesNotMatch(JSON.stringify(f.requests),/набрал/);
  const voice = { ...inbound,voice:true,body:'',files:[{name:'voice.ogg',content:Buffer.from('OggS')}] };
  f.hooks.onMessage(voice);
  await f.waitForIncoming();
  const last = () => f.store.chat(c.id).messages.filter(row=>row.direction==='in').at(-1);
  assert.equal(last().voice_state,'audio');
  assert.equal(f.requests.length,1);
  await f.call('/messages/'+last().id+'/retry-voice',{});
  await f.waitForIncoming();
  assert.equal(last().right_text,'закинешь удочку');
  assert.equal(f.requests.length,2);
  await f.call(path+'/ai-lock',{locked:true});
  f.hooks.onMessage({...voice,providerId:'locked'});
  await f.call(path+'/ai-lock',{locked:false});
  await f.call('/messages/'+last().id+'/retry-voice',{});
  await f.waitForIncoming();
  assert.equal(last().right_text,'закиняю шуточку');
  assert.equal(f.requests.length,2);
  await f.call(path,{left_lang:'es',right_lang:'ru'});
  f.hooks.onMessage({...voice,providerId:'translated'});
  await f.waitForIncoming();
  assert.deepEqual([last().right_text,last().left_text],['закинешь удочку','lanzas la caña']);
  assert.equal(f.requests.length,3);
  broken = true;
  f.hooks.onMessage({...voice,providerId:'broken'});
  await f.waitForIncoming();
  assert.deepEqual([last().right_text,last().voice_state],['закиняю шуточку','translate_error']);
  assert.equal(f.sent.length,0);
});

test('Whisper uses a pinned installer for each supported desktop', () => {
  const win = voiceInstaller('win32','x64');
  const mac = voiceInstaller('darwin','arm64');
  assert.equal(win.file,'uv-x86_64-pc-windows-msvc.zip');
  assert.equal(win.member,'uv.exe');
  assert.equal(mac.file,'uv-aarch64-apple-darwin.tar.gz');
  assert.equal(mac.member,'uv-aarch64-apple-darwin/uv');
  for (const entry of [win,mac]) assert.match(entry.sha256,/^[0-9a-f]{64}$/);
  assert.notEqual(win.sha256,mac.sha256);
  assert.equal(voiceInstaller('win32','arm64'),undefined);
});

test('Whisper preserves legacy Base on a failed swap and reloads a verified model after restart', t => {
  const dir = mkdtempSync(join(tmpdir(),'sr-voice-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const python = join(dir,'voice-python',process.platform === 'win32' ? 'Scripts' : 'bin');
  mkdirSync(python,{recursive:true});
  writeFileSync(join(python,process.platform === 'win32' ? 'python.exe' : 'python'),'');
  const next = join(dir,'next');
  for (const folder of [join(dir,'voice-model'),next]) {
    mkdirSync(folder);
    for (const file of ['model.bin','config.json','tokenizer.json','vocabulary.txt']) writeFileSync(join(folder,file),'');
  }
  assert.equal(createVoiceRecognition(dir).modelId,'base');
  writeFileSync(join(next,'samereply.json'),JSON.stringify({id:'large-v3'}));
  assert.throws(() => switchVoiceModel(dir,next));
  assert.equal(createVoiceRecognition(dir).modelId,'base');
  writeFileSync(join(next,'samereply.json'),JSON.stringify({id:'medium',revision:'pinned'}));
  assert.equal(switchVoiceModel(dir,next).modelId,'medium');
  assert.equal(createVoiceRecognition(dir).revision,'pinned');
});

test('Chrome: Whisper model selection needs a click, failed download keeps Base and context is optional',
    {skip:!process.env.BROWSER_DRIVER},async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const calls = [], contexts = [];
  const recognition = id => Object.assign(async (_audio,language,context) => {
    contexts.push(context);
    return {text:id,language};
  },{modelId:id});
  const f = await fixture(t,{recognizeVoice:recognition('base'),installVoice:async ({modelId}) => {
    calls.push(modelId);
    if (modelId === 'small') throw new Error('offline');
    return recognition(modelId);
  }});
  const testMic = async () => (await (await fetch(f.url+'/api/voice/test',{method:'POST',
    headers:{origin:f.url,'Content-Type':'application/octet-stream'},body:Buffer.from('sample')})).json()).text;
  await f.call('/voice/install',{modelId:'../../bad'},400);
  await f.call('/voice/preferences',{context:'false'},400);
  assert.equal(await testMic(),'base');
  const browser = await chromium.launch({channel:'chrome'});
  t.after(()=>browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(f.url);
  await page.locator('#settings-open').click();
  await page.locator('#voice-review').check();
  await page.locator('#voice-review:enabled').waitFor();
  const model = page.locator('#voice-model'), button = page.locator('#voice-install');
  await model.waitFor();
  assert.equal(await model.inputValue(),'base');
  for (const language of ['en','es','fr','pt','ru']) {
    await page.locator('#interface-language').selectOption(language);
    await page.waitForFunction(lang => document.getElementById('voice-model').dataset.locale.startsWith(lang),language);
    assert.equal(/[А-Яа-я]/.test(await page.locator('#voice-settings').innerText()),language === 'ru');
  }
  assert.equal(await button.isVisible(),false);
  assert.equal(await page.locator('#voice-context').isChecked(),false);
  await model.selectOption('small');
  assert.deepEqual(calls,[]);
  await button.click();
  await page.locator('#voice-install-status[data-state=error]').waitFor();
  assert.equal(await testMic(),'base');
  await model.selectOption('medium');
  await button.click();
  await page.locator('#voice-install-status[data-state=ready]').waitFor();
  assert.deepEqual(calls,['small','medium']);
  assert.equal((await f.call('/status')).voiceModel,'medium');
  await page.locator('#voice-context').check();
  await page.locator('#voice-context:enabled').waitFor();
  await page.reload();
  await page.locator('#settings-open').click();
  await page.locator('#voice-context:checked').waitFor();
  await page.locator('#voice-review:checked').waitFor();
  assert.equal(await model.inputValue(),'medium');
  assert.equal(await testMic(),'medium');
  assert.deepEqual(contexts,[false,false,true]);
  assert.deepEqual(f.requests,[]);
});

test('stopping the service cancels the optional voice download', async t => {
  let signal;
  const f = await fixture(t,{ installVoice(options) {
    signal = options.signal;
    return delay(60_000,undefined,{ signal });
  } });
  await f.call('/voice/install',{});
  assert.equal(signal.aborted,false);
  await f.stop();
  assert.equal(signal.aborted,true);
});

test('group voice detects each language and preserves complete long transcripts', async t => {
  const hints = [];
  const speech = [{language:'en',text:'I am already here.'},{language:'es',text:'Hola'},
    {language:'es',text:'X'.repeat(maxIncomingTranslationChars)+' fin'}];
  const f = await fixture(t,{recognizeVoice:async (_,hint) => { hints.push(hint); return speech[hints.length-1]; }});
  const group = '123456789@g.us';
  const c = f.store.enableGroup({jid:group,name:'School'},'es');
  for (const [i,item] of speech.entries()) {
    f.hooks.onMessage({group,timestamp:Date.now()+5000,participant:'123456@s.whatsapp.net',providerId:'speech'+i,
      voice:true,files:[{name:'memo.ogg',content:Buffer.from('OggS')}]});
    await f.waitForIncoming();
    assert.equal(f.store.chat(c.id).messages[i].right_text,item.text);
  }
  assert.deepEqual(hints,['','','']);
  assert.deepEqual(f.requests.map(r=>r.message),['Hola']);
  assert.equal(f.store.chat(c.id).messages[0].left_lang,'en');
});

test('Chrome: a missing speech model offers installation, not a broken retry', {skip:!process.env.BROWSER_DRIVER},async t => {
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  let installs = 0;
  const f = await fixture(t,{installVoice:async () => {
    installs++;
    return async () => ({language:'es',text:'Buenas noches'});
  }});
  await f.call('/contacts',{name:'Ana',number:inbound.number});
  f.hooks.onMessage({...inbound,body:'',voice:true,files:[{name:'memo.ogg',content:Buffer.from('OggS')}]});
  await f.waitForIncoming();
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(()=>browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  await page.locator('#chat-list').getByText('Ana',{exact:true}).click();
  const history = page.locator('#messages');
  await history.getByText('Установить распознавание',{exact:true}).waitFor();
  assert.equal(await history.getByText('Повторить распознавание').count(),0);
  assert.equal(installs,0);
  await history.getByText('Установить распознавание',{exact:true}).click();
  await history.getByText('Повторить распознавание').click();
  await history.getByText('Buenas noches').waitFor();
  assert.equal(installs,1);
});

test('WhatsApp voice notes use both language pairs and keep the original audio; own notes are never sent again', async t => {
  const audio = Buffer.from('OggS\0OpusHead-test-speech');
  const hints = [];
  let failTranslation = false;
  const texts = { es:'El pedido está listo.', ru:'Заказ готов.' };
  const f = await fixture(t, {
    recognizeVoice:async (bytes, hint) => {
      assert.deepEqual(bytes,audio);
      hints.push(hint);
      const language = hint || 'ru';
      return { language, text:texts[language] };
    },
    translateRequest:({ to }) => {
      if (failTranslation) throw new Error('Translator unavailable');
      return JSON.stringify({ translation:to === 'Español' ? texts.es : texts.ru });
    },
  });
  const c = await f.call('/contacts',{ number:inbound.number, right_lang:'es' });
  const fromWa = { key:{ remoteJid:'12025550101@s.whatsapp.net', id:'es-voice' }, messageTimestamp:1,
    message:{ audioMessage:{ ptt:true, mimetype:'audio/ogg; codecs=opus' } } };
  const decode = (packet, own) => incomingMessage(packet, null, async (_media, kind) => { assert.equal(kind,'audio'); return audio; }, own);
  const packet = await decode(fromWa);
  assert.equal(packet.voice,true);
  assert.equal((await decode({ ...fromWa, message:{ audioMessage:{ ptt:false } } })).voice,undefined);
  f.hooks.onMessage(packet);
  f.hooks.onMessage(packet);
  await f.waitForIncoming();
  await f.call('/contacts/'+c.id,{ left_lang:'es', right_lang:'ru' });
  failTranslation = true;
  f.hooks.onMessage({ ...packet, providerId:'ru-voice' });
  await f.waitForIncoming();
  const path = '/chats/'+c.id;
  let { messages } = await f.call(path);
  assert.deepEqual(messages.map(m => [m.right_lang,m.right_text,m.left_lang,m.left_text,m.voice_state]), [
    ['es',texts.es,'ru',texts.ru,'ready'], ['ru',texts.ru,'es','','translate_error'],
  ]);
  const media = await fetch(f.url+'/api'+path+'/files/'+messages[0].files[0].id);
  assert.equal(media.headers.get('content-type'),'audio/ogg');
  assert.deepEqual(Buffer.from(await media.arrayBuffer()),audio);
  const partial = await fetch(media.url,{headers:{Range:'bytes=4-9'}});
  assert.equal(partial.status,206);
  assert.equal(partial.headers.get('content-range'),`bytes 4-9/${audio.length}`);
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()),audio.subarray(4,10));
  const noRange = await fetch(media.url,{headers:{Range:`bytes=${audio.length}-`}});
  assert.equal(noRange.status,416);
  assert.equal(noRange.headers.get('content-range'),`bytes */${audio.length}`);
  failTranslation = false;
  await f.call('/messages/'+messages[1].id+'/retry-voice',{});
  await f.waitForIncoming();
  const own = await decode({ ...fromWa, key:{ ...fromWa.key, id:'own-voice', fromMe:true } },true);
  f.hooks.onExternalMessage(own);
  await f.waitForIncoming();
  ({ messages } = await f.call(path));
  assert.equal(messages[1].left_text,texts.es);
  assert.deepEqual([messages[2].external,messages[2].left_text,messages[2].right_text,messages[2].state],
    [1,texts.ru,texts.es,'sent']);
  assert.deepEqual(hints,['es','ru','']);
  assert.equal(f.sent.length,0);
});

test('voice notes in a shared language only transcribe on request, never silently invoke translation', async t => {
  const audio = readFileSync(new URL('./test-fixtures/voice-sample.ogg',import.meta.url));
  const hints = [];
  const f = await fixture(t,{recognizeVoice:async (bytes,language) => {
    hints.push(language);
    assert.deepEqual(bytes,audio);
    return {language:'fr',text:'Bonjour'};
  }});
  const c = await f.call('/contacts',{number:inbound.number,right_lang:'fr'});
  await f.call('/contacts/'+c.id,{left_lang:'fr'});
  const message = {...inbound,voice:true,body:'',files:[{name:'voix.ogg',content:audio}]};
  f.hooks.onMessage(message);
  f.hooks.onExternalMessage({...message,providerId:'from-phone'});
  await f.waitForIncoming();
  const rows = async () => (await f.call('/chats/'+c.id)).messages;
  const original = await rows();
  assert.deepEqual(original.map(m => m.voice_state),['audio','audio']);
  assert.deepEqual(hints,[]);
  await f.call('/messages/'+original[0].id+'/retry-voice',{});
  await f.waitForIncoming();
  assert.deepEqual(hints,['fr']);
  assert.equal((await rows())[0].right_text,'Bonjour');
  assert.equal(f.requests.length,0);
  assert.equal(f.sent.length,0);
  const path = '/contacts/'+c.id+'/draft';
  const attachment = {name:'attached.ogg',base64:audio.toString('base64')};
  // iPhone Safari records Ogg/Opus directly via WASM; valid <=120s Ogg/Opus is accepted, invalid or >120s is rejected.
  const brokenOgg = Buffer.alloc(100); brokenOgg.write('OggS',0);
  await f.call(path,{voice:true,attachments:[{name:'broken.ogg',base64:brokenOgg.toString('base64')}]},400);
  const tooLongOgg = (() => {
    const mk = (payload,seq,flags,pos) => {
      const out = Buffer.alloc(28 + payload.length);
      out.write('OggS',0); out[5] = flags; out.writeBigUInt64LE(pos,6);
      out.writeUInt32LE(1,14); out.writeUInt32LE(seq,18); out[26] = 1; out[27] = payload.length;
      payload.copy(out,28); return out;
    };
    const head = Buffer.alloc(19); head.write('OpusHead',0); head[8] = 1; head[9] = 1; head.writeUInt32LE(48000,12);
    const tags = Buffer.alloc(16); tags.write('OpusTags',0);
    return Buffer.concat([mk(head,0,2,0n),mk(tags,1,0,0n),mk(Buffer.from([0xf8,0xff,0xfe]),2,4,122n * 48000n)]);
  })();
  await f.call(path,{voice:true,attachments:[{name:'long.ogg',base64:tooLongOgg.toString('base64')}]},400);
  const oggDraft = await f.call(path,{voice:true,attachments:[attachment]});
  assert.equal(oggDraft.voice_state,'audio');
  await f.call('/drafts/'+oggDraft.id+'/delete',{revision:oggDraft.revision});
  await f.call(path,{voice:true,attachments:[]},400);
  const normal = await f.call(path,{attachments:[attachment]});
  assert.equal(normal.voice_state,null);
  await f.call(path,{voice:true,previous:normal,attachments:[{id:normal.files[0].id}]},400);
});

test('Chrome: record a WhatsApp voice note without Whisper, preview, discard, resume and send once', {skip:!process.env.BROWSER_DRIVER},async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t,{waStatus:{state:'connected',number:'+12025550100'}});
  const c = await f.call('/contacts',{name:'Marie',number:inbound.number,right_lang:'ru'});
  const browser = await chromium.launch({channel:'chrome',args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1200,height:800}});
  page.setDefaultTimeout(7000);
  const problems = [];
  page.on('pageerror',error => problems.push(error.message));
  const open = async () => {
    await page.goto(f.url);
    await page.locator('#chat-list').getByText('Marie',{exact:true}).click();
  };
  await open();
  const record = async () => {
    await page.getByRole('button',{name:'Записать голосовое'}).click();
    await page.waitForFunction(() => [...document.querySelectorAll('#mic-wave i')].some(bar => bar.offsetHeight > 3));
    assert.ok(await page.locator('#create-draft').isHidden());
  };
  await record();
  await page.locator('#mic-discard').click();
  assert.ok(await page.locator('#compose-text').isVisible());
  await record();
  await page.locator('#mic-stop').click();
  await page.locator('#voice-preview .voice-play').waitFor();
  await page.locator('#voice-preview .voice-play').click();
  await page.waitForFunction(() => document.querySelector('#voice-preview audio').currentTime > 0);
  assert.equal(f.sent.length,0);
  await page.locator('#mic-discard').click();
  await page.waitForFunction(async id => !(await (await fetch('/api/chats/'+id)).json()).messages.length,c.id);
  await page.locator('#right-lang').selectOption('es');
  await page.getByRole('button',{name:'Начать диктовку'}).waitFor();
  await page.locator('#right-lang').selectOption('ru');
  await record();
  await page.waitForTimeout(1050);
  await page.locator('#mic-stop').click();
  await page.locator('#create-draft[data-ready]').waitFor();
  await open();
  await page.locator('#voice-preview .voice-play').waitFor();
  assert.equal(f.sent.length,0);
  const draft = (await f.call('/chats/'+c.id)).messages[0];
  assert.equal(draft.voice_state,'audio');
  await f.call('/messages/'+draft.id+'/retry-voice',{},503);
  await page.locator('#create-draft[data-ready]').click();
  await page.locator('#messages .voice-play').waitFor();
  assert.equal(f.sent.length,1);
  assert.equal(f.sent[0].body,'');
  assert.equal(f.sent[0].file.voice,true);
  assert.equal(f.requests.length,0);
  const wire = [];
  await sendWhatsAppMessage({user:{id:'12025550100@s.whatsapp.net'},
    async sendMessage(_jid,payload) { wire.push(payload); }
  },'12025550101@s.whatsapp.net','',[f.sent[0].file],() => {});
  assert.equal(wire.length,1);
  assert.equal(wire[0].ptt,true);
  assert.equal(wire[0].document,undefined);
  assert.equal(wire[0].audio.toString('ascii',0,4),'OggS');
  assert.equal(wire[0].audio.toString('ascii',28,36),'OpusHead');
  const { generateWAMessageContent } = await import('@whiskeysockets/baileys');
  const content = await generateWAMessageContent(wire[0],{
    upload:async () => ({mediaUrl:'https://example.invalid/test',directPath:'/test'}),
  });
  assert.equal(content.audioMessage.ptt,true);
  assert.equal(content.audioMessage.mimetype,'audio/ogg; codecs=opus');
  assert.ok(content.audioMessage.seconds > 0);
  assert.deepEqual(problems,[]);
});

test('Chrome: local microphone check is isolated from chats, distinguishes errors and remembers device', {skip:!process.env.BROWSER_DRIVER},async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const hints = [];
  const f = await fixture(t,{recognizeVoice:async (bytes,language) => {
    assert.ok(bytes.length > 0);
    hints.push(language);
    return {language,text:'Тест микрофона'};
  }});
  const browser = await chromium.launch({channel:'chrome',args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(f.url);
  await page.locator('#settings-open').click();
  const start = page.locator('#mic-test');
  await start.click();
  await page.locator('#mic-meter [data-lit]').first().waitFor({state:'attached'});
  await start.click();
  await page.locator('#mic-result[data-phase=success]').waitFor();
  assert.equal(await page.locator('#mic-result').textContent(),'Тест микрофона');
  assert.equal(await page.locator('#mic-input').isEnabled(),true);
  assert.deepEqual(hints,['ru']);
  const picker = page.locator('#mic-input');
  const [chosen] = await picker.selectOption({index:1});
  await page.reload();
  await page.locator('#settings-open').click();
  await page.waitForFunction(id => document.querySelector('#mic-input').value === id,chosen);
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('','NotAllowedError')); });
  await start.click();
  await page.locator('#mic-result[data-phase=error]').waitFor();
  assert.match(await page.locator('#mic-result').textContent(),/Нет доступа/);
  for (const [gain,pattern] of [[0,/Нет звука/],[0.001,/Слишком тихо/]]) {
    await page.evaluate(gain => {
      navigator.mediaDevices.getUserMedia = async () => {
        const ctx = new AudioContext(), output = ctx.createMediaStreamDestination();
        const tone = ctx.createOscillator(), volume = ctx.createGain();
        volume.gain.value = gain;
        tone.connect(volume).connect(output);
        tone.start();
        return output.stream;
      };
    },gain);
    await start.click();
    await page.locator('#mic-test[data-phase=recording]').waitFor();
    await delay(450);
    await start.click();
    await page.locator('#mic-result[data-phase=error]').waitFor();
    assert.match(await page.locator('#mic-result').textContent(),pattern);
  }
  assert.deepEqual(hints,['ru']);
  assert.equal(f.requests.length + f.sent.length + f.mailed.length,0);
});

test('Chrome: opted-in dictation corrects only speech, allows undo and never overwrites a later edit or sends',
    {skip:!process.env.BROWSER_DRIVER},async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const hold = Promise.withResolvers(), reviewing = Promise.withResolvers();
  let stall = false;
  const f = await fixture(t,{recognizeVoice:async (_bytes,language) => ({language,text:'закиняю шуточку'}),
    translateRequest:async input => {
      if (input.context?.proofread && stall) { reviewing.resolve(); await hold.promise; }
      return JSON.stringify(mockSpeech(input) ?? {translation:'Plain'});
    }});
  const c = await f.call('/contacts',{number:inbound.number,name:'Ana'});
  const browser = await chromium.launch({channel:'chrome',args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  t.after(()=>{hold.resolve();return browser.close();});
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await page.goto(f.url);
  await page.locator('#settings-open').click();
  await page.locator('#voice-review').check();
  await page.locator('#voice-review:enabled').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#chat-list').getByText('Ana',{exact:true}).click();
  const box = page.locator('#compose-text');
  const dictate = async () => {
    await page.locator('#compose-mic').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#mic-wave i')].some(bar=>bar.offsetHeight>3));
    await page.locator('#mic-stop').click();
  };
  await box.fill('Рыбалка:');
  await dictate();
  await waitForTranslation(page,'Рыбалка: lanzas la caña');
  await page.locator('#create-draft[data-ready]').waitFor();
  assert.equal(await box.inputValue(),'Рыбалка: закинешь удочку');
  assert.equal(f.requests.length,1);
  assert.equal(f.store.chat(c.id).messages[0].left_text,'Рыбалка: закинешь удочку');
  await page.locator('#restore-whisper').click();
  assert.equal(await box.inputValue(),'Рыбалка: закиняю шуточку');
  await box.fill('');
  stall = true;
  await dictate();
  await Promise.race([reviewing.promise,delay(4000).then(()=>assert.fail('no second review'))]);
  await box.fill('Я сам исправил');
  hold.resolve();
  await page.locator('#create-draft:enabled').waitFor();
  assert.equal(await box.inputValue(),'Я сам исправил');
  await page.waitForFunction(() => document.getElementById('compose-save-status').textContent === 'Черновик сохранён');
  assert.equal(f.store.chat(c.id).messages[0].left_text,'Я сам исправил');
  assert.equal(f.sent.length,0);
});

test('Chrome: WhatsApp voice has a player, microphone adds text to the draft in language A', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const audio = readFileSync(new URL('./test-fixtures/voice-sample.ogg',import.meta.url));
  const hints = [];
  const f = await fixture(t, {
    recognizeVoice:async (bytes, language) => {
      hints.push(language);
      if (language === 'ru') {
        assert.deepEqual(bytes,audio);
        return { text:'Заказ готов.', language };
      }
      assert.ok(bytes.length > 0);
      return { text:'Muchas gracias.', language };
    },
    translateRequest:({ message }) => JSON.stringify({ translation:message === 'Заказ готов.' ? 'El pedido está listo.' : 'Большое спасибо.' }),
  });
  const c = await f.call('/contacts',{ number:inbound.number, name:'Ana', right_lang:'ru' });
  await f.call('/contacts/'+c.id,{ left_lang:'es' });
  f.hooks.onMessage({ ...inbound, body:'', voice:true, files:[{ name:'Voice.ogg', mime:'audio/ogg', content:audio }] });
  await f.waitForIncoming();
  const browser = await chromium.launch({ channel:'chrome', headless:true,
    args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  let audioRequests = 0;
  page.on('request',request => { if (request.resourceType() === 'media') audioRequests++; });
  await page.goto(f.url);
  await page.locator('#chat-list').getByText('Ana',{ exact:true }).click();
  const chat = page.locator('#chat'), box = chat.locator('#compose-text');
  await chat.getByText('El pedido está listo.',{ exact:true }).waitFor();
  await chat.getByText('Заказ готов.',{ exact:true }).waitFor();
  const player = chat.locator('audio');
  assert.equal(await player.getAttribute('preload'),'none');
  assert.equal(audioRequests,0);
  const play = chat.getByRole('button',{name:'Прослушать голосовое сообщение'});
  const pause = chat.getByRole('button',{name:'Приостановить голосовое сообщение'});
  const seek = chat.getByRole('slider',{name:'Позиция воспроизведения'});
  for (const width of [1000,390,320]) {
    await page.setViewportSize({width,height:720});
    // Read the current bubble in one turn; a chat refresh can move the player out of the previous one.
    const [control,timeline,bubble] = await page.evaluate(() => {
      const node = document.querySelector('#chat .voice-bubble');
      return [node.querySelector('.voice-play'),node.querySelector('.voice-seek'),node]
        .map(element => element.getBoundingClientRect().toJSON());
    });
    assert.ok(control.width >= 38 && timeline.width >= 28);
    assert.ok(control.x >= bubble.x && timeline.x + timeline.width <= bubble.x + bubble.width);
  }
  await play.press('Space');
  await pause.waitFor();
  await chat.locator('.voice-clock').getByText('0:04',{exact:true}).waitFor();
  await pause.press('Space');
  await play.waitFor();
  await seek.press('End');
  await page.waitForFunction(() => document.querySelector('.voice-player audio').currentTime > 3.8);
  await seek.press('Home');
  await page.waitForFunction(() => document.querySelector('.voice-player audio').currentTime < .1);
  assert.ok(audioRequests > 0);
  assert.match(await chat.getByRole('link',{name:'Открыть аудио'}).getAttribute('href'),/\/files\//);
  await box.fill('Hola.');
  await chat.getByRole('button',{ name:'Начать диктовку' }).click();
  const stop = chat.getByRole('button',{ name:'Остановить диктовку' });
  await stop.waitFor();
  assert.equal(await chat.locator('#create-draft').isDisabled(),true);
  await page.waitForFunction(() => [...document.querySelectorAll('#mic-wave i')].some(bar => bar.offsetHeight > 3));
  await stop.click();
  await page.waitForFunction(() => document.querySelector('#compose-text').value === 'Hola. Muchas gracias.' ||
    !document.querySelector('#mic-error').hidden);
  assert.equal(await page.locator('#mic-error p').textContent(),'');
  assert.deepEqual(hints,['ru','es']);
  assert.equal(f.sent.length + f.mailed.length,0);
  await play.click();
  await pause.waitFor();
  await chat.getByRole('button',{ name:'Закрыть переписку' }).click();
  await page.waitForFunction(() => !document.querySelector('#chat').open && document.querySelector('.voice-player audio').paused);
});

test('an incomplete WhatsApp batch reports just the files confirmed, without resending', async t => {
  const f = await fixture(t, { timeout:true });
  const contact = await f.call('/contacts', { number:inbound.number });
  await f.call('/whatsapp/connect', {});
  const base = `/chats/${contact.id}`;
  const names = ['first.pdf', 'second.pdf', 'third.pdf'];
  const attachments = names.map(name => ({ name, base64:pdf.toString('base64') }));
  const draft = await f.call(`/contacts/${contact.id}/draft`, { attachments });
  const route = `/drafts/${draft.id}/send`;
  const result = await f.call(route, { revision:draft.revision });
  assert.equal(result.state, 'uncertain');
  assert.deepEqual(result.files.map(file => [file.name,file.state]), names.map((name, i) => [name,i ? 'uncertain' : 'sent']));
  assert.equal(f.sent[0].wire.length, 1);
  assert.deepEqual((await f.call(base)).files.map(file => file.name), [names[0]]);
  await f.call(route, { revision:draft.revision }, 409);
  assert.equal(f.sent.length, 1);
  const [first, second, third] = f.sent[0].ids;
  await f.call(`${base}/files/${result.files[0].id}/remove`, {});
  for (const id of [first,second,third]) f.hooks.onReceipt(id, 'delivered');
  f.hooks.onReceipt(first,'read');
  const chat = await f.call(base);
  assert.equal(chat.messages[0].state, 'delivered');
  assert.equal(chat.messages[0].files[0].state,'read');
  assert.deepEqual(chat.files.map(file => file.name).sort(), names.slice(1));
  for (const id of [second,third]) f.hooks.onReceipt(id,'read');
  f.hooks.onReceipt(first,'delivered');
  assert.equal((await f.call(base)).messages[0].state,'read');
  assert.equal((await f.call('/board')).contacts[0].direction,'out');
});

test('long incoming WhatsApp and email text is stored whole and searchable without forcing translation', async t => {
  const f = await fixture(t);
  const whatsapp = await f.call('/contacts', { number:inbound.number, name:'WhatsApp Ana' });
  const email = await f.call('/contacts', { email:'ana@example.com', name:'Email Ana' });
  const caption = 'Este es el texto del pedido. '.repeat(200) + 'Final del adjunto';
  const long = 'Este es el texto del correo. '.repeat(maxIncomingTranslationChars / 10) + 'Final Completo Del Correo';
  const wa = await incomingMessage({
    key:{ remoteJid:'12025550101@s.whatsapp.net', id:'long-caption' }, messageTimestamp:1,
    message:{ documentMessage:{ fileName:'order.pdf', caption } },
  }, null, async () => pdf);
  assert.equal(wa.body, caption);
  f.hooks.onMessage(wa);
  f.hooks.onExternalMessage({ ...wa, providerId:'from-phone', body:long, files:[] });
  const mail = await parseIncomingEmail(Buffer.from('From: Ana <ana@example.com>\r\nSubject: Pedido\r\nMessage-ID: <long@example.com>\r\n\r\n' + long), 'me@example.com', 'long-mail');
  assert.equal(mail.body, long);
  f.emailHooks.onMessage(mail);
  await f.waitForIncoming();
  assert.deepEqual(f.requests.map(req => req.message), [caption]);
  const { messages:[received, own] } = await f.call(`/chats/${whatsapp.id}`);
  assert.equal(received.right_text, caption);
  assert.equal(received.files[0].name, 'order.pdf');
  assert.equal(own.left_text, long);
  const { messages:[emailRow] } = await f.call(`/chats/${email.id}`);
  assert.equal(emailRow.right_text, long);
  assert.equal(emailRow.state, 'received');
  const { contacts } = await f.call('/board?q=Final%20Completo%20Del%20Correo');
  assert.deepEqual(contacts.map(c => c.id).sort(), [email.id,whatsapp.id].sort());
});

test('incoming files appear in history and the card; one mail can carry several attachments', async t => {
  const f = await fixture(t, { translateRequest: () => JSON.stringify({ translation:'Можешь помочь с этим заказом?' }) });
  const spanish = 'Hola, ¿me puedes ayudar con este pedido?';
  const docs = [{ name:'booking.pdf', content:pdf }, { name:'notes.txt', content:Buffer.from('private document text') }];
  const mail = await parseIncomingEmail(Buffer.from([
    'From: Ana <ana@example.com>', 'Subject: Reserva', 'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary=test-batch', '', '--test-batch',
    'Content-Type: text/plain; charset=utf-8', '', spanish,
    ...docs.flatMap(doc => ['--test-batch', 'Content-Type: application/octet-stream',
      `Content-Disposition: attachment; filename=${doc.name}`, 'Content-Transfer-Encoding: base64', '', doc.content.toString('base64')]),
    '--test-batch--', '',
  ].join('\r\n')), 'me@example.com', 'email-batch');
  assert.deepEqual(mail.files.map(({name,content}) => ({name,content})), docs);
  f.emailHooks.onMessage(mail);
  f.emailHooks.onMessage(mail);
  const wa = await Promise.all(docs.map(doc => incomingMessage({
    key:{ remoteJid:'12025550101@s.whatsapp.net', id:doc.name }, messageTimestamp:1,
    message:{ documentMessage:{ fileName:doc.name } },
  }, null, async () => doc.content)));
  wa.forEach(f.hooks.onMessage);
  f.hooks.onMessage({ ...wa[0], providerId:'too-big', files:[{ name:'oversized.pdf', content:Buffer.alloc(10 * 1024 * 1024 + 1) }] });
  await f.waitForIncoming();
  assert.deepEqual(f.requests.map(req => req.message), [spanish]);
  const { contacts } = await f.call('/board');
  const email = contacts.find(card => card.email);
  const whatsapp = contacts.find(card => card.number);
  const receivedEmail = await f.call(`/chats/${email.id}`);
  assert.equal(receivedEmail.messages.length, 1);
  assert.equal(receivedEmail.messages[0].left_text, 'Можешь помочь с этим заказом?');
  assert.deepEqual(receivedEmail.messages[0].files.map(file => file.name), docs.map(doc => doc.name));
  assert.equal(receivedEmail.files.length, 2);
  const receivedWA = await f.call(`/chats/${whatsapp.id}`);
  assert.deepEqual(receivedWA.messages.slice(0,2).map(row => row.files[0].name), docs.map(doc => doc.name));
  assert.equal(receivedWA.messages[2].missing_files, 1);
  assert.equal(receivedWA.files.length, 2);
  const attachments = receivedEmail.messages[0].files.map(({id}) => ({id}));
  const draft = await f.call(`/contacts/${email.id}/draft`, { attachments });
  await f.call('/email/connect', { address:'me@example.com' });
  await f.call(`/drafts/${draft.id}/send`, { revision:draft.revision });
  assert.equal(f.mailed.length, 1);
  assert.deepEqual(f.mailed[0].files.map(({name,content}) => ({name,content})), docs);
  const reply = replyOptions({ address:'me@example.com' }, email.email, '', f.mailed[0].thread, '<test@example.com>', f.mailed[0].files);
  assert.deepEqual(reply.attachments.map(({filename,content}) => ({name:filename,content})), docs);
});

test('WhatsApp media uses a trusted download, validates the bytes, and rejects a corrupted attachment', async () => {
  const media = { mediaKey:Buffer.alloc(32, 15), directPath:'/v/t62/mock?x=y', fileSha256:createHash('sha256').update(pdf).digest() };
  const { iv, cipherKey, macKey } = await getMediaKeys(media.mediaKey, 'document');
  const cipher = createCipheriv('aes-256-cbc', cipherKey, iv);
  const encrypted = Buffer.concat([cipher.update(pdf), cipher.final()]);
  const packet = Buffer.concat([encrypted, createHmac('sha256', macKey).update(iv).update(encrypted).digest().subarray(0, 10)]);
  const request = async (url, opts) => {
    assert.equal(url.href, 'https://mmg.whatsapp.net/v/t62/mock?x=y');
    assert.equal(opts.redirect, 'error');
    assert.ok(opts.signal);
    return new Response(packet);
  };
  assert.deepEqual(await downloadAttachment(media, 'document', request), pdf);
  packet[0] ^= 1;
  await assert.rejects(downloadAttachment(media, 'document', request), /Invalid media signature/);
  await assert.rejects(downloadAttachment({ ...media, directPath:'/\t/outside.example/x' }, 'document',
    () => assert.fail('Untrusted address must not be fetched')), /Invalid WhatsApp media address/);
});

test('SQLite restart retains names, lanes, two languages, drafts and first account binding', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wa-dialog-test-'));
  const file = join(dir, 'db');
  try {
    let store = openStore(file);
    const lane = store.addLane('Позже');
    const c = store.createContact(inbound.number, 'Ana');
    store.updateContact(c.id, { lane, left_lang:'en', right_lang:'ru' });
    store.draft(c.id, 'Hello');
    const read = store.inbound(inbound);
    store.markRead(c.id, read.id);
    store.inbound({ ...inbound, providerId:'after-read' });
    assert.ok(store.bind('+12025550100'));
    store.close();
    store = openStore(file);
    assert.ok(!store.bind('+12025550105'));
    const chat = store.chat(c.id);
    assert.equal(chat.contact.lane, lane);
    assert.equal(chat.messages[0].left_lang, 'en');
    assert.equal(chat.messages[0].right_lang, 'ru');
    assert.equal(chat.messages[0].left_text, 'Hello');
    assert.equal(chat.contact.read_through, read.created);
    assert.equal(store.board().contacts[0].unread, 1);
    assert.equal(store.board().lanes.length, 4);
    store.close();
  } finally { rmSync(dir, { recursive:true,force:true }); }
});

test('lanes: removal preserves drafts and archived chats, rejects stale counts and survives restart', t => {
  const dir = mkdtempSync(join(tmpdir(),'samereply-lanes-'));
  const file = join(dir,'db');
  let store = openStore(file);
  t.after(() => { store.close(); rmSync(dir,{recursive:true,force:true}); });
  const later = store.addLane('Позже','new');
  const ids = () => store.board().lanes.map(l => l.id);
  assert.deepEqual(ids(),['new',later,'active','done']);
  const card = store.createContact(inbound.number,'Ana');
  store.draft(card.id,'Hello');
  const archived = store.createContact('+12025550197','Tom');
  store.exit(archived.id,'completed');
  assert.throws(() => store.removeLane('new','active',0),/Количество карточек/);
  assert.throws(() => store.removeLane('new','new',1),/другую колонку/);
  assert.throws(() => store.removeLane('new',null,1),/другую колонку/);
  assert.equal(store.chat(card.id).contact.lane,'new');
  store.removeLane('new',later,1);
  store.removeLane('active',null,0);
  store.removeLane('done',null,0);
  assert.throws(() => store.removeLane(later,null,1),/Последнюю колонку/);
  store.close();
  store = openStore(file);
  assert.deepEqual(ids(),[later]);
  assert.equal(store.chat(card.id).messages[0].left_text,'Hello');
  assert.equal(store.chat(card.id).contact.lane,later);
  assert.equal(store.chat(archived.id).contact.closed,'completed');
  assert.equal(store.createContact('+12025550196','Maria').lane,later);
});

test('legacy WhatsApp database keeps cards, messages, lanes, binding and Codex preference', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dialog-legacy-'));
  try {
    const file = join(dir, 'data');
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE lanes (id TEXT PRIMARY KEY, name TEXT NOT NULL, pos INTEGER NOT NULL UNIQUE);
      INSERT INTO lanes VALUES ('new','Новые',0),('active','В работе',1),('done','Завершено',2),('custom','Свой столбец',3);
      CREATE TABLE contacts (id TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        lane TEXT NOT NULL REFERENCES lanes(id), left_lang TEXT NOT NULL DEFAULT 'ru', right_lang TEXT NOT NULL DEFAULT 'es', created INTEGER NOT NULL);
      INSERT INTO contacts VALUES ('existing','+12025550101','Ana','custom','en','ru',500);
      CREATE TABLE messages (id TEXT PRIMARY KEY, contact TEXT NOT NULL REFERENCES contacts(id), direction TEXT NOT NULL,
        left_text TEXT NOT NULL, right_text TEXT NOT NULL, left_lang TEXT NOT NULL, right_lang TEXT NOT NULL, state TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0, provider_id TEXT, created INTEGER NOT NULL, UNIQUE(contact,provider_id));
      INSERT INTO messages VALUES ('old-message','existing','out','Hello','Привет','en','ru','sent',1,'wa-abc',501);
      INSERT INTO messages VALUES ('old-incoming','existing','in','Thanks','Спасибо','en','ru','received',0,'wa-old-in',502);
      CREATE TABLE binding (slot INTEGER PRIMARY KEY CHECK(slot=1), account TEXT NOT NULL);
      INSERT INTO binding VALUES (1,'+12025550100');
      CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO settings VALUES ('translator','codex');
    `);
    old.close();
    const store = openStore(file);
    const { contact, messages } = store.chat('existing');
    assert.deepEqual([contact.lane, contact.channel, messages[0].provider_id, messages[0].channel], ['custom','whatsapp','wa-abc','whatsapp']);
    assert.equal(contact.read_through, 502);
    assert.equal(store.board().contacts[0].unread, 0);
    assert.equal(store.account(), '+12025550100');
    assert.equal(store.authSource(), 'local');
    assert.ok(store.codexConfigured());
    assert.equal(store.board().lanes.find(lane => lane.id === 'custom').name, 'Свой столбец');
    assert.equal(store.createContact(undefined,'Email only','sample@example.com').number, null);
    assert.equal(store.board().lanes.find(lane => lane.id === 'done').name, 'На проверке');
    store.renameLane('done','Завершено');
    store.inbound(inbound);
    store.close();
    const reopened = openStore(file);
    assert.equal(reopened.board().lanes.find(lane => lane.id === 'done').name, 'Завершено');
    assert.equal(reopened.board().contacts.find(card => card.id === 'existing').unread, 1);
    reopened.close();
  } finally { rmSync(dir, { recursive:true,force:true }); }
});

test('unread counts incoming WhatsApp and mail once, and only clears through the selected message', async t => {
  const f = await fixture(t);
  const c = await f.call('/contacts', { number:inbound.number, email:'ana@example.com' });
  const other = await f.call('/contacts', { number:'+12025550102' });
  const path = `/chats/${c.id}`;
  const count = async id => (await f.call('/board')).contacts.find(card => card.id === id).unread;
  f.hooks.onMessage(inbound);
  f.hooks.onMessage(inbound);
  f.emailHooks.onMessage({ email:'ana@example.com', providerId:'email:one', body:'', files:[{ name:'factura.pdf', content:pdf }] });
  f.hooks.onMessage({ ...inbound, number:other.number });
  const draft = await f.call(`/contacts/${c.id}/draft`, { text:'No enviado' });
  await f.waitForIncoming();
  assert.equal(await count(c.id), 2);
  assert.equal(await count(other.id), 1);
  const history = await f.call(path);
  assert.equal(history.contact.read_through, 0);
  const [first, second] = history.messages;
  const foreign = (await f.call(`/chats/${other.id}`)).messages[0];
  await f.call(path + '/read', { message:foreign.id }, 404);
  await f.call(path + '/read', { message:draft.id }, 404);
  assert.equal((await f.call(path + '/read', { message:first.id })).read_through, first.created);
  assert.equal(await count(c.id), 1);
  assert.equal((await f.call(path + '/read', { message:second.id })).read_through, second.created);
  assert.equal((await f.call(path + '/read', { message:first.id })).read_through, second.created);
  assert.equal(await count(c.id), 0);
  f.hooks.onMessage({ ...inbound, providerId:'after-open' });
  assert.equal(await count(c.id), 1);
});

test('chat AI lock: blocks private messages, captions, retries and drafts on both channels, not other chats', async t => {
  const f = await fixture(t);
  await f.call('/whatsapp/connect',{});
  await f.call('/email/connect',{ address:'me@example.com' });
  const c = await f.call('/contacts',{ number:inbound.number,email:'ana@example.com' });
  const base = '/contacts/'+c.id;
  const lock = locked => f.call(base+'/ai-lock',{locked});
  const old = await f.call(base+'/draft',{text:'Привет'});
  const translated = await f.call('/drafts/'+old.id+'/translate',{revision:old.revision});
  const error = f.store.inbound({...inbound,providerId:'retry'});
  f.store.finishIncomingTranslation(error.id,'');
  await lock(true);
  await f.call('/messages/'+error.id+'/retry-translation',{},409);
  await f.call('/drafts/'+old.id+'/send',{revision:translated.revision},409);
  await f.call('/drafts/'+old.id+'/translate',{revision:translated.revision},409);
  const edited = await f.call('/drafts/'+old.id+'/edit-translation',{revision:translated.revision,text:'Hola Ana'});
  await f.call('/drafts/'+old.id+'/send',{revision:edited.revision},409);
  f.hooks.onMessage({...inbound,body:'Private caption',files:[{name:'a.pdf',content:Buffer.from('a')}]});
  f.emailHooks.onMessage({email:c.email,body:'Private mail',providerId:'mail'});
  await f.waitForIncoming();
  const rows = f.store.chat(c.id).messages;
  assert.equal(rows[0].right_text,'Hola Ana');
  assert.deepEqual(rows.slice(-2).map(r=>[r.right_text,r.left_text,r.state]),[
    ['Private caption','','received'],['Private mail','','received']]);
  assert.equal(rows.at(-2).files[0].name,'a.pdf');
  const reply = await f.call(base+'/draft',{text:'Sin traducir',previous:{id:old.id,revision:edited.revision}});
  assert.equal(reply.right_lang,'es');
  assert.equal(reply.ai_locked,1);
  await f.call('/drafts/'+reply.id+'/translate',{revision:reply.revision},409);
  await f.call('/drafts/'+reply.id+'/send',{revision:reply.revision,checkRoute:true});
  assert.equal(f.mailed[0].body,'Sin traducir');
  assert.equal(f.sent.length,0);
  const other = await f.call('/contacts',{number:'+12025550102'});
  f.hooks.onMessage({...inbound,number:other.number,providerId:'public'});
  await f.waitForIncoming();
  assert.deepEqual(f.requests.map(r=>r.message),['Привет','Todo bien!']);
  await lock(false);
  f.hooks.onMessage({...inbound,providerId:'unlocked'});
  await f.waitForIncoming();
  assert.equal(f.store.chat(c.id).messages.at(-1).left_text,'Всё хорошо!');
  assert.equal(f.requests.length,3);
});

test('chat AI lock: WhatsApp group keeps local speech and originals, including a recognition already underway', async t => {
  const recognition = Promise.withResolvers();
  const f = await fixture(t,{recognizeVoice:() => recognition.promise});
  await f.call('/voice/preferences',{review:true});
  const jid = '123456789@g.us';
  const c = f.store.enableGroup({jid,name:'School'},'es');
  const voice = {group:jid,timestamp:Date.now()+5000,voice:true,body:'',providerId:'voice',
    files:[{name:'voice.ogg',content:Buffer.from('OggS')}]};
  f.hooks.onMessage(voice);
  await f.call('/contacts/'+c.id+'/ai-lock',{locked:true});
  recognition.resolve({text:'Hola, ¿cómo estás?',language:'es'});
  f.hooks.onExternalMessage({...voice,providerId:'phone'});
  f.hooks.onMessage({...inbound,group:jid,timestamp:voice.timestamp});
  await f.waitForIncoming();
  const rows = f.store.chat(c.id).messages;
  assert.equal(rows.length,3);
  assert.equal(rows[0].right_text,'Hola, ¿cómo estás?');
  assert.equal(rows[1].left_text,'Hola, ¿cómo estás?');
  assert.equal(rows[2].left_text,'');
  assert.equal(f.requests.length,0);
  f.store.disableGroup(c.id);
  assert.equal(f.store.enableGroup({jid,name:'School'},'es').ai_locked,1);
});

test('chat AI lock: stops Antigravity work already queued without sending the next prompt', {timeout:5000}, async t => {
  const agy = antigravityFixture(), started = Promise.withResolvers();
  const f = await fixture(t,agy);
  const base = '/translation/antigravity';
  const {token} = await f.call(base+'/test',{model:'gemini-choice',effort:'high'});
  await f.call(base+'/finish',{allowTextSharing:true,token});
  const c = await f.call('/contacts',{number:inbound.number});
  agy.flags.holdPrompt = () => { started.resolve(); return true; };
  f.hooks.onMessage(inbound);
  await started.promise;
  f.hooks.onMessage({...inbound,body:'Private queued text',providerId:'queued'});
  await f.call('/contacts/'+c.id+'/ai-lock',{locked:true});
  await f.waitForIncoming();
  assert.deepEqual(agy.prompts.map(item=>item.message),['Привет, как дела?',inbound.body]);
  assert.deepEqual(f.store.chat(c.id).messages.map(row=>row.state),['received','received']);
});

test('Chrome: chat AI lock stays on after reload, sends the original with Enter, and restores translation', {skip:!process.env.BROWSER_DRIVER}, async t => {
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  await f.call('/whatsapp/connect',{});
  const c = await f.call('/contacts',{number:inbound.number,name:'Ana'});
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(7500);
  await page.goto(f.url);
  const open = () => page.locator('#chat-list').getByText('Ana',{exact:true}).click();
  const lock = page.locator('#chat-ai-lock');
  const locked = page.locator('#chat-ai-lock[aria-pressed="true"]');
  const text = page.locator('#compose-text');
  await open();
  await text.fill('Привет');
  await text.press('Enter');
  await waitForTranslation(page,'Hola');
  await lock.click();
  await locked.waitFor();
  assert.equal(await page.locator('#compose-preview').isHidden(),true);
  assert.equal(await text.inputValue(),'Привет');
  await text.fill('Solo para ti');
  await page.waitForFunction(() => document.querySelector('#compose-save-status').textContent === 'Черновик сохранён');
  await page.reload();
  await open();
  await locked.waitFor();
  assert.equal(await text.inputValue(),'Solo para ti');
  await text.press('Enter');
  await page.waitForFunction(() => !document.querySelector('#compose-text').value);
  assert.deepEqual(f.sent,[{number:c.number,body:'Solo para ti'}]);
  await text.fill('Не переводить');
  await lock.click();
  await page.locator('#chat-ai-lock[aria-pressed="false"]').waitFor();
  assert.equal(await page.locator('#right-lang').inputValue(),'es');
  const privateDraft = f.store.chat(c.id).messages.find(row=>row.state==='draft');
  assert.equal(privateDraft.left_text,'Не переводить');
  assert.equal(privateDraft.ai_locked,1);
  await page.reload();
  await open();
  await page.locator('#compose-text:enabled').waitFor();
  assert.equal(await text.inputValue(),'Не переводить');
  await delay(3000);
  assert.equal(f.requests.length,1);
  await text.fill('Привет');
  await waitForTranslation(page,'Hola');
  assert.equal(f.sent.length,1);
  await page.locator('#compose-translation').fill('Hola Ana');
  await lock.click();
  await locked.waitFor();
  await lock.click();
  await page.locator('#chat-ai-lock[aria-pressed="false"]:enabled').waitFor();
  await waitForTranslation(page,'Hola Ana');
  assert.equal(f.store.chat(c.id).messages.at(-1).right_text,'Hola Ana');
  assert.equal(f.requests.length,2);
});

test('mail and WhatsApp share language preferences; changing channels never retargets a draft', async t => {
  const { call, emailHooks, hooks, sent, mailed, waitForIncoming } = await fixture(t);
  const c = await call('/contacts', { number:inbound.number, name:'Ana' });
  const history = '/chats/' + c.id;
  const base = '/contacts/' + c.id;
  await call(base, { email:'ana@example.com', left_lang:'ru', right_lang:'es' });
  await call('/whatsapp/connect', {});
  await call('/email/connect', { address:'me@example.com', password:'never-in-status' });
  assert.equal(JSON.stringify(await call('/status')).includes('never-in-status'), false);
  const draftWa = await call(base + '/draft', { text:'Привет' });
  const mail = await parseIncomingEmail(Buffer.from('From: Ana <ana@example.com>\r\nSubject: Quote\r\nMessage-ID: <quote@example.com>\r\n\r\nTodo bien!'), 'me@example.com','1');
  emailHooks.onMessage(mail);
  emailHooks.onMessage(mail);
  await waitForIncoming();
  const chat = await call(history);
  assert.equal(chat.contact.channel, 'email');
  assert.equal(chat.messages.length, 2);
  assert.equal(chat.messages[1].left_text, 'Всё хорошо!');
  const draftEmail = await call(base + '/draft', { text:'Привет' });
  await call(base, { channel_pin:'whatsapp' });
  const translated = [];
  for (const draft of [draftWa,draftEmail]) translated.push(await call(`/drafts/${draft.id}/translate`, { revision:draft.revision }));
  assert.equal(sent.length + mailed.length, 0);
  for (const draft of translated) await call(`/drafts/${draft.id}/send`, { revision:draft.revision });
  assert.deepEqual(sent, [{ number:c.number, body:'Hola' }]);
  assert.deepEqual(mailed, [{ address:'ana@example.com', body:'Hola',
    thread:{ subject:'Quote', mail_id:'<quote@example.com>', mail_refs:'' } }]);
  hooks.onReceipt('mail-0', 'delivered');
  assert.equal((await call(history)).messages.find(row => row.id === draftEmail.id).state, 'sent');
});

test('email transport checks read-only IMAP and SMTP, skips older mail and threads an explicit reply', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dialog-mail-')), file = join(dir,'mail.json');
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const settings = new Map(), calls = [], incoming = [];
  let next = 10;
  let failInbox = false;
  const adapters = { file, getSetting:k => settings.get(k), setSetting:(k,v) => settings.set(k,v),
    onMessage: row => incoming.push(row), change:() => {},
    imap: () => ({
      on() {}, async connect() { if (failInbox) throw new Error('IMAP down'); }, async logout() {},
      async mailboxOpen(name, opts) { assert.equal(name,'INBOX'); assert.ok(opts.readOnly); return { uidValidity:7n, uidNext:next }; },
      async fetchAll(range) { calls.push(range); return [{ uid:10,size:250 }, { uid:11,size:44*1024*1024 }, { uid:12,size:250 }]; },
      async fetchOne(uid, query) {
        if (uid === '11') {
          assert.ok(query.headers.includes('from'));
          assert.equal(query.source,undefined);
          return { headers:Buffer.from('From: Ana <ana@example.com>\r\nSubject: Large attachment\r\nMessage-ID: <large@example.com>\r\n\r\n') };
        }
        if (uid === '12') return { source:Buffer.from('From: Ana <ana@example.com>\r\nMessage-ID: <after@example.com>\r\n\r\nNext letter') };
        assert.equal(uid,'10');
        return { source:Buffer.from('From: Ana <ana@example.com>\r\nSubject: Quote\r\nMessage-ID: <latest@example.com>\r\nReferences: <first@example.com>\r\n\r\nTodo bien!') };
      },
    }),
    smtp: () => ({
      async verify() { calls.push('verify'); },
      async sendMail(options) { calls.push(options); return { accepted:[options.to] }; },
    }),
  };
  const email = createEmail(adapters);
  t.after(() => email.stop());
  await email.connect({ address:'me@example.com', password:'test-only', imapHost:'imap.example.com', smtpHost:'smtp.example.com' });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(calls, ['verify']);
  assert.equal(JSON.parse(settings.get('email_cursor')).next, 10);
  await email.stop();
  next = 13;
  const resumed = createEmail(adapters);
  t.after(() => resumed.stop());
  await resumed.resume();
  for (let retry = 0; retry < 40 && resumed.status().state !== 'connected'; retry++) await delay(5);
  assert.equal(resumed.status().state,'connected');
  assert.equal(incoming.length,3);
  assert.equal(incoming[0].body,'Todo bien!');
  assert.deepEqual([incoming[1].subject,incoming[1].mailNotice,incoming[1].body,incoming[2].body],
    ['Large attachment','oversized','','Next letter']);
  let claim;
  const received = incoming[0];
  await resumed.send(received.email, 'Hola', id => { claim = id; },
    { subject:received.subject, mail_id:received.mailId, mail_refs:received.references });
  assert.equal(calls[1], '10:12');
  assert.deepEqual(calls[2], { from:'me@example.com', to:'ana@example.com', text:'Hola',
    subject:'Re: Quote', inReplyTo:'<latest@example.com>', references:['<first@example.com>','<latest@example.com>'], messageId:claim.slice(6) });
  assert.equal(JSON.parse(settings.get('email_cursor')).next,13);
  await resumed.stop();
  const brokenInbox = createEmail(adapters);
  t.after(() => brokenInbox.stop());
  failInbox = true;
  await brokenInbox.resume();
  for (let retry = 0; retry < 40 && brokenInbox.status().state !== 'error'; retry++) await delay(5);
  assert.equal(brokenInbox.status().state,'error');
  assert.equal(brokenInbox.status().outgoingReady,true);
  await brokenInbox.send(received.email,'Reply while IMAP is offline',() => {});
  assert.equal(calls.at(-1).text,'Reply while IMAP is offline');
  assert.equal(incoming.length,3);
});

async function testMailbox(t) {
  const dir = mkdtempSync(join(tmpdir(),'dialog-test-mailbox-'));
  const letters = [], outgoing = [];
  let mail;
  const state = { readError:false, sendError:null };
  const f = await fixture(t,{ createMail(hooks,store) {
    return mail = createEmail({ ...hooks, file:join(dir,'email.json'), getSetting:store.getSetting, setSetting:store.setSetting,
      imap: () => ({
        on() {}, async connect() {}, async logout() {},
        async mailboxOpen() { return { uidValidity:7n, uidNext:letters.length + 10 }; },
        async fetchAll(range) {
          const [start,end] = range.split(':').map(Number);
          return letters.map((letter,i) => ({ uid:i+10, size:letter.source?.length || 250 })).filter(row => row.uid >= start && row.uid <= end);
        },
        async fetchOne(uid,query) {
          if (state.readError) throw new Error('Temporary IMAP interruption');
          const letter = letters[Number(uid)-10];
          return { ...(query.headers && {headers:letter.headers}), ...(query.source && {source:letter.source}) };
        },
      }),
      smtp: () => ({
        async verify() {},
        async sendMail(options) {
          outgoing.push(options);
          if (state.sendError) throw state.sendError;
          return { accepted:[options.to] };
        },
      }),
    });
  } });
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  await f.call('/email/connect',{ address:'owner@example.com',password:'test-only',imapHost:'imap.example.com',smtpHost:'smtp.example.com' });
  return { ...f, letters, state, outgoing, poll:() => mail.resume(), mailStatus:mail.status };
}

test('mailbox continues after a broken email and saves a CID-only screenshot', async t => {
  const f = await testMailbox(t);
  const c = await f.call('/contacts',{ email:'ana@example.com',name:'Ana Email',right_lang:'ru' });
  const path = '/chats/' + c.id;
  const headers = (subject,id) => Buffer.from(
    `From: Ana <ana@example.com>\r\nSubject: ${subject}\r\nMessage-ID: <${id}@example.com>\r\n\r\n`);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jK1sAAAAASUVORK5CYII=','base64');
  const screenshot = Buffer.from([
    'From: Ana <ana@example.com>', 'Subject: Screenshot', 'Message-ID: <screen@example.com>',
    'MIME-Version: 1.0', 'Content-Type: multipart/related; boundary=screen-boundary', '',
    '--screen-boundary', 'Content-Type: text/html', '', '<img src="cid:screen@example.com">', '',
    '--screen-boundary', 'Content-Type: image/png; name="screen.png"', 'Content-Transfer-Encoding: base64',
    'Content-Disposition: inline; filename="screen.png"', 'Content-ID: <screen@example.com>', '',
    png.toString('base64'), '--screen-boundary--', '',
  ].join('\r\n'));
  f.letters.push({ headers:headers('Unreadable letter','broken') }, { source:screenshot },
    { source:Buffer.concat([headers('Next letter','next'),Buffer.from('Following message')]) });
  f.state.readError = true;
  await f.poll();
  assert.equal(f.mailStatus().state,'error');
  assert.equal(JSON.parse(f.store.getSetting('email_cursor')).next,10);
  assert.equal((await f.call(path)).messages.length,0);
  f.state.readError = false;
  await f.poll();
  assert.equal(f.mailStatus().state,'connected');
  assert.equal(JSON.parse(f.store.getSetting('email_cursor')).next,13);
  const { messages,files } = await f.call(path);
  assert.deepEqual(messages.map(row => row.subject),['Unreadable letter','Screenshot','Next letter']);
  assert.equal(messages[0].mail_notice,'unreadable');
  assert.equal(messages[0].right_text,'');
  assert.equal(messages[2].right_text,'Following message');
  assert.equal(files[0].name,'screen.png');
  assert.equal(messages[1].files[0].id,files[0].id);
  const image = await fetch(f.url + '/api' + path + '/files/' + files[0].id);
  assert.equal(image.status,200);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()),png);
  await f.poll();
  assert.equal((await f.call(path)).messages.length,3);
});

test('a refused email keeps the same draft and files; an ambiguous SMTP timeout must not be resent', async t => {
  const f = await testMailbox(t);
  const c = await f.call('/contacts',{ email:'ana@example.com' });
  const chat = '/chats/' + c.id, draftPath = '/contacts/' + c.id + '/draft';
  f.emailHooks.onMessage({ email:c.email, providerId:'email:test-original', mailId:'<original@example.com>', subject:'Quote', body:'Todo bien!' });
  const original = (await f.call(chat)).messages[0];
  const draft = await f.call(draftPath,{ text:'Привет', replyTo:original.id,
    attachments:[{ name:'quote.pdf', mime:'application/pdf', base64:pdf.toString('base64') }] });
  const base = '/drafts/' + draft.id;
  const prepared = await f.call(base + '/translate',{ revision:draft.revision });
  const revision = { revision:prepared.revision, checkRoute:true };
  for (const [code,responseCode,command] of [['EAUTH',535,'AUTH PLAIN'],['EMESSAGE',554,'DATA']]) {
    f.state.sendError = Object.assign(new Error('SMTP refusal'), { code,responseCode,command });
    const refusal = await f.call(base + '/send',revision,502);
    assert.equal(refusal.error,'Почтовый сервер не принял письмо. Черновик сохранён.');
    const view = await f.call(chat);
    const saved = view.messages.find(row => row.id === draft.id);
    assert.deepEqual([saved.state,saved.provider_id,saved.created,saved.revision,saved.left_text,saved.right_text,saved.reply_to],
      ['draft',null,draft.created,prepared.revision,'Привет','Hola',original.id]);
    assert.deepEqual(saved.files,draft.files);
    assert.equal(view.files.length,0);
  }
  assert.equal(f.outgoing.length,2);
  f.state.sendError = null;
  assert.equal((await f.call(base + '/send',revision)).state,'sent');
  assert.equal(f.outgoing.length,3);
  assert.equal(f.outgoing.at(-1).inReplyTo,'<original@example.com>');
  assert.deepEqual(f.outgoing.at(-1).attachments[0].content,pdf);
  const next = await f.call(draftPath,{ text:'Привет' });
  const translation = await f.call('/drafts/' + next.id + '/translate',{revision:next.revision});
  const send = '/drafts/' + next.id + '/send';
  f.state.sendError = Object.assign(new Error('Connection lost during DATA'), { code:'ESOCKET',command:'DATA' });
  assert.equal((await f.call(send,{revision:translation.revision})).state,'uncertain');
  await f.call(send,{revision:translation.revision},409);
  assert.equal(f.outgoing.length,4);
});

test('Chrome: a broken email shows a notice, and a refused reply stays in the composer after reload', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await testMailbox(t);
  const c = await f.call('/contacts',{ email:'ana@example.com',name:'Ana Email',right_lang:'ru' });
  f.letters.push({ headers:Buffer.from('From: Ana <ana@example.com>\r\nSubject: Quote\r\nMessage-ID: <broken@example.com>\r\n\r\n') });
  await f.poll();
  const browser = await chromium.launch({ channel:'chrome',headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const chat = page.locator('#chat');
  async function openChat() {
    await page.getByText('Ana Email',{exact:true}).first().click();
    await chat.getByText('Не удалось прочитать письмо. Открой оригинал в почте.',{exact:true}).waitFor();
  }
  await page.goto(f.url);
  await openChat();
  const text = chat.locator('#compose-text');
  const send = chat.getByRole('button',{ name:'Отправить',exact:true });
  const file = chat.locator('#compose-files').getByText('quote.pdf',{exact:true});
  await text.fill('Reply with attachment');
  await chat.locator('#files-input').setInputFiles({ name:'quote.pdf',mimeType:'application/pdf',buffer:pdf });
  await file.waitFor();
  f.state.sendError = Object.assign(new Error('Recipient refused'), { code:'EENVELOPE',responseCode:550,command:'RCPT TO' });
  await send.click();
  await chat.getByText('Почтовый сервер не принял письмо. Черновик сохранён.',{exact:true}).waitFor();
  assert.equal(await text.inputValue(),'Reply with attachment');
  assert.equal(await file.isVisible(),true);
  await page.reload();
  await openChat();
  assert.equal(await text.inputValue(),'Reply with attachment');
  await file.waitFor();
  assert.equal(f.outgoing.length,1);
  f.state.sendError = null;
  await send.click();
  await chat.getByRole('link',{ name:'quote.pdf',exact:true }).waitFor();
  assert.equal((await f.call('/chats/' + c.id)).messages.at(-1).state,'sent');
  assert.equal(f.outgoing.length,2);
});

test('manual merge keeps the earlier card, chosen name, both channels, unread status and file links', async t => {
  const f = await fixture(t);
  const wa = await f.call('/contacts', { number:inbound.number, name:'Ana WA', right_lang:'en' });
  const em = await f.call('/contacts', { email:'ana@example.com', name:'Ana Email', right_lang:'en' });
  const conflict = await f.call('/contacts', { email:'another@example.com', name:'Other' });
  const path = id => '/contacts/' + id, chats = id => '/chats/' + id;
  await f.call(path(wa.id), { lane:'active', channel_pin:'whatsapp' });
  for (const [id,changes] of [[em.id,{number:'+1 (202) 555-0101'}],[wa.id,{email:'ANA@example.com'}]]) {
    const { mergePair } = await f.call(path(id),changes,409);
    assert.deepEqual(mergePair.map(c => c.id),[wa.id,em.id]);
  }
  assert.equal((await f.call(chats(wa.id))).contact.email,null);
  assert.equal((await f.call(chats(em.id))).contact.number,null);
  f.hooks.onMessage({ ...inbound, body:'First WA message' });
  f.emailHooks.onMessage({ email:em.email, body:'Mail with file', providerId:'email-first',
    files:[{ name:'order.pdf', content:pdf }] });
  await delay(5);
  f.hooks.onMessage({ ...inbound, providerId:'last-wa', body:'Read all WA, not email' });
  const before = await f.call(chats(wa.id));
  await f.call(chats(wa.id)+'/read', { message:before.messages.at(-1).id });
  await f.call(path(em.id)+'/merge', { other:wa.id }, 400);
  await f.call(path(em.id)+'/merge', { other:wa.id, confirmed:true }, 400);
  await f.call(path(em.id)+'/merge', { other:conflict.id, nameFrom:em.id, confirmed:true }, 409);
  const draft = await f.call(path(wa.id)+'/draft', { text:'Do not discard me' });
  await f.call(path(em.id)+'/merge', { other:wa.id, nameFrom:em.id, confirmed:true }, 409);
  assert.equal((await f.call(chats(wa.id))).messages.find(m => m.id === draft.id).left_text,'Do not discard me');
  await f.call('/drafts/'+draft.id+'/delete', { revision:draft.revision });
  const source = await f.call(chats(em.id));
  const merged = await f.call(path(em.id)+'/merge', { other:wa.id, nameFrom:em.id, confirmed:true });
  assert.deepEqual(merged,{ id:wa.id, removed:em.id });
  await f.call(chats(em.id), undefined, 404);
  const { contact, messages, files } = await f.call(chats(wa.id));
  assert.deepEqual([contact.name,contact.number,contact.email,contact.lane,contact.channel,contact.left_lang],
    ['Ana Email',wa.number,em.email,'active','whatsapp','en']);
  assert.deepEqual(messages.map(m => [m.channel,m.seen]),[['whatsapp',1],['email',0],['whatsapp',1]]);
  assert.equal(messages[1].files[0].id,source.files[0].id);
  assert.equal(files[0].id,source.files[0].id);
  assert.deepEqual(Buffer.from(await (await fetch(f.url+'/api'+chats(wa.id)+'/files/'+files[0].id)).arrayBuffer()), pdf);
  assert.equal((await f.call('/board')).contacts.find(c => c.id===wa.id).unread,1);
  await f.call(chats(wa.id)+'/read', { message:messages[1].id });
  assert.equal((await f.call('/board')).contacts.find(c => c.id===wa.id).unread,0);
  f.emailHooks.onMessage({ email:em.email, body:'Same email routes here', providerId:'email-second' });
  assert.equal((await f.call(chats(wa.id))).messages.length,4);
});

test('a reply binds the original mail or WhatsApp message, without changing the default channel', async t => {
  const f = await fixture(t);
  const c = await f.call('/contacts', { number:inbound.number, email:'ana@example.com', right_lang:'en' });
  await f.call('/contacts/'+c.id, { channel_pin:'whatsapp' });
  await f.call('/email/connect',{ address:'owner@example.com' });
  await f.call('/whatsapp/connect',{});
  f.emailHooks.onMessage({ email:c.email, body:'First mail', subject:'Booking', mailId:'<one@example.com>',
    references:'<root@example.com>', providerId:'mail-one' });
  f.emailHooks.onMessage({ email:c.email, body:'Second mail', subject:'Payment', mailId:'<two@example.com>', providerId:'mail-two' });
  f.hooks.onMessage({ ...inbound, body:'Original WA message' });
  const { messages:[first,,wa] } = await f.call('/chats/'+c.id);
  const sendReply = async (message, text) => {
    const row = await f.call('/contacts/'+c.id+'/draft', { text,replyTo:message.id });
    assert.equal(row.channel,message.channel);
    assert.equal(row.reply_to,message.id);
    return f.call('/drafts/'+row.id+'/send',{ revision:row.revision,checkRoute:true });
  };
  await sendReply(first,'About the booking');
  const mail = f.mailed[0];
  const wire = replyOptions({ address:'owner@example.com' }, mail.address, mail.body, mail.thread, '<reply@example.com>');
  assert.equal(wire.subject,'Re: Booking');
  assert.equal(wire.inReplyTo,'<one@example.com>');
  assert.deepEqual(wire.references,['<root@example.com>','<one@example.com>']);
  await sendReply(wa,'WhatsApp reply');
  const sent = f.sent[0];
  assert.deepEqual(sent.thread,{ id:inbound.providerId, text:'Original WA message' });
  const delivered = [];
  const jid = '12025550101@s.whatsapp.net';
  await sendWhatsAppMessage({ user:{id:'12025550100@s.whatsapp.net'}, async sendMessage(...args) { delivered.push(args); } },
    jid, sent.body, [], () => {}, () => {}, sent.thread);
  assert.deepEqual(delivered[0][2].quoted,{ key:{ id:inbound.providerId,remoteJid:jid,fromMe:false },
    message:{conversation:'Original WA message'} });
  const other = await f.call('/contacts',{ email:'someone@example.com' });
  await f.call('/contacts/'+other.id+'/draft',{ text:'Wrong contact',replyTo:first.id }, 409);
  assert.equal((await f.call('/chats/'+c.id)).contact.channel,'whatsapp');
});

test('archive requires confirmation of the exact draft and prunes only unsent files', async t => {
  const f = await fixture(t);
  const c = await f.call('/contacts',{number:inbound.number});
  const url = '/contacts/'+c.id;
  const row = await f.call(url+'/draft',{text:'Черновик',attachments:[{name:'one.pdf',base64:pdf.toString('base64')}]});
  const outcome = 'cancelled';
  const {pendingDrafts} = await f.call(url+'/exit',{outcome});
  assert.equal(pendingDrafts[0].id,row.id);
  const edit = await f.call('/drafts/'+row.id+'/edit',{revision:row.revision,text:'Изменено'});
  await f.call(url+'/exit',{outcome,discard:pendingDrafts},409);
  assert.equal(f.store.draftAt(row.id,edit.revision).left_text,'Изменено');
  await f.call(url+'/exit',{outcome,discard:[{id:edit.id,revision:edit.revision}]});
  assert.equal((await f.call('/chats/'+c.id)).messages.length,0);
  assert.equal((await fetch(f.url+'/api/chats/'+c.id+'/files/'+row.files[0].id)).status,404);
});

test('Chrome: archive catches a just typed draft, Cancel keeps it and confirm removes it', {skip:!process.env.BROWSER_DRIVER}, async t => {
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  const c = await f.call('/contacts',{number:inbound.number,name:'Ana',right_lang:'ru'});
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  await page.locator('#chat-list').getByText('Ana',{exact:true}).click();
  await page.locator('#compose-text').fill('Нужно сохранить');
  await page.locator('#move').selectOption('completed');
  await page.locator('#discard-dialog button[value=cancel]').click();
  assert.equal(await page.locator('#compose-text').inputValue(),'Нужно сохранить');
  await page.locator('#move').selectOption('cancelled');
  await page.locator('#discard-action').click();
  await page.locator('#compose-text').waitFor({state:'hidden'});
  const chat = await f.call('/chats/'+c.id);
  assert.equal(chat.contact.closed,'cancelled');
  assert.equal(chat.messages.length,0);
});

test('archive is read-only, later inbound opens a new card, and deleting requires confirmation', async t => {
  const { call, hooks, waitForIncoming } = await fixture(t);
  const c = await call('/contacts', { number:inbound.number, name:'Ana' });
  const base = '/contacts/' + c.id;
  hooks.onMessage(inbound);
  await waitForIncoming();
  await call(base + '/exit', { outcome:'completed' });
  await call(base, { name:'No change' }, 409);
  await call(base + '/draft', { text:'No draft' }, 409);
  assert.equal((await call('/board')).contacts.length,0);
  assert.equal((await call('/board?view=archive&status=completed')).contacts[0].id,c.id);
  hooks.onMessage(inbound);
  assert.equal((await call('/board')).contacts.length,0);
  hooks.onMessage({ ...inbound, providerId:'later' });
  const next = (await call('/board')).contacts[0];
  assert.notEqual(next.id,c.id);
  assert.equal(next.name,'Ana');
  await call(`/contacts/${next.id}/exit`, { outcome:'cancelled' });
  assert.equal((await call('/board?view=archive&status=cancelled')).contacts[0].id,next.id);
  assert.equal((await call('/board?view=archive&status=closed')).contacts.length,2);
  await call(base + '/exit', { outcome:'delete' },400);
  assert.equal((await call(`/chats/${c.id}`)).messages.length,1);
  await call(base + '/exit', { outcome:'delete', confirmed:true });
  await call(`/chats/${c.id}`,undefined,404);
  assert.equal((await call('/board?view=archive')).contacts.length,1);
});

test('Codex device login exposes only the official short code and keeps computer sign-in isolated', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dialog-device-')), home = join(dir,'auth');
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  assert.equal(deviceCode('https://other.invalid/codex/device\nABCD-EFGH\n'), undefined);
  assert.equal(deviceCode('https://auth.openai.com/codex/device\nABCD-EFG'), undefined);
  let child, enabled = true, source = 'local';
  const login = createCodexTranslation({ cwd:dir, deviceHome:home, configured:() => enabled, authSource:() => source,
    setConfigured(value, route) { enabled = value; source = route; },
    async run(params) {
      assert.equal(params.home, home);
      return params.args[0] === 'login' ? 'Logged in using ChatGPT' : '{"translation":"Hola"}';
    },
    launch(_binary, args, options) {
      assert.ok(args.includes('--device-auth'));
      assert.ok(args.includes('cli_auth_credentials_store="keyring"'));
      assert.equal(options.env.CODEX_HOME,home);
      child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => child.emit('close', 1);
      return child;
    },
  });
  login.startDevice();
  child.stdout.write('Open https://auth.openai.com/codex/device\nEnter this one-time code\n  \x1b[34mABCD-');
  child.stdout.write('EFGH\x1b[0m\n');
  assert.deepEqual(login.authStatus(), { state:'pending', code:'ABCD-EFGH', source:'local' });
  login.cancelDevice();
  assert.deepEqual(login.authStatus(), { state:'idle', source:'local' });
  login.startDevice();
  child.emit('close',0);
  await delay(0);
  assert.deepEqual(login.authStatus(), { state:'idle', source:'device' });
  assert.equal(await login.translate('Привет','ru','es'), 'Hola');
});

test('last-message age follows the CRM minute, hour, and day thresholds', () => {
  const now = Date.parse('2026-12-07T03:01:35Z');
  const age = seconds => messageAge(now - seconds * 1000, now);
  assert.equal(age(59), 'только что');
  assert.match(age(60), /^1\s+мин\.?\s+назад$/);
  assert.match(age(3599), /^59\s+мин\.?\s+назад$/);
  assert.match(age(3600), /^1\s+ч\.?\s+назад$/);
  assert.match(age(90000), /^1\s+дн?\.?\s+назад$/);
});

test('Chrome: the card ages in place and the chat shows local dates and message times', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  const today = Date.parse('2026-12-07T03:01:35Z');
  let recorded = Date.parse('2026-12-04T17:15:00Z');
  const clock = t.mock.method(Date, 'now', () => recorded);
  let c;
  try {
    c = await f.call('/contacts', { number:inbound.number, name:'Ana' });
    f.hooks.onMessage({ ...inbound, providerId:'dec-four' });
    recorded = Date.parse('2026-12-07T02:59:00Z');
    f.hooks.onMessage({ ...inbound, providerId:'before-midnight' });
    recorded = Date.parse('2026-12-07T03:00:10Z');
    f.hooks.onMessage({ ...inbound, providerId:'after-midnight' });
    await f.waitForIncoming();
    await f.call('/whatsapp/connect', {});
    const draft = await f.call(`/contacts/${c.id}/draft`, { text:'Привет' });
    const translated = await f.call(`/drafts/${draft.id}/translate`, { revision:draft.revision });
    recorded = Date.parse('2026-12-07T03:01:13Z');
    await f.call(`/drafts/${draft.id}/send`, { revision:translated.revision });
    recorded = today;
    await f.call(`/contacts/${c.id}/draft`, { text:'Не отправлено' });
  } finally { clock.mock.restore(); }
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ timezoneId:'America/Argentina/Buenos_Aires' });
  await page.clock.install({ time:new Date(today) });
  await page.route('**/api/events', route => route.fulfill({ status:204 }));
  await page.goto(f.url);
  const age = page.locator('.card-time');
  await age.waitFor();
  assert.equal(await age.textContent(), 'только что');
  assert.equal(await age.getAttribute('datetime'), '2026-12-07T03:01:13.000Z');
  const currentNode = await age.elementHandle();
  await page.clock.fastForward(60_000);
  await age.getByText(/^1\s+мин\.?\s+назад$/).waitFor();
  assert.equal(await age.evaluate((node, original) => node === original, currentNode), true);
  await page.getByRole('button', { name:/Ana.*12025550101/ }).click();
  await page.locator('.chat-day').last().waitFor();
  assert.deepEqual(await page.locator('.chat-day time').allTextContents(), ['4 декабря', 'Вчера', 'Сегодня']);
  assert.deepEqual(await page.locator('.chat-language-pair').allTextContents(), ['Русский · Español']);
  assert.deepEqual(await page.locator('.message-time').allTextContents(), ['14:15','23:59','00:00','00:01']);
  await page.clock.fastForward(24 * 60 * 60_000);
  assert.deepEqual(await page.locator('.chat-day time').allTextContents(), ['4 декабря', '6 декабря', 'Вчера']);
});

test('Chrome: chat pages keep replies, old drafts, file links and the scroll anchor', {skip:!process.env.BROWSER_DRIVER},async t => {
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  const c = await f.call('/contacts',{number:inbound.number,name:'Ana',right_lang:'ru'});
  const path = '/chats/'+c.id;
  const add = i => f.store.inbound({...inbound,providerId:'page'+i,body:'Сообщение '+i,
    files:i === 0 ? [{name:'original.pdf',content:pdf}] : [],replyProviderId:i === 239 ? 'page0' : undefined});
  const first = add(0);
  f.store.draft(c.id,'Черновик',[],null,first.id);
  for (let i=1;i<240;i++) add(i);
  const last = f.store.chat(c.id).messages.at(-1);
  f.store.markRead(c.id,last.id);
  const pageOne = await f.call(path);
  assert.equal(pageOne.messages.length,101);
  assert.equal(pageOne.replies[0].id,first.id);
  assert.equal(pageOne.replies[0].files[0].name,'original.pdf');
  assert.equal(pageOne.messages[1].provider_id,'page140');
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(()=>browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  await page.locator('#chat-list').getByText('Ana',{exact:true}).click();
  const list = page.locator('#messages');
  await list.getByText('Сообщение 239',{exact:true}).waitFor();
  await list.locator('.message-reply-context').filter({hasText:'Сообщение 0'}).waitFor();
  assert.equal(await page.locator('#compose-text').inputValue(),'Черновик');
  assert.equal(await list.locator('[data-arrival]').count(),100);
  const y = await list.evaluate(node => { node.scrollTop=0; return node.querySelector('[data-arrival]').getBoundingClientRect().top; });
  await list.getByText('Сообщение 40',{exact:true}).waitFor();
  const anchored = await list.locator('[data-id="'+pageOne.messages[1].id+'"]').evaluate(node=>node.getBoundingClientRect().top);
  assert.ok(Math.abs(anchored-y)<2);
  await list.evaluate(node=>{node.scrollTop=0;});
  await list.getByText('original.pdf',{exact:true}).waitFor();
  assert.equal(await list.locator('[data-arrival]').count(),240);
});

test('chat pages begin with the first unread even when more than 100 are unread', async t => {
  const f = await fixture(t);
  const c = await f.call('/contacts',{number:inbound.number,right_lang:'ru'});
  for (let i=0;i<225;i++) {
    const row = f.store.inbound({...inbound,providerId:'page'+i});
    if (i===4) f.store.markRead(c.id,row.id);
  }
  const path = '/chats/'+c.id;
  const first = await f.call(path);
  assert.equal(first.messages[0].provider_id,'page5');
  assert.ok(first.newer && first.older);
  const next = await f.call(path+'?after='+first.messages.at(-1).id);
  const last = await f.call(path+'?after='+next.messages.at(-1).id);
  assert.equal(last.newer,false);
  assert.deepEqual([...first.messages,...next.messages,...last.messages].map(row=>row.provider_id),
    Array.from({length:220},(_,i)=>'page'+(i+5)));
});

test('Chrome: open at the first unread message and keep unseen messages unread', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  const c = await f.call('/contacts', { number:inbound.number, name:'Ana' });
  const path = `/chats/${c.id}`;
  const add = providerId => f.hooks.onMessage({ ...inbound, providerId, body:`${providerId}\nOtra línea.\nY otra más.\nFin.` });
  for (let i = 0; i < 12; i++) add(`old-${i}`);
  const old = (await f.call(path)).messages.at(-1);
  await f.call(path + '/read', { message:old.id });
  for (let i = 0; i < 15; i++) add(`unread-${i}`);
  await f.waitForIncoming();
  const first = (await f.call(path)).messages.find(row => row.provider_id === 'unread-0');
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:920, height:620 } });
  await page.goto(f.url);
  await page.locator('#layout-columns').click();
  const card = page.getByRole('button', { name:/Ana.*12025550101/ });
  const badge = page.locator('.contact-card .unread-count');
  await badge.getByText('15', { exact:true }).waitFor();
  await card.click();
  const divider = page.getByRole('heading', { name:'Непрочитанные' });
  await divider.waitFor();
  const position = await divider.evaluate(node => {
    const top = node.getBoundingClientRect().top;
    const viewport = document.querySelector('#messages').getBoundingClientRect();
    return { visible:top >= viewport.top && top < viewport.top + 30,
      first:node.nextElementSibling.dataset.id, focused:node === document.activeElement };
  });
  assert.deepEqual(position, { visible:true, first:first.id, focused:true });
  await page.waitForFunction(() => {
    const unread = Number(document.querySelector('.contact-card .unread-count')?.textContent);
    return unread > 0 && unread < 15;
  });
  const remaining = Number(await badge.textContent());
  const list = page.locator('#messages');
  const previousTop = await list.evaluate(node => node.scrollTop);
  add('arrived-while-reading');
  await badge.getByText(String(remaining + 1), { exact:true }).waitFor();
  assert.equal(await list.evaluate(node => node.scrollTop), previousTop);
  await list.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await badge.waitFor({ state:'detached' });
  assert.equal(await divider.count(), 1);
  await page.getByRole('button', { name:'Закрыть переписку' }).click();
  await card.click();
  await list.getByText(/arrived-while-reading/).waitFor();
  assert.equal(await divider.count(), 0);
  add('arrived-at-bottom');
  await list.getByText(/arrived-at-bottom/).waitFor();
  assert.ok(await list.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight) <= 1);
});

test('Chrome: list is the default, shows unread, and preserves the chosen layout across reloads', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  const older = await f.call('/contacts', { number:inbound.number, name:'Ana', right_lang:'en' });
  const newer = await f.call('/contacts', { email:'bia@example.com', name:'Bia', right_lang:'en' });
  const archived = await f.call('/contacts', { email:'done@example.com', name:'Carla' });
  f.hooks.onMessage({ ...inbound, body:'First message from Ana.' });
  await delay(5);
  f.emailHooks.onMessage({ email:newer.email, body:'First message from Bia.', providerId:'one' });
  f.emailHooks.onMessage({ email:newer.email, body:'Second message from Bia.', providerId:'two' });
  await f.call('/contacts/'+archived.id+'/exit', { outcome:'completed' });
  await f.call('/contacts', { email:'empty@example.com', name:'No messages' });
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:390,height:740 } });
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  const view = page.getByRole('group',{ name:'Вид переписок' });
  const columns = view.getByRole('button',{ name:'Колонки',exact:true });
  const list = view.getByRole('button',{ name:'Список',exact:true });
  assert.equal(await list.getAttribute('aria-pressed'),'true');
  assert.equal(await columns.getAttribute('aria-pressed'),'false');
  const cards = page.locator('#chat-list .chat-list-row');
  const names = () => cards.locator('b').allTextContents();
  const bia = cards.filter({ hasText:'Second message from Bia.' });
  await bia.getByText('2',{ exact:true }).waitFor();
  const email = bia.locator('.contact-endpoint');
  assert.equal(await email.getByRole('img',{ name:'Почта' }).getAttribute('title'),'Почта');
  assert.equal(await email.textContent(),newer.email);
  assert.deepEqual(await names(), ['Bia','Ana','No messages']);
  assert.equal(await cards.filter({ hasText:'No messages' }).locator('.chat-list-preview').count(),0);
  assert.equal(await page.locator('#board').isVisible(),false);
  assert.equal(await page.locator('.lane-add').first().isVisible(),false);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),390);
  await f.call('/contacts/'+older.id+'/draft', { text:'Unsent draft' });
  await f.call('/contacts/'+older.id, { lane:'active' });
  const ana = cards.filter({ hasText:'First message from Ana.' });
  await ana.getByText('В работе',{ exact:true }).waitFor();
  const endpoint = ana.locator('.contact-endpoint');
  assert.equal(await endpoint.getByRole('img',{ name:'WhatsApp' }).getAttribute('title'),'WhatsApp');
  assert.equal(await endpoint.textContent(),inbound.number);
  assert.deepEqual(await names(), ['Bia','Ana','No messages']);
  await ana.focus();
  f.hooks.onExternalMessage({ ...inbound, body:'Fresh reply from phone.', providerId:'phone-latest' });
  const phone = cards.filter({ hasText:'Fresh reply from phone.' });
  await phone.waitFor();
  assert.deepEqual(await names(), ['Ana','Bia','No messages']);
  assert.equal(await phone.evaluate(row => row === document.activeElement),true);
  await page.reload();
  await phone.waitFor();
  assert.equal(await list.getAttribute('aria-pressed'),'true');
  const search = page.getByRole('searchbox',{ name:'Найти контакт или сообщение' });
  await search.fill('Bia');
  await phone.waitFor({ state:'detached' });
  assert.deepEqual(await names(), ['Bia']);
  await search.fill('');
  await phone.waitFor();
  await bia.click();
  await page.getByRole('heading',{ name:'Непрочитанные' }).waitFor();
  await bia.locator('.unread-count').waitFor({ state:'detached' });
  await page.getByRole('button',{ name:'Закрыть переписку' }).click();
  await page.getByRole('button',{ name:'Архив' }).click();
  await page.locator('#chat').waitFor({ state:'hidden' });
  await page.locator('#archive-status').selectOption('completed');
  await page.locator('#archive-rows').getByRole('button',{ name:'Carla' }).waitFor();
  assert.equal(await view.isVisible(),false);
  await page.getByRole('button',{ name:'Чаты',exact:true }).click();
  await phone.waitFor();
  assert.equal(await list.getAttribute('aria-pressed'),'true');
  await columns.click();
  await page.reload();
  await page.locator('#board').getByText('В работе',{ exact:true }).waitFor();
  assert.equal(await columns.getAttribute('aria-pressed'),'true');
  await page.locator('.lane-add').first().waitFor();
  await list.click();
  await page.reload();
  await phone.waitFor();
  assert.equal(await list.getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('.lane-add').first().isVisible(),false);
});

test('Chrome: keep read-but-unanswered chats, merge explicitly, and reply to an older email', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  const a = await f.call('/contacts', { number:inbound.number, name:'Ana WhatsApp', right_lang:'en' });
  const b = await f.call('/contacts', { email:'ana@example.com', name:'Ana Email', right_lang:'en' });
  await f.call('/contacts', { email:'other@example.com', name:'No answer needed' });
  await f.call('/contacts/'+a.id, { channel_pin:'whatsapp' });
  await f.call('/email/connect', { address:'owner@example.com' });
  f.hooks.onMessage({ ...inbound, body:'Contact over WhatsApp' });
  f.emailHooks.onMessage({ email:b.email, body:'Can you check my booking?', subject:'Booking', mailId:'<booking@example.com>', providerId:'one' });
  f.emailHooks.onMessage({ email:b.email, body:'Can you check my payment?', subject:'Payment', mailId:'<payment@example.com>', providerId:'two' });
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1200,height:820 } });
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  await page.getByRole('button',{ name:'Список',exact:true }).click();
  const list = page.locator('#chat-list');
  await list.getByText('No answer needed',{ exact:true }).waitFor();
  const row = list.getByRole('button',{ name:/Ana Email/ });
  await row.click();
  const chat = page.locator('#chat');
  await chat.getByText('Payment',{ exact:true }).waitFor();
  await row.locator('.unread-count').waitFor({ state:'detached' });
  assert.equal(await row.getAttribute('data-tone'),'in');
  await chat.getByRole('button',{ name:'Тот же человек' }).click();
  const dialog = page.getByRole('dialog',{ name:'Тот же человек' });
  await dialog.getByRole('searchbox',{ name:'Найти вторую карточку' }).fill('555 0101');
  await dialog.getByLabel('Вторая карточка').selectOption(a.id);
  await dialog.getByRole('radio',{ name:'Ana Email' }).check();
  await dialog.getByRole('button',{ name:'Объединить карточки' }).click();
  await dialog.waitFor({ state:'hidden' });
  await chat.getByText('Contact over WhatsApp',{ exact:true }).waitFor();
  assert.equal((await f.call('/chats/'+a.id)).contact.name,'Ana Email');
  const booking = chat.locator('.message-row').filter({ has:page.getByText('Booking',{ exact:true }) });
  await booking.getByRole('button',{ name:'Ответить',exact:true }).click();
  await chat.locator('#compose-reply').getByText('Booking',{ exact:true }).waitFor();
  assert.equal(await chat.locator('#chat-channel').inputValue(),'email');
  assert.equal(await chat.locator('#chat-channel').isDisabled(),true);
  await chat.getByRole('button',{ name:'Снять ответ на сообщение' }).click();
  assert.equal(await chat.locator('#chat-channel').inputValue(),'whatsapp');
  await booking.getByRole('button',{ name:'Ответить',exact:true }).click();
  await chat.locator('#compose-text').fill('The booking is confirmed.');
  await chat.getByRole('button',{ name:'Отправить',exact:true }).click();
  await chat.getByText('Ответ на: Booking',{ exact:true }).waitFor();
  await list.locator('.chat-list-row[data-tone="out"]').filter({hasText:'Ana Email'}).waitFor();
  assert.equal(f.mailed[0].thread.mail_id,'<booking@example.com>');
  assert.equal(f.sent.length,0);
  assert.equal(await list.getByText('No answer needed',{exact:true}).isVisible(),true);
});

test('Chrome: list docks the chat, preserves drafts across rows, and turns stale chats gold at 48 hours', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  const ana = await f.call('/contacts', { number:inbound.number, name:'Ana', right_lang:'en' });
  const bia = await f.call('/contacts', { number:'+12025550103', name:'Bia', right_lang:'en' });
  f.hooks.onMessage({ ...inbound, body:'Incoming from Ana.' });
  const last = (await f.call('/chats/'+ana.id)).messages[0].created;
  await delay(20);
  f.hooks.onExternalMessage({ number:bia.number, providerId:'phone-bia', body:'My reply to Bia.' });
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1905,height:780 } });
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(new Date(last + 48*60*60*1000 - 1));
  await page.goto(f.url);
  await page.getByRole('button',{ name:'Список',exact:true }).click();
  const list = page.locator('#chat-list');
  const row = name => list.getByRole('button',{ name:new RegExp(name) });
  const tone = element => element.evaluate(row => getComputedStyle(row).borderInlineStartColor);
  assert.equal(await tone(row('Ana')),'rgb(255, 154, 170)');
  assert.equal(await tone(row('Bia')),'rgb(101, 205, 166)');
  await page.clock.setFixedTime(new Date(last + 48*60*60*1000));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await row('Ana').getByText(/Без движения/).waitFor();
  assert.equal(await tone(row('Ana')),'rgb(231, 189, 118)');
  assert.equal(await tone(row('Bia')),'rgb(101, 205, 166)');
  const chat = page.locator('#chat');
  const closedRow = await row('Ana').boundingBox();
  const fill = item => item.evaluate(el => getComputedStyle(el).backgroundColor);
  await row('Ana').click();
  await chat.getByText('Incoming from Ana.',{ exact:true }).waitFor();
  assert.equal(await chat.evaluate(node => node.open && !node.matches(':modal') && node.parentElement.id === 'chat-dock'),true);
  const selectedFill = await fill(row('Ana'));
  assert.equal(selectedFill,'rgb(16, 25, 39)');
  const sidebar = page.locator('.chat-list-sidebar');
  assert.equal(await fill(sidebar),'rgb(8, 14, 23)');
  assert.match(await row('Ana').evaluate(el => getComputedStyle(el).boxShadow),/rgb\(133, 194, 175\).*inset/);
  for (const panel of [chat,chat.locator('.chat-head')]) {
    assert.equal(await fill(panel),selectedFill);
  }
  const endBorder = item => item.evaluate(el => getComputedStyle(el).borderInlineEndWidth);
  assert.equal(await endBorder(row('Ana')),'0px');
  assert.equal(await endBorder(row('Bia')),'1px');
  assert.ok((await row('Ana').boundingBox()).height >= closedRow.height + 6);
  assert.equal(await page.locator('#chat-dock').evaluate(el => getComputedStyle(el).borderInlineStartColor),'rgba(0, 0, 0, 0)');
  assert.equal(await chat.getByRole('button',{ name:'Закрыть переписку' }).isVisible(),false);
  const history = chat.locator('#messages');
  const surface = panel => chat.locator(panel).evaluate(el => {
    const { backgroundColor, backgroundImage, backgroundSize } = getComputedStyle(el);
    return { backgroundColor, backgroundImage, backgroundSize };
  });
  const historySurface = await surface('.chat-history');
  assert.equal(historySurface.backgroundColor,'rgb(11, 18, 30)');
  assert.equal(historySurface.backgroundSize,'1px 100%, auto');
  assert.ok(historySurface.backgroundImage.includes(`${selectedFill} 50%`));
  assert.match(historySurface.backgroundImage,/50%, (?:rgba\(0, 0, 0, 0\)|transparent) 50%\)$/);
  assert.deepEqual(await surface('.compose'),historySurface);
  const [historyBox,lastRow] = await Promise.all([history.boundingBox(),history.locator(':scope > :last-child').boundingBox()]);
  assert.ok(Math.abs(historyBox.y + historyBox.height - lastRow.y - lastRow.height) <= 1);
  assert.ok(lastRow.y - historyBox.y > 100);
  const nameInput = chat.getByRole('textbox',{ name:'Имя контакта' });
  assert.equal(await nameInput.evaluate(el => getComputedStyle(el).borderColor),'rgba(0, 0, 0, 0)');
  await chat.locator('.contact-pencil').click();
  assert.equal(await nameInput.evaluate(el => el === document.activeElement),true);
  await nameInput.fill('Ana Silva');
  await nameInput.press('Enter');
  await row('Ana Silva').waitFor();
  const [listBox, chatBox, splitBox] = await Promise.all([list.boundingBox(), chat.boundingBox(), page.locator('#list-view').boundingBox()]);
  assert.ok(chatBox.x >= listBox.x + listBox.width);
  assert.ok(chatBox.width <= 1100);
  assert.ok(Math.abs(splitBox.x * 2 + splitBox.width - 1905) <= 2);
  assert.equal(780 - Math.round(splitBox.y + splitBox.height),12);
  assert.equal(await row('Ana').getAttribute('aria-current'),'true');
  await chat.locator('#compose-text').fill('Draft for Ana');
  await row('Bia').click();
  await chat.getByText('My reply to Bia.',{ exact:true }).waitFor();
  assert.equal(await chat.locator('#compose-text').inputValue(),'');
  assert.equal(await row('Bia').getAttribute('aria-current'),'true');
  assert.equal(await fill(row('Bia')),selectedFill);
  assert.notEqual(await fill(row('Ana')),selectedFill);
  assert.equal(await endBorder(row('Bia')),'0px');
  assert.equal(await endBorder(row('Ana')),'1px');
  await row('Ana').click();
  await chat.getByText('Incoming from Ana.',{ exact:true }).waitFor();
  assert.equal(await chat.locator('#compose-text').inputValue(),'Draft for Ana');
  await page.setViewportSize({ width:390,height:740 });
  assert.equal(await list.isVisible(),false);
  assert.equal(await page.locator('.toolbar').isVisible(),false);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),390);
  assert.equal(Math.round((await chat.boundingBox()).height),740);
  assert.equal(await chat.locator('.chat-head').evaluate(el => el.scrollWidth <= el.clientWidth),true);
  await chat.getByRole('button',{ name:'Закрыть переписку' }).click();
  await list.waitFor();
  assert.equal(await fill(sidebar),'rgb(8, 14, 23)');
  assert.equal(await sidebar.evaluate(el => getComputedStyle(el).borderBottomRightRadius),'8px');
  assert.equal(await row('Ana').evaluate(node => node === document.activeElement),true);
  await page.setViewportSize({ width:1080,height:510 });
  await row('Ana').click();
  await chat.getByText('Incoming from Ana.',{ exact:true }).waitFor();
  const resized = await page.locator('#list-view').boundingBox();
  assert.equal(510 - Math.round(resized.y + resized.height),12);
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight),510);
  await page.getByRole('button',{ name:'Колонки',exact:true }).click();
  await chat.waitFor({ state:'hidden' });
  await page.locator('#board').getByRole('button',{ name:/Ana/ }).click();
  await chat.getByText('Incoming from Ana.',{ exact:true }).waitFor();
  assert.equal(await chat.evaluate(node => node.matches(':modal')),true);
  await chat.getByRole('button',{ name:'Закрыть переписку' }).click();
  await page.getByRole('button',{ name:'Архив' }).click();
  await page.locator('#archive-rows').getByRole('button',{ name:'Ana' }).click();
  await chat.getByText('Incoming from Ana.',{ exact:true }).waitFor();
  assert.equal(await chat.evaluate(node => node.matches(':modal')),true);
  assert.equal(f.sent.length,0);
});

test('Chrome: original and translation align line by line in equally sized boxes', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t,{ translateRequest:({ message }) => JSON.stringify({ translation:
    message.replace('Привет','Hola').replace('Как дела?','¿Cómo estás?').replace('До встречи!','¡Hasta luego!'),
  }) });
  await f.call('/contacts',{ name:'Ana', number:inbound.number });
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1280,height:800 } });
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  const contact = container => page.locator(container).getByRole('button',{ name:/Ana/ });
  await page.locator('#layout-columns').click();
  assert.equal(await contact('#board').getByRole('img',{ name:'WhatsApp' }).getAttribute('src'),'/icons/whatsapp.svg');
  await contact('#board').click();
  const chat = page.locator('#chat');
  const composer = chat.locator('#composer'), preview = chat.locator('#compose-preview');
  const input = chat.locator('#compose-text'), arrow = chat.locator('#create-draft');
  const myLanguage = chat.getByRole('combobox',{ name:'Язык А · мой',exact:true });
  const theirLanguage = chat.getByRole('combobox',{ name:'Язык Б · собеседник',exact:true });
  await theirLanguage.waitFor();
  assert.equal(await preview.isVisible(),false);
  const assertColumns = async expected => {
    const translation = preview.locator('#compose-translation');
    const status = preview.getByRole('status');
    await waitForTranslation(page,expected);
    await status.getByText('Готово к отправке',{ exact:true }).waitFor();
    const [left,right,header,messages] = await Promise.all([
      composer.boundingBox(),preview.boundingBox(),chat.locator('.chat-head').boundingBox(),
      chat.locator('#messages').boundingBox(),
    ]);
    assert.ok(left.x + left.width <= right.x);
    const close = (a,b) => assert.ok(Math.abs(a - b) <= 1, `${a} ≠ ${b}`);
    close(left.y,right.y);
    close(left.width,right.width);
    close(left.height,right.height);
    const [mySelect,theirSelect] = await Promise.all([myLanguage.boundingBox(),theirLanguage.boundingBox()]);
    close(messages.y,header.y + header.height);
    const centerX = box => box.x + box.width / 2;
    const centerY = box => box.y + box.height / 2;
    close(centerX(mySelect),centerX(left));
    close(centerX(theirSelect),centerX(right));
    close(centerY(mySelect),centerY(theirSelect));
    assert.ok(mySelect.y >= left.y && mySelect.y + mySelect.height <= left.y + left.height);
    const background = locator => locator.evaluate(el => getComputedStyle(el).backgroundColor);
    assert.equal(await background(myLanguage),'rgb(24, 47, 58)');
    assert.equal(await background(theirLanguage),'rgb(24, 49, 46)');
    const [sourceBox,translationBox,statusBox] = await Promise.all([input.boundingBox(),translation.boundingBox(),status.boundingBox()]);
    close(sourceBox.y,translationBox.y);
    close(sourceBox.height,translationBox.height);
    assert.ok(statusBox.y >= translationBox.y + translationBox.height);
    const textStyle = locator => locator.evaluate(el => {
      const { fontFamily, fontSize, lineHeight } = getComputedStyle(el);
      return { fontFamily, fontSize, lineHeight };
    });
    assert.deepEqual(await textStyle(input),await textStyle(translation));
    const tools = await Promise.all(['#compose-attach','#compose-emoji','#compose-mic','#create-draft']
      .map(id => composer.locator(id).boundingBox()));
    for (const [i, tool] of tools.entries()) {
      assert.ok(tool.x >= left.x && tool.x + tool.width <= left.x + left.width);
      assert.ok(Math.abs(tool.y - tools[0].y) <= 1);
      if (i) assert.ok(tools[i - 1].x < tool.x);
    }
    if (messages.width >= 700) {
      close(centerY(mySelect),centerY(tools[0]));
      assert.ok(statusBox.x + statusBox.width <= theirSelect.x + 1);
    } else {
      assert.ok(mySelect.y >= tools[0].y + tools[0].height);
      assert.ok(theirSelect.y >= statusBox.y + statusBox.height);
    }
  };
  await input.fill('Привет');
  await arrow.click();
  await assertColumns('Hola');
  await arrow.hover();
  const hint = composer.getByRole('tooltip').filter({ hasText:'Отправить сообщение' });
  await hint.waitFor();
  const hintBox = await hint.boundingBox();
  assert.ok(hintBox.y + hintBox.height <= (await myLanguage.boundingBox()).y);
  const number = chat.locator('#chat-number');
  assert.equal(await number.getByRole('img',{ name:'WhatsApp' }).getAttribute('title'),'WhatsApp');
  assert.equal(await number.textContent(),inbound.number);
  assert.equal(await chat.locator('#chat-channel').isVisible(),false);
  const fileToggle = chat.locator('#files-summary');
  assert.equal(await fileToggle.getAttribute('title'),'Файлы переписки');
  assert.equal(await fileToggle.locator('#files-count').textContent(),'0');
  const merge = chat.getByRole('button',{ name:'Тот же человек' });
  const addEmail = chat.getByRole('button',{ name:'Добавить адрес почты',exact:true });
  assert.equal(await merge.getAttribute('title'),'Объединить карточки одного человека');
  assert.equal(await addEmail.getAttribute('title'),'Добавить адрес почты');
  assert.equal(await addEmail.locator('img').getAttribute('src'),'/icons/email.svg');
  const top = (await fileToggle.boundingBox()).y;
  for (const control of [merge,addEmail]) {
    assert.ok(Math.abs((await control.boundingBox()).y - top) <= 1);
  }
  const messageTop = (await chat.locator('#messages').boundingBox()).y;
  await fileToggle.press('Enter');
  const fileList = chat.getByText('Файлов пока нет.',{ exact:true });
  await fileList.waitFor();
  assert.equal((await chat.locator('#messages').boundingBox()).y,messageTop);
  await page.keyboard.press('Escape');
  await fileList.waitFor({ state:'hidden' });
  assert.equal(await fileToggle.evaluate(el => el === document.activeElement),true);
  await input.fill('Привет.\nКак дела?\nДо встречи!');
  await arrow.click();
  const multiline = 'Hola.\n¿Cómo estás?\n¡Hasta luego!';
  await assertColumns(multiline);
  await chat.getByRole('button',{ name:'Закрыть переписку' }).click();
  await page.getByRole('button',{ name:'Список',exact:true }).click();
  await contact('#chat-list').click();
  await assertColumns(multiline);
  await page.setViewportSize({ width:390,height:740 });
  await assertColumns(multiline);
  await input.fill('');
  await preview.waitFor({ state:'hidden' });
  assert.equal(await theirLanguage.isVisible(),true);
  assert.equal(f.sent.length,0);
});

test('Chrome: Enter acts like the arrow, never sends on repeat, and Shift+Enter adds a line', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const liveCodex = process.env.DIALOG_TEST_LIVE_CODEX === '1';
  const { url, sent, hooks } = await fixture(t, { liveCodex });
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1280, height:830 } });
  page.setDefaultTimeout(50000);
  await page.goto(url);
  await page.locator('#layout-columns').click();
  await page.getByRole('button', { name:'Настройки' }).click();
  await page.getByText('Через установленный Codex', { exact:true }).click();
  await page.getByRole('button', { name:'Отключить перевод' }).click();
  assert.equal(await page.locator('#translation-connect').isDisabled(),true);
  assert.equal(await page.locator('#translation-device').isDisabled(),true);
  await page.locator('#codex-share').check();
  assert.equal(await page.locator('#translation-device').isEnabled(),true);
  await page.getByRole('button', { name:'Использовать вход Codex на компьютере' }).click();
  await page.getByText('Codex использует вход на этом компьютере', { exact:true }).waitFor();
  await page.getByRole('button', { name:'Подключить WhatsApp' }).click();
  await page.getByText('Подключён · +12025550100').waitFor();
  await page.getByRole('button', { name:'Закрыть настройки' }).click();
  await page.getByRole('button', { name:'Новый чат',exact:true }).click();
  await page.getByRole('textbox', { name:'Имя' }).fill('Ana');
  await page.getByRole('textbox', { name:'Номер WhatsApp' }).fill(inbound.number);
  await page.locator('#contact-language').selectOption('es');
  await page.getByRole('button', { name:'Открыть чат' }).click();
  const composer = page.locator('#compose-text');
  const arrow = page.locator('#create-draft');
  const preview = page.locator('#compose-translation');
  await composer.fill('Привет');
  await page.keyboard.down('Enter');
  await page.locator('#create-draft[data-ready]').waitFor();
  if (liveCodex) assert.match(await preview.inputValue(),/hola/i);
  else assert.equal(await preview.inputValue(),'Hola');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await composer.dispatchEvent('keydown',{ key:'Enter', isComposing:true });
  assert.equal(await arrow.isDisabled(),false);
  assert.equal(await composer.inputValue(), 'Привет');
  assert.equal(await page.locator('#messages .message-row').count(), 0);
  assert.equal(sent.length,0);
  await preview.fill('Este texto no se envía.');
  await composer.press('Shift+Enter');
  assert.equal(await composer.inputValue(), 'Привет\n');
  assert.equal(await arrow.getAttribute('data-ready'), null);
  assert.ok(await preview.getAttribute('readonly') !== null);
  await composer.fill('Привет ');
  assert.equal(await arrow.getAttribute('data-ready'), null);
  await composer.fill('Привет');
  assert.equal(await arrow.getAttribute('data-ready'), null);
  await composer.fill('Привет, как дела?');
  await arrow.click();
  await page.locator('#create-draft[data-ready]').waitFor();
  const previewText = await preview.inputValue();
  if (liveCodex) assert.match(previewText, /hola.*c[oó]mo/i);
  else assert.equal(previewText, 'Hola, ¿cómo estás?');
  assert.equal(sent.length, 0);
  await composer.press('Enter');
  const firstReceipt = page.getByRole('img',{ name:'Отправлено',exact:true });
  await firstReceipt.waitFor();
  assert.equal(await firstReceipt.locator('span').count(),1);
  const firstPair = page.locator('.chat-language-pair');
  await firstPair.waitFor();
  assert.equal(await firstPair.textContent(),'Русский · Español');
  assert.equal(await firstPair.evaluate(el => !!el.parentElement.previousElementSibling.querySelector('time')),true);
  assert.equal(await firstPair.evaluate(el => el.parentElement.nextElementSibling.dataset.direction),'out');
  hooks.onReceipt('out-0','delivered');
  const delivered = page.getByRole('img',{ name:'Доставлено',exact:true });
  await delivered.waitFor();
  assert.equal(await delivered.locator('span').count(),2);
  hooks.onReceipt('out-0','read');
  const read = page.getByRole('img',{ name:'Прочитано',exact:true });
  await read.waitFor();
  assert.equal(await read.locator('span').count(),2);
  hooks.onReceipt('out-0','sent');
  assert.equal(await read.getAttribute('data-state'),'read');
  assert.equal(await composer.inputValue(), '');
  assert.equal(await page.locator('#compose-preview').isVisible(), false);
  hooks.onMessage(inbound);
  const transcript = page.locator('#messages');
  const incomingTranslation = transcript.locator('[data-direction="in"] .message-side:first-child .message-text').getByText(
    liveCodex ? /вс[её].*(хорошо|порядке)/i : 'Всё хорошо!', { exact:!liveCodex });
  await incomingTranslation.waitFor();
  const source = await transcript.getByText('Todo bien!', { exact:true }).boundingBox();
  const translated = await incomingTranslation.boundingBox();
  assert.ok(source.x > translated.x && Math.abs(source.y - translated.y) < 1);
  await page.setViewportSize({ width:390,height:740 });
  const sides = await page.locator('[data-direction="in"] .message-side').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().x));
  assert.ok(sides[1] > sides[0]);
  await page.getByRole('button', { name:'Закрыть переписку' }).click();
  await page.setViewportSize({ width:1280,height:830 });
  const card = page.getByRole('button', { name:/Ana.*12025550101/ });
  await card.dragTo(page.locator('.lane').nth(1).getByText('Переписок пока нет'));
  await page.locator('.lane').nth(1).getByRole('button', { name:/Ana.*12025550101/ }).waitFor();
  await page.getByRole('searchbox').fill('TODO BIEN');
  await card.waitFor();
  await page.getByRole('searchbox').fill('несуществующая фраза');
  await page.getByText('Нет совпадений').first().waitFor();
  assert.deepEqual(sent,[{ number:inbound.number, body:previewText }]);
});

test('Chrome: language markers track the current pair and keep the pair used by older messages', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  await f.call('/contacts',{ number:inbound.number, name:'Ana' });
  const browser = await chromium.launch({ channel:'chrome',headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  const open = () => page.locator('#chat-list').getByRole('button',{ name:/Ana.*12025550101/ }).click();
  await open();
  const transcript = page.locator('#messages');
  await page.locator('#chat-number').getByText(inbound.number,{ exact:true }).waitFor();
  assert.equal(await transcript.textContent(),'');
  const marks = transcript.locator('.chat-language-pair');
  assert.equal(await marks.count(),0);
  f.hooks.onMessage(inbound);
  await marks.getByText('Русский · Español',{ exact:true }).waitFor();
  await page.locator('#right-lang').selectOption('pt');
  const portuguese = marks.getByText('Русский · Português',{ exact:true });
  await portuguese.waitFor();
  assert.equal(await portuguese.evaluate(el => el.parentElement === el.parentElement.parentElement.lastElementChild),true);
  f.hooks.onMessage({ ...inbound, providerId:'pt-1', body:'Olá, tudo bem?' });
  const newMessage = transcript.locator('.message-row').filter({ hasText:'Olá, tudo bem?' });
  await newMessage.waitFor();
  assert.equal(await newMessage.evaluate(el => el.previousElementSibling.textContent),'Русский · Português');
  assert.equal(await transcript.locator('.bubble > small:not(.message-time)').count(),0);
  await page.reload();
  await open();
  await newMessage.waitFor();
  assert.deepEqual(await marks.allTextContents(),['Русский · Español','Русский · Português']);
});

test('Chrome: smileys insert at the cursor in both chat views without sending', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  await f.call('/contacts', { email:'ana@example.com', name:'Ana', right_lang:'en' });
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1100,height:800 } });
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  await page.locator('#layout-columns').click();
  await page.locator('#board').getByRole('button',{ name:/Ana/ }).click();
  const chat = page.locator('#chat');
  const box = chat.locator('#compose-text');
  await box.fill('Hi there!');
  await box.evaluate(node => node.setSelectionRange(3,8));
  const toggle = chat.getByRole('button',{ name:'Добавить смайлик' });
  const picker = chat.getByRole('group',{ name:'Смайлики' });
  await toggle.click();
  assert.equal(await picker.getByRole('button').count(),24);
  await picker.getByRole('button',{ name:'Лёгкая улыбка' }).click();
  await picker.getByRole('button',{ name:'Палец вверх' }).click();
  assert.equal(await box.inputValue(),'Hi 🙂👍!');
  await page.keyboard.press('Escape');
  await picker.waitFor({ state:'hidden' });
  assert.equal(await chat.isVisible(),true);
  await chat.getByRole('button',{ name:'Закрыть переписку' }).click();
  await page.getByRole('button',{ name:'Список',exact:true }).click();
  await page.locator('#chat-list').getByRole('button',{ name:/Ana/ }).click();
  await page.setViewportSize({ width:390,height:740 });
  await toggle.click();
  const rect = await picker.boundingBox();
  assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 390 && rect.y + rect.height <= 740);
  await picker.getByRole('button',{ name:'Сердце',exact:true }).click();
  assert.equal(await box.inputValue(),'Hi 🙂👍❤️!');
  assert.equal(f.mailed.length,0);
  assert.equal(f.sent.length,0);
});

test('Chrome: accumulate files from repeated picks and drops, then translate one caption and send', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const link = 'https://example.com/booking?token=a%2Bb&ref=7';
  const f = await fixture(t, { translateRequest:({ message }) => JSON.stringify({ translation:message.replace('Бронь', 'Reserva') }) });
  const c = await f.call('/contacts', { number:inbound.number, name:'Ana' });
  await f.call('/whatsapp/connect', {});
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:390, height:740 } });
  await page.goto(f.url);
  await page.getByRole('button', { name:/Ana.*12025550101/ }).click();
  const pick = async (...names) => {
    const [picker] = await Promise.all([
      page.waitForEvent('filechooser'), page.getByRole('button', { name:'Прикрепить файл' }).click(),
    ]);
    assert.equal(picker.isMultiple(), true);
    await picker.setFiles(names.map(name => ({ name, mimeType:'application/pdf', buffer:pdf })));
  };
  await pick('Черновик.pdf', 'Бронь.pdf');
  await pick('Оплата.pdf');
  const drag = async (names, target) => {
    const dataTransfer = await page.evaluateHandle(({ bytes, names }) => {
      const transfer = new DataTransfer();
      for (const name of names) transfer.items.add(new File([new Uint8Array(bytes)], name, { type:'application/pdf' }));
      return transfer;
    }, { bytes:[...pdf], names });
    await page.locator(target).dispatchEvent('dragenter', { dataTransfer, bubbles:true });
    await page.locator('#file-drop-hint').waitFor();
    await page.locator(target).dispatchEvent('drop', { dataTransfer, bubbles:true, cancelable:true });
    assert.equal(await page.locator('#file-drop-hint').isVisible(), false);
  };
  await drag(['Адрес.pdf','Карта.pdf'], '#chat .chat-head');
  await drag(['Даты.pdf'], '#messages');
  await page.getByRole('button', { name:'Снять вложение: Черновик.pdf' }).click();
  const originalNames = ['Бронь.pdf','Оплата.pdf','Адрес.pdf','Карта.pdf','Даты.pdf'];
  assert.deepEqual(await page.locator('#compose-files li span').allTextContents(), originalNames);
  assert.deepEqual((await f.call(`/chats/${c.id}`)).files, []);
  await page.locator('#compose-text').fill(`Бронь: ${link}`);
  const arrow = page.locator('#create-draft');
  const hint = page.getByRole('tooltip');
  assert.equal(await hint.isVisible(), false);
  await arrow.hover();
  await hint.waitFor();
  assert.equal(await hint.textContent(), 'Подготовить перевод без отправки');
  const position = await arrow.boundingBox();
  const clip = await page.getByRole('button', { name:'Прикрепить файл' }).boundingBox();
  const input = await page.locator('#compose-text').boundingBox();
  assert.ok(position.x > clip.x && position.y === clip.y && position.y > input.y);
  await arrow.click();
  const translated = page.locator('#compose-translation');
  await waitForTranslation(page,`Reserva: ${link}`);
  const prepared = await f.call(`/chats/${c.id}`);
  assert.deepEqual(prepared.files, []);
  assert.deepEqual(await page.locator('#compose-files li span').allTextContents(), originalNames);
  await translated.fill('A mano: '+link);
  const callsBeforeFiles = f.requests.length;
  await page.getByRole('button', { name:'Снять вложение: Адрес.pdf' }).click();
  assert.equal(await arrow.getAttribute('data-ready'), null);
  await pick('Еще.pdf');
  const names = originalNames.filter(name => name !== 'Адрес.pdf').concat('Еще.pdf');
  await arrow.click();
  await page.locator('#create-draft[data-ready]').waitFor();
  assert.deepEqual(await page.locator('#compose-preview li').allTextContents(), names);
  assert.equal(await translated.inputValue(),'A mano: '+link);
  assert.equal(f.requests.length,callsBeforeFiles);
  const updated = await f.call(`/chats/${c.id}`);
  assert.equal(updated.messages[0].right_text,'A mano: '+link);
  assert.equal(updated.messages.length, 1);
  assert.equal(updated.messages[0].id, prepared.messages[0].id);
  assert.equal(f.sent.length, 0);
  const caption = `Reserva confirmada: ${link}`;
  await translated.fill(caption);
  assert.equal(await arrow.getAttribute('data-ready'),'');
  await arrow.click();
  await page.getByRole('img',{ name:'Отправлено',exact:true }).waitFor();
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.sent[0].wire.map(doc => doc.payload.fileName), names);
  assert.deepEqual(f.sent[0].wire.map(doc => doc.payload.document), names.map(() => pdf));
  assert.deepEqual(f.sent[0].wire.map(doc => doc.payload.caption), [caption, ...names.slice(1).map(() => undefined)]);
  await page.reload();
  await page.getByRole('button', { name:/Ana.*12025550101/ }).click();
  await page.locator('#files-summary').click();
  assert.equal(await page.locator('#files-count').textContent(),String(names.length));
  await page.getByRole('button', { name:'Убрать Бронь.pdf из списка' }).click();
  await page.getByRole('link', { name:'Открыть Бронь.pdf' }).waitFor({ state:'hidden' });
  assert.equal(await page.locator('#files-list li').count(), names.length - 1);
  assert.equal(await page.locator('#files-count').textContent(),String(names.length - 1));
  await page.locator('#messages').getByRole('link', { name:'Бронь.pdf' }).waitFor();
  await page.locator('#messages .message-text').filter({hasText:caption}).getByRole('link', { name:link }).waitFor();
});

test('Chrome: an attachment without text still needs preview and an explicit send', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  await f.call('/contacts', { number:inbound.number, name:'Ana' });
  await f.call('/whatsapp/connect', {});
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(f.url);
  await page.getByRole('button', { name:/Ana.*12025550101/ }).click();
  const zip = Buffer.from('504b0506000000000000000000000000000000000000', 'hex');
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name:'Прикрепить файл' }).click(),
  ]);
  await picker.setFiles({ name:'archive.zip', mimeType:'application/zip', buffer:zip });
  await page.locator('#create-draft').click();
  await page.locator('#compose-preview').getByText('archive.zip').waitFor();
  assert.equal(await page.locator('#compose-files li').count(), 1);
  assert.equal(await page.locator('#messages .message-row').count(), 0);
  assert.equal(f.requests.length, 0);
  assert.equal(f.sent.length, 0);
  await page.locator('#create-draft[data-ready]').click();
  await page.getByRole('img',{ name:'Отправлено',exact:true }).waitFor();
  assert.equal(f.sent[0].body, '');
  assert.deepEqual(f.sent[0].file.content, zip);
});

test('Chrome: a translation that finishes after an edit never enables sending', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  let release, started;
  const hold = new Promise(resolve => { release = resolve; });
  const translating = new Promise(resolve => { started = resolve; });
  const f = await fixture(t, { translateRequest:async ({ message }) => {
    if (message === 'Первый') { started(); await hold; }
    return JSON.stringify({ translation:message === 'Первый' ? 'Primero' : 'Segundo' });
  } });
  t.after(release);
  await f.call('/contacts', { number:inbound.number, name:'Ana' });
  await f.call('/whatsapp/connect', {});
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(f.url);
  await page.getByRole('button', { name:/Ana.*12025550101/ }).click();
  const box = page.locator('#compose-text');
  const arrow = page.locator('#create-draft');
  await box.fill('Первый');
  await arrow.click();
  await translating;
  assert.equal(await page.locator('#compose-preview').isVisible(), false);
  await box.fill('Второй');
  await page.waitForFunction(() => document.querySelector('#compose-save-status').textContent === 'Черновик сохранён');
  release();
  await page.locator('#create-draft:not([disabled])').waitFor();
  assert.equal(await page.locator('#compose-preview').isVisible(), false);
  assert.equal(await arrow.getAttribute('data-ready'), null);
  assert.equal(await box.inputValue(), 'Второй');
  await arrow.click();
  await waitForTranslation(page,'Segundo');
  assert.equal(f.sent.length, 0);
  await page.locator('#create-draft[data-ready]').click();
  await page.getByRole('img',{ name:'Отправлено',exact:true }).waitFor();
  assert.equal(f.sent[0].body, 'Segundo');
});

test('Chrome: the Columns editor waits for the saved draft before allowing typing', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  const contact = await f.call('/contacts',{ name:'Ana', number:inbound.number, right_lang:'ru' });
  await f.call(`/contacts/${contact.id}/draft`,{ text:'Старый черновик' });
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  await page.getByRole('button',{ name:'Колонки', exact:true }).click();
  const loading = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  await page.route(`**/api/chats/${contact.id}`,async route => {
    loading.resolve();
    await release.promise;
    await route.continue();
  });
  await page.locator('.contact-card').getByText('Ana',{ exact:true }).click();
  await loading.promise;
  const input = page.locator('#compose-text');
  assert.equal(await input.isDisabled(),true);
  await page.keyboard.type('TooEarly');
  assert.equal(await input.inputValue(),'');
  release.resolve();
  await page.locator('#compose-text:not([disabled])').waitFor();
  assert.equal(await input.inputValue(),'Старый черновик');
});

test('Chrome: removing a file during its read never saves the discarded version', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  const contact = await f.call('/contacts',{ name:'Ana', number:inbound.number, right_lang:'ru' });
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    const read = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function(file) { window.finishRead = () => read.call(this,file); };
  });
  await page.goto(f.url);
  await page.locator('#chat-list').getByText('Ana',{ exact:true }).click();
  await page.locator('#compose-attach:not([disabled])').waitFor();
  const box = page.locator('#compose-text');
  await box.fill('Ответ с файлом');
  const posts = [];
  page.on('request',request => {
    if (request.url().endsWith('/draft')) posts.push(request.postDataJSON());
  });
  await page.locator('#files-input').setInputFiles({ name:'removed.pdf', mimeType:'application/pdf', buffer:pdf });
  await page.waitForFunction(() => typeof window.finishRead === 'function');
  await page.getByRole('button',{ name:'Снять вложение: removed.pdf' }).click();
  await box.fill('Ответ без файла');
  await page.evaluate(() => window.finishRead());
  await page.waitForFunction(() => document.querySelector('#compose-save-status').textContent === 'Черновик сохранён');
  assert.ok(posts.length > 0);
  assert.ok(posts.every(post => !post.attachments.length));
  const { messages:[draft] } = await f.call(`/chats/${contact.id}`);
  assert.equal(draft.left_text,'Ответ без файла');
  assert.equal(draft.files,undefined);
});

test('Chrome: direct and Claude drafts restore including attachments, replies and automatic translation', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const claude = claudeFixture();
  claude.flags.signedIn = true;
  const f = await fixture(t,claude);
  f.store.setSetting('claude_selection',JSON.stringify({model:'sonnet',name:'Sonnet',effort:'high'}));
  f.store.setSetting('external_translation','claude');
  const ana = await f.call('/contacts', { number:inbound.number, name:'Ana' });
  await f.call('/contacts', { number:'+12025550102', name:'Bob', right_lang:'ru' });
  f.hooks.onMessage({ ...inbound, body:'¿Puedes enviar el archivo?' });
  await f.waitForIncoming();
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(f.url);
  const saved = () => page.waitForFunction(() => document.querySelector('#compose-save-status').textContent === 'Черновик сохранён');
  const open = name => page.locator('#chat-list').getByText(name,{ exact:true }).click();
  const box = page.locator('#compose-text');
  await open('Ana');
  await page.getByRole('button', { name:'Ответить', exact:true }).click();
  await box.fill('Отправлю документ завтра.');
  await page.locator('#files-input').setInputFiles({ name:'order.pdf', mimeType:'application/pdf', buffer:pdf });
  await saved();
  const { messages:[original, draft] } = await f.call(`/chats/${ana.id}`);
  assert.equal(draft.reply_to, original.id);
  await page.keyboard.press('Escape');
  await open('Bob');
  await box.fill('Пока не отправляй.');
  await saved();
  await page.reload();
  await open('Bob');
  await page.waitForFunction(() => document.querySelector('#compose-text').value === 'Пока не отправляй.');
  await page.keyboard.press('Escape');
  await open('Ana');
  await page.getByRole('button',{ name:'Снять вложение: order.pdf' }).waitFor();
  assert.equal(await box.inputValue(), 'Отправлю документ завтра.');
  await page.locator('#create-draft[data-ready]').waitFor();
  assert.equal(await page.locator('#compose-preview').isVisible(), true);
  assert.equal(claude.requests.length,2);
  assert.equal(claude.requests[1].task.message,'Отправлю документ завтра.');
  assert.equal(claude.requests[0].task.message,'¿Puedes enviar el archivo?');
  assert.equal(f.sent.length + f.requests.length,0);
  await page.getByRole('button',{ name:'Снять вложение: order.pdf' }).click();
  const discard = page.waitForResponse(response => response.url().endsWith('/delete') && response.ok());
  await box.fill('');
  await discard;
  assert.equal((await f.call(`/chats/${ana.id}`)).messages.length,1);
});

test('Chrome: the end of a long incoming message is in the chat even without translation', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  await f.call('/contacts', { number:inbound.number, name:'Ana' });
  const body = 'Este es el texto del pedido. '.repeat(600) + 'Fin del pedido.';
  f.hooks.onMessage({ ...inbound, body });
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(f.url);
  await page.locator('#chat-list').getByText('Ana',{ exact:true }).click();
  await page.getByText('Оригинал сохранён целиком. Сообщение слишком длинное для перевода в SameReply.').waitFor();
  assert.equal(await page.locator('#messages .bubble p').textContent(),body);
});

test('Chrome: changing attachments during preview does not restore or send the old files', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  await f.call('/contacts', { number:inbound.number, name:'Ana' });
  await f.call('/whatsapp/connect', {});
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const saving = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  await page.route('**/api/contacts/*/draft', async route => {
    saving.resolve();
    await release.promise;
    await route.continue();
  }, { times:1 });
  await page.goto(f.url);
  await page.getByRole('button', { name:/Ana.*12025550101/ }).click();
  await page.locator('#compose-attach:not([disabled])').waitFor();
  const pick = name => page.locator('#files-input').setInputFiles({ name, mimeType:'application/pdf', buffer:pdf });
  await pick('old.pdf');
  await page.getByRole('button', { name:'Снять вложение: old.pdf' }).waitFor();
  await page.locator('#compose-text').fill('Привет');
  const arrow = page.locator('#create-draft');
  await arrow.click();
  await Promise.race([saving.promise, delay(3000).then(() => assert.fail('Draft did not start saving'))]);
  await page.getByRole('button', { name:'Снять вложение: old.pdf' }).click();
  await pick('new.pdf');
  release.resolve();
  await page.locator('#create-draft:not([disabled])').waitFor();
  assert.deepEqual(await page.locator('#compose-files li span').allTextContents(), ['new.pdf']);
  assert.equal(await arrow.getAttribute('data-ready'), null);
  await arrow.click();
  const green = page.locator('#create-draft[data-ready]');
  await green.waitFor();
  assert.deepEqual(await page.locator('#compose-preview li').allTextContents(), ['new.pdf']);
  assert.equal(f.requests.length, 1); // Same caption; reuse its translation.
  assert.equal(f.sent.length, 0);
  await green.click();
  await page.getByRole('img',{ name:'Отправлено',exact:true }).waitFor();
  assert.equal(f.sent[0].file.name, 'new.pdf');
});

test('Chrome: live preview catches up during typing, preserves earlier translation, and drops a wiped draft', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const firstRequest = Promise.withResolvers(), secondRequest = Promise.withResolvers();
  t.after(() => { first.resolve(); second.resolve(); });
  const answers = { 'Первое.':'Primero.', 'Второе.':'Segundo.', 'Заново.':'De nuevo.' };
  const f = await fixture(t, { translateRequest:async ({ message }) => {
    if (message === 'Первое.') { firstRequest.resolve(); await first.promise; }
    if (message === 'Второе.') { secondRequest.resolve(); await second.promise; }
    return JSON.stringify({ translation:answers[message] || 'Unexpected request' });
  } });
  const c = await f.call('/contacts', { number:inbound.number, name:'Ana' });
  await f.call('/whatsapp/connect', {});
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.install();
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  await page.getByRole('button', { name:/Ana.*12025550101/ }).click();
  const box = page.locator('#compose-text');
  const arrow = page.locator('#create-draft');
  const green = page.locator('#create-draft[data-ready]');
  await page.locator('#compose-attach:not([disabled])').waitFor();
  await box.fill('Пер');
  await page.clock.runFor(650);
  await box.fill('Перво');
  await page.clock.runFor(650);
  await box.fill('Первое.');
  await page.clock.runFor(650);
  assert.equal(f.requests.length, 0);
  assert.equal(await page.locator('#compose-preview').isVisible(), false);
  await page.clock.runFor(750);
  await Promise.race([firstRequest.promise, delay(3000).then(() => assert.fail('Translation did not start while typing'))]);
  assert.equal(await page.locator('#compose-preview').isVisible(), false);
  await box.fill('Первое. Вто');
  first.resolve();
  await waitForTranslation(page,'Primero.');
  assert.equal(await arrow.getAttribute('data-ready'), null);
  assert.equal(await box.inputValue(), 'Первое. Вто');
  await page.clock.runFor(1000);
  await box.fill('Первое. Второе.');
  assert.equal(f.requests.length, 1);
  await page.clock.runFor(1800);
  await Promise.race([secondRequest.promise, delay(3000).then(() => assert.fail('The second sentence was not sent for translation'))]);
  assert.equal(f.requests[1].message, 'Второе.');
  assert.equal(f.requests[1].context.preceding.translation, 'Primero.');
  assert.equal(await page.locator('#compose-translation').inputValue(), 'Primero.');
  assert.equal(await arrow.getAttribute('data-ready'), null);
  assert.equal(f.sent.length, 0);
  const discard = page.waitForResponse(response => response.url().endsWith('/delete') && response.ok());
  await box.fill('');
  assert.equal(await page.locator('#compose-preview').isVisible(), false);
  assert.equal(await arrow.getAttribute('data-ready'), null);
  second.resolve();
  await discard;
  assert.deepEqual((await f.call(`/chats/${c.id}`)).messages, []);
  await box.fill('Заново.');
  const button = await arrow.boundingBox();
  await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
  await page.mouse.down();
  await page.clock.runFor(2700);
  await green.waitFor();
  await page.mouse.up();
  assert.equal(await page.locator('#compose-translation').inputValue(), 'De nuevo.');
  assert.equal(f.sent.length, 0);
  assert.equal(await box.inputValue(), 'Заново.');
  await box.press('Shift+Enter');
  assert.equal(await arrow.getAttribute('data-ready'), null);
  assert.equal(f.sent.length, 0);
  await page.clock.runFor(2700);
  await green.waitFor();
  assert.equal(f.requests.length, 3);
  await box.press('Enter');
  await page.getByRole('img',{ name:'Отправлено',exact:true }).waitFor();
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].body, 'De nuevo.');
});

test('Chrome: language settings, direct English reply, manual translation, and a phone reply', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  await f.call('/email/connect',{ address:'owner@example.com' });
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1000,height:800 } });
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  await page.getByRole('button',{ name:'Настройки' }).click();
  await page.getByRole('button',{ name:'Настроить языки' }).click();
  const setup = page.locator('#language-dialog');
  assert.equal(await setup.getByLabel('Основной язык').inputValue(),'ru');
  assert.equal(await setup.getByRole('checkbox',{ name:'English' }).isChecked(),true);
  await setup.getByRole('checkbox',{ name:'Português' }).check();
  await setup.getByRole('button',{ name:'Сохранить' }).click();
  await page.getByText(/Без перевода:.*Português/).waitFor();
  await page.getByRole('button',{ name:'Закрыть настройки' }).click();
  f.emailHooks.onMessage({ email:'ana@example.com', name:'Ana', providerId:'english-order',
    body:'I need some things from you, can you help me with this?' });
  await page.locator('#chat-list').getByText('Ana',{ exact:true }).click();
  const left = page.locator('#left-lang'), right = page.locator('#right-lang');
  const chat = page.locator('#chat');
  await chat.getByText('I need some things from you, can you help me with this?',{ exact:true }).waitFor();
  assert.equal(await left.inputValue(),'en');
  assert.equal(await right.inputValue(),'en');
  assert.equal(await chat.locator('[data-direction=in] .bubble').count(),1);
  await page.locator('#compose-text').fill('Yes, I can help.');
  await page.locator('#compose-text').press('Enter');
  await chat.getByText('Yes, I can help.',{ exact:true }).waitFor();
  assert.equal(f.mailed[0].body,'Yes, I can help.');
  assert.equal(f.requests.length,0);
  const { contacts:[contact] } = await f.call('/board');
  await f.call('/contacts/'+contact.id,{ number:inbound.number });
  f.hooks.onExternalMessage({ ...inbound, providerId:'phone-from-browser-test', body:'This came from the phone.' });
  await chat.getByText('This came from the phone.',{ exact:true }).waitFor();
  assert.equal(await page.locator('#chat-channel').inputValue(),'');
  await Promise.all([
    page.waitForResponse(res => res.url().endsWith('/api/contacts/'+contact.id) && res.request().method()==='POST' && res.ok()),
    left.selectOption('ru'),
  ]);
  await page.locator('#compose-text').fill('Привет');
  await chat.getByRole('button',{ name:'Подготовить предпросмотр' }).click();
  await chat.getByText('Готово к отправке',{ exact:true }).waitFor();
  assert.equal(f.requests.at(-1).to,'English');
  assert.equal(f.mailed.length,1);
  assert.equal(f.sent.length,0);
});

test('Chrome: a duplicate WhatsApp number or email offers an exact, cancellable merge', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  const wa = await f.call('/contacts',{number:inbound.number,name:'Ana WA'});
  const em = await f.call('/contacts',{email:'ana@example.com',name:'Ana Email'});
  const other = await f.call('/contacts',{number:'+12025550102',email:'other@example.com',name:'Other'});
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  const input = page.locator('#address-form input'), confirm = page.locator('#merge-submit');
  const open = name => page.locator('#chat-list').getByText(name,{exact:true}).click();
  async function preview(value,match) {
    await input.fill(value);
    await input.press('Enter');
    await page.locator('#merge-dialog[open] #merge-match').waitFor();
    assert.ok((await page.locator('#merge-match').textContent()).includes(match.name));
    assert.equal(await page.locator('#merge-search').isVisible(),false);
    assert.equal(await page.locator('#merge-other').inputValue(),match.id);
  }
  await open(wa.name);
  await page.locator('#add-email').click();
  await preview('ANA@example.com',em);
  await page.keyboard.press('Escape');
  await input.waitFor();
  assert.equal(await input.inputValue(),'ANA@example.com');
  await page.locator('#address-form [data-close]').click();
  await page.locator('#contact-merge').click();
  await page.locator('#merge-search').waitFor();
  assert.equal(await page.locator('#merge-other').inputValue(),'');
  assert.ok(await confirm.isDisabled());
  await page.locator('#merge-cancel').click();

  await open(em.name);
  await page.locator('#add-whatsapp').click();
  await preview(other.number,other);
  assert.ok(await confirm.isDisabled());
  await page.locator('#merge-cancel').click();
  await preview('+1 (202) 555-0101',wa);
  assert.ok((await page.locator('#merge-current').textContent()).includes(em.email));
  assert.equal((await f.call('/board')).contacts.length,3);
  await page.getByRole('radio',{name:em.name}).check();
  await confirm.click();
  await page.locator('#chat-channel').waitFor();
  assert.equal(await page.locator('#address-dialog, #merge-dialog').evaluateAll(ds => ds.some(d => d.open)),false);
  const cards = (await f.call('/board')).contacts;
  assert.equal(cards.length,2);
  const merged = cards.find(c => c.id === wa.id);
  assert.deepEqual([merged.name,merged.number,merged.email],[em.name,wa.number,em.email]);
  assert.ok(cards.some(c => c.id === other.id));
  assert.equal(f.sent.length + f.mailed.length,0);
});

test('Chrome: add WhatsApp to an email card and switch the outgoing channel', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const f = await fixture(t);
  await f.call('/email/connect', { address:'owner@example.com' });
  await f.call('/whatsapp/connect', {});
  const c = await f.call('/contacts', { email:'ana@example.com', name:'Ana', left_lang:'en', right_lang:'en' });
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  await page.locator('#layout-columns').click();
  const card = page.locator('.contact-card').filter({ hasText:'Ana' });
  assert.equal(await card.getByRole('img',{ name:'Почта' }).getAttribute('src'),'/icons/email.svg');
  await card.getByText('Ana', { exact:true }).click();
  const addresses = page.locator('#chat-number');
  assert.equal(await addresses.getByRole('img',{ name:'Почта' }).getAttribute('title'),'Почта');
  assert.equal(await addresses.textContent(),c.email);
  const channel = page.getByRole('combobox',{ name:'Канал',exact:true });
  assert.equal(await channel.isVisible(),false);
  const addWhatsApp = page.getByRole('button', { name:'Добавить номер WhatsApp', exact:true });
  assert.equal(await addWhatsApp.getAttribute('title'),'Добавить номер WhatsApp');
  assert.equal(await addWhatsApp.locator('img').getAttribute('src'),'/icons/whatsapp.svg');
  await addWhatsApp.click();
  const form = page.locator('#address-form');
  await form.locator('input').fill(inbound.number);
  await form.getByRole('button', { name:'Сохранить' }).click();
  await channel.waitFor();
  const phone = addresses.locator('[data-channel="whatsapp"]');
  assert.equal(await phone.getByRole('img',{ name:'WhatsApp' }).getAttribute('title'),'WhatsApp');
  assert.equal(await phone.textContent(),inbound.number);
  assert.equal(await channel.getAttribute('title'),'Канал: Авто · WhatsApp');
  assert.deepEqual(await channel.locator('option').evaluateAll(options => options.map(option => option.value)),
    ['','whatsapp','email']);
  assert.match(await channel.locator('option[value=""]').textContent(), /^Авто · /);
  await Promise.all([
    page.waitForResponse(res => res.url().endsWith('/api/contacts/'+c.id) && res.request().method()==='POST' && res.ok()),
    channel.selectOption('whatsapp'),
  ]);
  await page.waitForFunction(() => document.querySelector('#chat-channel').title === 'Канал: WhatsApp');
  assert.equal(await addresses.getAttribute('data-route'),'whatsapp');
  await page.locator('#compose-text').fill('This goes to WhatsApp.');
  await page.getByRole('button', { name:'Отправить', exact:true }).click();
  await page.locator('#messages').getByText('This goes to WhatsApp.', { exact:true }).waitFor();
  assert.deepEqual(f.sent,[{ number:inbound.number, body:'This goes to WhatsApp.' }]);
  assert.equal(f.mailed.length,0);
  await page.getByRole('button',{ name:'Закрыть переписку' }).click();
  await page.getByRole('button',{ name:'Список',exact:true }).click();
  const row = page.locator('#chat-list').getByRole('button',{ name:/Ana/ });
  await row.getByRole('img',{ name:'WhatsApp' }).waitFor();
  await row.getByRole('img',{ name:'Почта' }).waitFor();
  assert.deepEqual(await row.locator('.contact-endpoint').allTextContents(),[inbound.number,c.email]);
  await row.click();
  const controls = page.locator('.channel-bar > :visible');
  for (const locked of [false,true]) {
    if (locked) await page.locator('#chat-ai-lock').click();
    await page.locator(`#chat-ai-lock[aria-pressed="${locked}"]:enabled`).waitFor();
    for (const width of [1280,900,390]) {
      await page.setViewportSize({ width,height:740 });
      const [history,first,last] = await Promise.all([
        page.locator('.chat-history').boundingBox(),controls.first().boundingBox(),controls.last().boundingBox(),
      ]);
      const center = (first.x + last.x + last.width) / 2;
      assert.ok(Math.abs(center - (history.x + history.width / 2)) <= 1, `Header controls are off-center at ${width}px`);
    }
  }
});

test('email discovery sends only public HTTPS configuration URLs and rejects private DNS answers', async () => {
  const read = async url => url;
  assert.equal(await findMailConfig('murena.io','provider',read), 'https://autoconfig.murena.io/mail/config-v1.1.xml');
  assert.equal(await findMailConfig('murena.io','directory',read), 'https://autoconfig.thunderbird.net/v1.1/murena.io');
  for (const invalid of ['name@murena.io','murena.io/path','127.0.0.1','127.0.0.1.n0t:443','example.com?address=foo']) {
    assert.equal(await findMailConfig(invalid,'provider',read), null);
  }
  assert.equal(await findMailConfig('murena.io','https://other.example',read), null);
  for (const address of ['127.0.0.1', '169.254.169.254', '192.168.0.1', '100.64.0.1', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1']) {
    assert.equal(isPublicMailAddress(address), false, address);
  }
  assert.equal(isPublicMailAddress('9.9.9.9'), true);
  assert.equal(isPublicMailAddress('2606:4700:4700::1111'), true);
});

test('Chrome: discover Murena without connecting; try the directory if provider settings are unusable', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const config = (domain, name = 'Murena Email') => `<clientConfig version="1.1"><emailProvider>
    <domain>${domain}</domain><displayName>${name}</displayName>
    <incomingServer type="imap"><hostname>mail.ecloud.global</hostname><port>993</port>
      <socketType>SSL</socketType><authentication>password-cleartext</authentication><username>%EMAILADDRESS%</username></incomingServer>
    <outgoingServer type="smtp"><hostname>mail.ecloud.global</hostname><port>587</port>
      <socketType>STARTTLS</socketType><authentication>password-cleartext</authentication><username>%EMAILADDRESS%</username></outgoingServer>
  </emailProvider></clientConfig>`;
  const { url, mailed, call } = await fixture(t, { discoverMail:async (domain,source) => {
    if (domain === 'murena.io' && source === 'provider') return config(domain);
    if (domain === 'directory.example') return source === 'provider'
      ? config(domain).replaceAll('password-cleartext', 'OAuth2')
      : config(domain, 'Directory Mail');
    return null;
  } });
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const requests = [], connects = [];
  page.on('request', req => {
    if (req.url().endsWith('/api/email/discover')) requests.push(req.postDataJSON());
    if (req.url().endsWith('/api/email/connect')) connects.push(req.url());
  });
  await page.goto(url);
  await page.getByRole('button',{ name:'Настройки' }).click();
  await page.getByRole('button',{ name:'Настроить почту' }).click();
  const setup = page.locator('#email-dialog');
  const address = setup.locator('[name=address]'), imap = setup.locator('[name=imapHost]');
  await address.fill('example@murena.io');
  await setup.getByText('Настройки найдены: Murena Email').waitFor();
  assert.deepEqual(requests,[{ domain:'murena.io', source:'provider' }]);
  assert.equal(await imap.inputValue(),'mail.ecloud.global');
  assert.equal(await setup.locator('[name=smtpHost]').inputValue(),'mail.ecloud.global');
  assert.equal(await imap.isVisible(),false);
  assert.equal(await setup.getByLabel('Пароль почты или приложения').inputValue(),'');
  await address.fill('example@directory.example');
  await setup.getByText('Настройки найдены: Directory Mail').waitFor();
  assert.deepEqual(requests.slice(1),[{ domain:'directory.example', source:'provider' },
    { domain:'directory.example', source:'directory' }]);
  assert.equal(connects.length,0);
  assert.equal(mailed.length,0);
  assert.equal((await call('/status')).email.state,'idle');
});

test('Chrome: detect email providers, clear obsolete credentials and connect a manual mailbox', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const { url, mailed } = await fixture(t);
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:390, height:720 } });
  page.setDefaultTimeout(5000);
  await page.goto(url);
  await page.getByRole('button',{ name:'Настройки' }).click();
  await page.getByRole('button',{ name:'Настроить почту' }).click();
  const setup = page.locator('#email-dialog');
  const address = setup.locator('[name=address]'), password = setup.locator('[name=password]');
  const imap = setup.locator('[name=imapHost]'), smtp = setup.locator('[name=smtpHost]');
  const connect = setup.getByRole('button',{ name:'Проверить и подключить' });
  const provider = setup.getByLabel('Почтовый сервис', { exact:true });
  const help = setup.getByRole('link',{ name:'Где взять пароль приложения' });
  assert.equal(await password.isVisible(), false);
  assert.equal(await connect.isVisible(), false);
  await address.fill('owner@ME.com');
  assert.match(await help.getAttribute('href'), /support\.apple\.com\/.*102654/);
  assert.equal(await imap.inputValue(),'imap.mail.me.com');
  assert.equal(await imap.isVisible(), false);
  await password.fill('previous-app-password');
  await address.fill('owner@ymail.com');
  assert.match(await help.getAttribute('href'), /help\.yahoo\.com/);
  assert.equal(await password.inputValue(),'');
  assert.equal(await smtp.inputValue(),'smtp.mail.yahoo.com');
  await address.fill('owner@outlook.com');
  await setup.getByText(/требует входа через Microsoft/).waitFor();
  assert.equal(await password.isVisible(), false);
  assert.equal(await connect.isVisible(), false);
  await address.fill('owner@studio.example');
  await setup.getByText('Настройки не найдены. Их можно ввести вручную.').waitFor();
  await imap.waitFor();
  assert.equal(await imap.inputValue(),'');
  await provider.selectOption({ label:'Gmail / Google Workspace' });
  assert.equal(await imap.isVisible(), false);
  assert.equal(await imap.inputValue(),'imap.gmail.com');
  await password.fill('unused-app-password');
  await provider.selectOption('');
  assert.equal(await password.inputValue(),'');
  assert.equal(await imap.inputValue(),'');
  assert.equal(await help.isVisible(), false);
  await password.fill('test-only');
  await imap.fill('imap.studio.example');
  await smtp.fill('smtp.studio.example');
  await setup.getByLabel('Порт SMTP').fill('465');
  await setup.getByLabel('Шифрование SMTP').selectOption('true');
  const request = page.waitForRequest(req => req.url().endsWith('/api/email/connect'));
  await connect.click();
  const { password: _password, ...connection } = (await request).postDataJSON();
  assert.deepEqual(connection,{ address:'owner@studio.example', user:'', imapHost:'imap.studio.example',
    imapPort:'993', smtpHost:'smtp.studio.example', smtpPort:'465', smtpSecure:true });
  await page.getByText('Подключена · owner@studio.example').waitFor();
  assert.equal(mailed.length,0);
});

test('Chrome: lane tools insert on the right and require moving cards hidden by search', {skip:!process.env.BROWSER_DRIVER}, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const { url, call } = await fixture(t);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1080,height:680}});
  page.setDefaultTimeout(5000);
  const c = await call('/contacts',{number:inbound.number,name:'Ana'});
  await page.goto(url);
  await page.locator('#layout-columns').click();
  await page.locator('.lane-add').first().click();
  await page.locator('#lane-form input').fill('Позже');
  await page.locator('#lane-form input').press('Enter');
  const lane = page.locator('.lane').nth(1);
  await lane.getByText('Позже',{exact:true}).waitFor();
  await lane.locator('.lane-tools button').nth(1).click();
  await page.locator('#lane-form input').fill('Напомнить');
  await page.locator('#lane-form input').press('Enter');
  await lane.getByText('Напомнить',{exact:true}).waitFor();
  await call('/contacts/'+c.id,{lane:await lane.getAttribute('data-lane')});
  await lane.getByText('Ana',{exact:true}).waitFor();
  await page.locator('#search').fill('нет такого контакта');
  await lane.getByText('Ana',{exact:true}).waitFor({state:'hidden'});
  const dialog = page.locator('#lane-remove-dialog');
  await lane.locator('.lane-remove').click();
  assert.match(await dialog.innerText(),/переноса: 1/);
  assert.equal(await dialog.locator('select').evaluate(el => el.checkValidity()),false);
  await dialog.locator('[data-close]').click();
  await lane.locator('.lane-remove').click();
  await dialog.locator('select').selectOption('active');
  await dialog.locator('[type=submit]').click();
  await dialog.waitFor({state:'hidden'});
  await page.locator('#search').clear();
  await lane.getByText('Ana',{exact:true}).waitFor();
  await page.locator('.lane-remove').last().click();
  assert.equal(await dialog.locator('select').isVisible(),false);
  await dialog.locator('[type=submit]').click();
  await dialog.waitFor({state:'hidden'});
  await page.reload();
  await lane.getByText('Ana',{exact:true}).waitFor();
  assert.deepEqual(await page.locator('.lane-header h2').allTextContents(),['Новые','В работе']);
});

test('Chrome: add column, configure email, switch channels, drag to archive, and confirm trash', { skip:!process.env.BROWSER_DRIVER }, async t => {
  const { chromium } = await import(process.env.BROWSER_DRIVER);
  const { url, call, mailed } = await fixture(t);
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1170, height:780 } });
  page.setDefaultTimeout(5000);
  await page.goto(url);
  await page.getByRole('button',{ name:'Колонки',exact:true }).click();
  const add = page.locator('.lane-add').last();
  assert.equal(await add.getAttribute('title'),'Добавить колонку справа');
  await add.click();
  await page.locator('#lane-form input').fill('Перезвонить');
  await page.getByRole('button',{ name:'Сохранить', exact:true }).click();
  await page.getByRole('heading',{ name:'Перезвонить' }).waitFor();
  await page.getByRole('button',{ name:'Настройки' }).click();
  await page.getByRole('button',{ name:'Настроить почту' }).click();
  const setup = page.locator('#email-dialog');
  await setup.locator('[name=address]').fill('owner@gmail.com');
  await setup.getByText('Почтовый сервис: Gmail / Google Workspace').waitFor();
  assert.match(await setup.getByRole('link',{ name:'Где взять пароль приложения' }).getAttribute('href'), /support\.google\.com\/accounts\/answer\/185833/);
  assert.equal(await setup.locator('[name=imapHost]').isVisible(), false);
  assert.equal(await setup.locator('[name=imapHost]').inputValue(),'imap.gmail.com');
  await setup.getByLabel('Пароль приложения', { exact:true }).fill('test-only');
  const request = page.waitForRequest(req => req.url().endsWith('/api/email/connect'));
  await setup.getByRole('button',{ name:'Проверить и подключить' }).click();
  const { password: _password, ...connection } = (await request).postDataJSON();
  assert.deepEqual(connection,{ address:'owner@gmail.com', user:'', imapHost:'imap.gmail.com',
    imapPort:'993', smtpHost:'smtp.gmail.com', smtpPort:'587', smtpSecure:false });
  await page.getByText('Подключена · owner@gmail.com').waitFor();
  assert.equal(mailed.length,0);
  await page.getByRole('button',{ name:'Закрыть настройки' }).click();
  const c = await call('/contacts', { number:inbound.number, name:'Ana' });
  const card = page.locator('.contact-card').getByText('Ana',{ exact:true });
  await card.click();
  const move = page.getByRole('combobox',{ name:'Перенести контакт в колонку' });
  assert.equal(await move.getAttribute('title'),'Перенести контакт в колонку');
  assert.equal(await page.locator('.chat-head').getByText('Колонка',{ exact:true }).count(),0);
  await move.selectOption({ label:'Перезвонить' });
  await page.locator('.lane').filter({ has:page.getByRole('heading',{ name:'Перезвонить' }) }).getByText('Ana',{ exact:true }).waitFor();
  await page.getByRole('button',{ name:'Добавить адрес почты' }).click();
  await page.locator('#address-form input').fill('ana@example.com');
  await page.locator('#address-form').getByRole('button',{ name:'Сохранить' }).click();
  await Promise.all([
    page.waitForResponse(res => res.url().endsWith('/api/contacts/' + c.id) && res.request().method() === 'POST' && res.ok()),
    page.locator('#chat-channel').selectOption('email'),
  ]);
  await page.locator('#compose-text').fill('Привет');
  await page.getByRole('button',{ name:'Подготовить предпросмотр' }).click();
  await page.getByText('Готово к отправке',{ exact:true }).waitFor();
  await page.getByRole('button',{ name:'Отправить' }).click();
  const mailReceipt = page.getByRole('img',{ name:'Отправлено',exact:true });
  await mailReceipt.waitFor();
  assert.equal(await mailReceipt.locator('span').count(),1);
  assert.match(await page.locator('.message-footer-out .message-time').getAttribute('title'),/^Почта · /);
  assert.equal(mailed[0].address,'ana@example.com');
  await page.getByRole('button',{ name:'Закрыть переписку' }).click();
  const box = await card.boundingBox();
  await page.mouse.move(box.x+10, box.y+5);
  await page.mouse.down();
  await page.mouse.move(box.x+24, box.y+18, { steps:6 });
  const zone = page.locator('[data-exit=completed]');
  await zone.waitFor();
  const target = await zone.boundingBox();
  await page.mouse.move(target.x+15, target.y+15, { steps:8 });
  await page.mouse.move(target.x+16, target.y+16);
  await page.mouse.up();
  await card.waitFor({ state:'hidden' });
  await page.getByRole('button',{ name:'Архив',exact:true }).click();
  await page.locator('#archive-status').selectOption('completed');
  const link = page.locator('#archive-rows').getByRole('button',{ name:'Ana',exact:true });
  await link.click();
  await page.locator('#compose-text').waitFor({ state:'hidden' });
  const trash = page.getByRole('button',{ name:'В корзину' });
  assert.equal(await trash.getAttribute('title'),'В корзину');
  assert.equal(await trash.innerText(),'🗑︎');
  await trash.click();
  await page.locator('#delete-dialog').getByRole('button',{ name:'Отмена' }).click();
  assert.equal((await call('/board?view=archive&status=completed')).contacts[0].id,c.id);
  await trash.click();
  await page.getByRole('button',{ name:'Удалить навсегда' }).click();
  await link.waitFor({ state:'hidden' });
});
