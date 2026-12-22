import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { languages, openStore } from './store.mjs';
import { startDialog } from './server.mjs';
import { exportWorkspace, prepareWorkspace, restoreWorkspace, workspaceFile } from './workspace.mjs';
import { readSecret } from './credentials.mjs';
import { createEmail } from './email.mjs';
import { fileURLToPath } from 'node:url';
import packageInfo from './package.json' with { type:'json' };

function temp(t) {
  const root = mkdtempSync(join(tmpdir(),'dialog-workspace-test-'));
  t.after(() => rmSync(root,{ recursive:true, force:true }));
  return root;
}

function simulateOlderBackup(path) {
  const archive = new DatabaseSync(path);
  try {
    archive.exec(`
      ALTER TABLE messages DROP COLUMN mail_notice;
      ALTER TABLE messages DROP COLUMN ai_locked;
      ALTER TABLE contacts DROP COLUMN left_lang_manual;
      ALTER TABLE contacts DROP COLUMN ai_locked;
      DROP TABLE address_book;
    `);
  } finally { archive.close(); }
}

const key = randomBytes(32);
const codec = {
  seal(text) {
    const iv = randomBytes(16), cipher = createCipheriv('aes-256-ctr',key,iv);
    return Buffer.concat([iv,cipher.update(text),cipher.final()]);
  },
  open(bytes) {
    const cipher = createDecipheriv('aes-256-ctr',key,bytes.subarray(0,16));
    return Buffer.concat([cipher.update(bytes.subarray(16)),cipher.final()]).toString();
  },
};

test('restoring before protected contacts existed remembers the lock but not deleted history', async t => {
  const root = temp(t), profile = join(root,'profile'), archive = join(root,'empty.dialog-backup');
  await prepareWorkspace(profile,null,codec);
  await exportWorkspace(profile,archive);
  let db = openStore(workspaceFile(profile));
  const number = '+12025550109', email = 'client@example.com', group = {jid:'123456789@g.us',name:'School'};
  const card = db.createContact(number,'Private',email,'es');
  db.setAILocked(card.id,true);
  db.setAILocked(db.enableGroup(group,'es').id,true);
  db.inbound({number,providerId:'before',body:'PRIVATE'});
  db.close();
  await restoreWorkspace(profile,archive);
  await restoreWorkspace(profile,archive);
  db = openStore(workspaceFile(profile));
  try {
    assert.equal(db.board().contacts.length,0);
    const msg = db.inbound({number,providerId:'now',body:'¿Qué tal?'});
    assert.equal(msg.state,'received');
    assert.equal(db.aiLocked(msg.contact),true);
    assert.equal(db.chat(msg.contact).messages.length,1);
    assert.equal(db.createContact(null,'Mail',email,'es').ai_locked,1);
    assert.equal(db.enableGroup(group,'es').ai_locked,1);
    db.setAILocked(msg.contact,false);
    assert.equal(db.aiLocked(msg.contact),false);
    assert.equal(db.createContact('+12025550108','Other',null,'es').ai_locked,0);
  } finally { db.close(); }
});

test('chat AI lock: merge, archive, restart and restore of a pre-lock backup keep the stricter setting', async t => {
  const root = temp(t), profile = join(root,'profile'), archive = join(root,'old.dialog-backup');
  await prepareWorkspace(profile,null,codec);
  let store = openStore(workspaceFile(profile));
  const a = store.createContact('+12025550101','Ana',null,'es');
  const b = store.createContact(null,'Ana','ana@example.com','es');
  store.close();
  await exportWorkspace(profile,archive);
  simulateOlderBackup(archive);
  store = openStore(workspaceFile(profile));
  store.setAILocked(b.id,true);
  const merged = store.mergeContacts(a.id,b.id);
  assert.equal(store.aiLocked(merged.id),true);
  store.exit(merged.id,'completed');
  const next = store.createContact(a.number,'Ana');
  assert.equal(next.ai_locked,1);
  store.close();
  await restoreWorkspace(profile,archive);
  store = openStore(workspaceFile(profile));
  try {
    assert.equal(store.aiLocked(a.id),true);
    assert.equal(store.aiLocked(b.id),true);
  } finally { store.close(); }
});

test('Workspace imports an active WAL snapshot once and a portable backup restores without credentials', async t => {
  const root = temp(t), legacy = join(root,'legacy'), profile = join(root,'profile'), clean = join(root,'clean');
  mkdirSync(legacy);
  const source = openStore(join(legacy,'dialog.sqlite'));
  try {
    const c = source.createContact('+12025550101','Test','ana@example.com','es');
    source.saveAddressBook([{ email:'book@example.com',name:'Address book only' }]);
    const saved = source.addFile(c.id,{ name:'Booking.pdf', content:Buffer.from('%PDF-1.7\nfixture') });
    const draft = source.draft(c.id,'Draft with file',[{ id:saved.id }]);
    source.bind('+12025550100');
    source.setLanguagePreferences({ primary:'es', fluent:['en'] });
    source.setSetting('board_layout','list');
    source.setSetting('interface_locale','pt');
    source.setSetting('email_cursor','test-connection-only-setting');
    writeFileSync(join(legacy,'email.json'),'{"password":"excluded-test-secret"}');
    await prepareWorkspace(profile,legacy,codec);
    const imported = openStore(workspaceFile(profile));
    assert.equal(imported.chat(c.id).messages[0].id,draft.id);
    assert.equal(imported.account(),'+12025550100');
    assert.equal(readSecret(join(profile,'Connections','email.json'),codec),'{"password":"excluded-test-secret"}');
    assert.equal(readFileSync(join(profile,'Connections','email.json')).includes('excluded-test-secret'),false);
    const archive = join(root,'dialog.dialog-backup');
    await exportWorkspace(profile,archive);
    assert.equal(readFileSync(archive).includes('excluded-test-secret'),false);
    const readOnly = new DatabaseSync(archive,{ readOnly:true });
    assert.equal(readOnly.prepare('SELECT count(*) AS n FROM binding').get().n,0);
    assert.deepEqual(readOnly.prepare('SELECT name FROM settings ORDER BY name').all().map(r=>r.name),
      ['board_layout','interface_locale','language_preferences']);
    readOnly.close();
    imported.createContact('+12025550103','Current only');
    imported.close();
    await assert.rejects(restoreWorkspace(profile,join(legacy,'email.json')));
    await prepareWorkspace(profile,legacy,codec);
    const current = openStore(workspaceFile(profile));
    assert.equal(current.board().contacts.length,2);
    current.close();
    const rollback = await restoreWorkspace(profile,archive);
    const rolled = new DatabaseSync(rollback,{ readOnly:true });
    assert.equal(rolled.prepare('SELECT count(*) AS n FROM contacts').get().n,2);
    rolled.close();
    await prepareWorkspace(clean,null,codec);
    await restoreWorkspace(clean,archive);
    const restored = openStore(workspaceFile(clean));
    assert.equal(restored.account(),undefined);
    assert.equal(restored.getSetting('email_cursor'),undefined);
    assert.equal(restored.getSetting('board_layout'),'list');
    assert.equal(restored.getSetting('interface_locale'),'pt');
    assert.deepEqual(restored.chat(c.id),source.chat(c.id));
    assert.deepEqual(restored.addressBook(),source.addressBook());
    restored.close();
    assert.equal(source.board().contacts.length,1);
  } finally { source.close(); }
});

test('an older backup restores with new column defaults, unchanged bytes and a recovery copy', async t => {
  const root = temp(t), older = join(root,'old'), profile = join(root,'current');
  const archive = join(root,'old.dialog-backup');
  await prepareWorkspace(older,null,codec);
  await prepareWorkspace(profile,null,codec);
  const before = openStore(workspaceFile(older));
  const c = before.createContact('+12025550101','Saved contact','old@example.com','es');
  const bytes = Buffer.from('%PDF-1.7\nTest backup attachment');
  const incoming = before.inbound({number:c.number,body:'Mensaje anterior',providerId:'old-message',
    files:[{name:'original.pdf',content:bytes}]});
  const draft = before.draft(c.id,'Old unsent draft');
  before.close();
  await exportWorkspace(older,archive);
  simulateOlderBackup(archive);
  const original = readFileSync(archive);
  const current = openStore(workspaceFile(profile));
  const newer = current.createContact('+12025550102','Only in newer profile');
  current.setSetting('direct_selection','{"mode":"off"}');
  current.bind('+12025550100');
  current.close();

  for (const drift of ['PRAGMA user_version=2','ALTER TABLE messages DROP COLUMN left_text']) {
    const invalid = join(root,'invalid.dialog-backup');
    copyFileSync(archive,invalid);
    const db = new DatabaseSync(invalid);
    try { db.exec(drift); }
    finally { db.close(); }
    await assert.rejects(restoreWorkspace(profile,invalid),/не резервная копия|Версия резервной копии не подходит/);
    const unchanged = new DatabaseSync(workspaceFile(profile),{readOnly:true});
    try { assert.equal(unchanged.prepare('SELECT id FROM contacts').get().id,newer.id); }
    finally { unchanged.close(); }
  }

  const recovery = await restoreWorkspace(profile,archive);
  assert.deepEqual(readFileSync(archive),original);
  const restored = openStore(workspaceFile(profile));
  try {
    const { contact, messages, files } = restored.chat(c.id);
    assert.equal(contact.email,c.email);
    assert.equal(contact.left_lang_manual,0);
    assert.deepEqual(messages.map(row => row.id),[incoming.id,draft.id]);
    assert.equal(messages[0].right_text,'Mensaje anterior');
    assert.equal(messages[0].mail_notice,null);
    assert.equal(messages[1].state,'draft');
    assert.equal(messages[1].left_text,'Old unsent draft');
    assert.equal(files[0].name,'original.pdf');
    assert.deepEqual(restored.file(c.id,files[0].id).content,bytes);
    assert.equal(restored.account(),'+12025550100');
    assert.equal(restored.getSetting('direct_selection'),'{"mode":"off"}');
  } finally { restored.close(); }
  const rollback = new DatabaseSync(recovery,{readOnly:true});
  try { assert.equal(rollback.prepare('SELECT id FROM contacts').get().id,newer.id); }
  finally { rollback.close(); }
});

test('Workspace restore keeps group history but does not opt into reading or translating it again', async t => {
  const root = temp(t), profile = join(root,'profile'), archive = join(root,'group.dialog-backup');
  await prepareWorkspace(profile,null,codec);
  const store = openStore(workspaceFile(profile));
  const jid = '120363040000000101@g.us';
  const card = store.enableGroup({jid,name:'School group'},'es');
  const packet = { group:jid,timestamp:card.group_since + 2000,name:'Lucía',body:'Hasta mañana.',providerId:'group-1' };
  store.inbound(packet);
  store.close();
  await exportWorkspace(profile,archive);
  await restoreWorkspace(profile,archive);
  const restored = openStore(workspaceFile(profile));
  try {
    assert.equal(restored.groupEnabled(jid),false);
    assert.equal(restored.inbound({...packet,providerId:'group-2'}),null);
    assert.equal(restored.chat(card.id).messages[0].group_sender,'Lucía');
    assert.deepEqual(restored.board().contacts,[]);
  } finally { restored.close(); }
});

test('workspace restore replays mail for the matching mailbox and warns for old or incompatible positions', async t => {
  const root = temp(t), profile = join(root,'profile'), archive = join(root,'matching.dialog-backup');
  await prepareWorkspace(profile,null,codec);
  const file = join(profile,'Connections','email.json');
  const rows = new Map(), fetched = [], sent = [], searched = [];
  let next = 10, validity = 7n, store, mail;
  const address = 'me@example.com', sender = 'ana@example.com';
  function source(id) { return Buffer.from(`From: Ana <${sender}>\r\nMessage-ID: <${id}@example.com>\r\n\r\nMessage ${id}`); }
  function open() {
    store = openStore(workspaceFile(profile));
    mail = createEmail({ file,codec,getSetting:store.getSetting,setSetting:store.setSetting,change() {},
      onMessage:row => store.inbound(row),
      smtp:() => ({ async verify() {}, async sendMail(options) { sent.push(options); return {accepted:[options.to]}; } }),
      imap:() => ({ on() {}, async connect() {}, async logout() {},
        async mailboxOpen() { return {uidValidity:validity,uidNext:next}; },
        async fetchAll(range) {
          fetched.push(range);
          const [first,last] = range.split(':').map(Number);
          return [...rows.keys()].filter(uid => uid >= first && uid <= last).map(uid => ({uid,size:100}));
        },
        async fetchOne(uid) { return {source:rows.get(Number(uid))}; },
        async search(query,options) { searched.push([query,options]); return [...rows.keys()]; },
      }),
    });
  }
  async function close() { if (store) { await mail.stop(); store.close(); store = undefined; } }
  const messages = () => store.board().contacts.flatMap(c => store.chat(c.id).messages.map(r => r.right_text)).sort();
  t.after(close);
  open();
  rows.set(9,source('already-there'));
  await mail.connect({address,password:'not-a-real-password',imapHost:'imap.example.com',smtpHost:'smtp.example.com'});
  assert.deepEqual(fetched,[]);
  assert.deepEqual(messages(),[]);
  await close();
  rows.set(10,source('before'));
  next = 11;
  open(); await mail.resume();
  assert.deepEqual(messages(),['Message before']);
  await exportWorkspace(profile,archive);
  assert.equal(readFileSync(archive).includes('not-a-real-password'),false);
  await close();
  rows.set(11,source('after'));
  rows.set(12,source('before')); // Stable Message-ID across replay.
  next = 13;
  open(); await mail.resume();
  assert.deepEqual(messages(),['Message after','Message before']);
  await close();
  const recovery = await restoreWorkspace(profile,archive);
  const beforeRestore = openStore(recovery);
  assert.equal(beforeRestore.chat(beforeRestore.board().contacts[0].id).messages.length,2);
  beforeRestore.close();
  open(); await mail.resume();
  assert.deepEqual(messages(),['Message after','Message before']);
  assert.equal(fetched.at(-1),'11:12');
  const replay = store.chat(store.board().contacts[0].id).messages.find(m=>m.right_text==='Message after');
  assert.equal(replay.ai_locked,1);
  assert.equal(replay.state,'received');
  assert.equal(JSON.parse(store.getSetting('email_cursor')).replayUntil,undefined);
  await close();

  const zip = new DatabaseSync(archive);
  const saved = JSON.parse(zip.prepare("SELECT value FROM settings WHERE name='email_cursor'").get().value);
  zip.prepare("UPDATE settings SET value=? WHERE name='email_cursor'").run(JSON.stringify({...saved,mailbox:'0'.repeat(64)}));
  zip.close();
  await restoreWorkspace(profile,archive);
  open(); await mail.resume();
  assert.equal(mail.status().state,'gap');
  assert.equal(mail.status().outgoingReady,true);
  assert.deepEqual(messages(),['Message before']);
  await mail.send(sender,'Reply during the gap',() => {});
  assert.equal(sent.at(-1).text,'Reply during the gap');
  await mail.recover({since:'2026-12-08'});
  assert.deepEqual(searched,[ [{since:'2026-12-08'},{uid:true}] ]);
  assert.deepEqual(messages(),['Message after','Message already-there','Message before']);
  assert.equal(mail.status().state,'connected');
  await close();

  validity = 8n;
  rows.clear(); rows.set(5,source('new-epoch')); next = 6;
  open(); await mail.resume();
  assert.equal(mail.status().state,'gap');
  assert.equal(JSON.parse(store.getSetting('email_cursor')).uidValidity,'7');
  assert.ok(!messages().includes('Message new-epoch'));
  await mail.recover({since:'2026-12-08'});
  assert.ok(messages().includes('Message new-epoch'));
  assert.equal(store.chat(store.board().contacts[0].id).messages.find(m=>m.right_text==='Message new-epoch').ai_locked,1);
  assert.equal(JSON.parse(store.getSetting('email_cursor')).uidValidity,'8');
  await close();

  const legacy = new DatabaseSync(archive);
  legacy.prepare("DELETE FROM settings WHERE name='email_cursor'").run();
  legacy.close();
  await restoreWorkspace(profile,archive);
  open(); await mail.resume();
  assert.equal(mail.status().state,'gap');
  const reads = fetched.length;
  await mail.recover({newOnly:true});
  assert.equal(fetched.length,reads);
  assert.equal(mail.status().state,'connected');
  assert.deepEqual(messages(),['Message before']);
});

test('private window authorizes data, events and writes; the system browser only gets the OAuth callback', async t => {
  const profile = join(temp(t),'profile'), sessionToken = Buffer.from('test-session');
  await prepareWorkspace(profile,null,codec);
  const runtime = await startDialog({ profile, codec, sessionToken, port:0, resume:false });
  try {
    const url = runtime.origin;
    for (const route of ['/','/api/status','/api/board','/api/events','/api/address-book','/api/chats/id/files/id']) {
      assert.equal((await fetch(url+route)).status,403);
    }
    const json = { method:'POST', headers:{ 'Content-Type':'application/json', Origin:url }, body:'{"name":"Test","number":"+12025550102"}' };
    assert.equal((await fetch(url+'/api/contacts',json)).status,403);
    json.headers['X-Dialog-Session'] = sessionToken.toString();
    assert.equal((await fetch(url+'/api/contacts',json)).status,200);
    const response = await fetch(url+'/api/board',{ headers:{ 'X-Dialog-Session':sessionToken.toString() } });
    assert.equal((await response.json()).contacts.length,1);
    assert.equal((await fetch(url+'/auth/callback?state=invalid')).status,400);
    assert.equal((await fetch(url+'/api/translation/openai/sign-in', { ...json, headers:{ ...json.headers, Origin:'http://example.com' } })).status,403);
  } finally { await runtime.stop(); }
});

async function prepareRussianDesktop(root) {
  const profile = join(root,'Profile');
  await prepareWorkspace(profile,null,codec);
  const store = openStore(workspaceFile(profile));
  try {
    store.setSetting('interface_locale','ru');
    store.setLanguagePreferences({ primary:'ru',fluent:[] });
    store.setSetting('guide_state','hidden');
  }
  finally { store.close(); }
}

const reviewBundle = process.env.SAMEREPLY_REVIEW_APP;
const brandedExecutable = reviewBundle ? join(reviewBundle,'Contents/MacOS/SameReply') : process.env.DIALOG_TEST_MAC_APP;
async function launchDesktop(root,flags = []) {
  const { _electron } = await import(process.env.BROWSER_DRIVER);
  return _electron.launch({
    executablePath:brandedExecutable || (await import('electron')).default, cwd:root,
    args:brandedExecutable ? flags : [...flags,fileURLToPath(new URL('./desktop.mjs',import.meta.url))],
    env:{ ...process.env, DIALOG_DESKTOP_TEST_ROOT:root }, timeout:10000,
  });
}

test('conversation defaults use a supported system language or English without overriding a saved choice', t => {
  const database = join(temp(t),'preferences.sqlite');
  let store = openStore(database,'unknown');
  assert.deepEqual(store.languagePreferences(),{ primary:'en',fluent:[] });
  store.close();
  store = openStore(database,'de');
  assert.deepEqual(store.languagePreferences(),{ primary:'de',fluent:[] });
  const contact = store.createContact(null,'Test contact','contact@example.test','fr');
  assert.equal(contact.left_lang,'de');
  store.setLanguagePreferences({ primary:'pt',fluent:['en'] });
  store.close();
  store = openStore(database,'en');
  try {
    assert.deepEqual(store.languagePreferences(),{ primary:'pt',fluent:['en'] });
    assert.equal(store.chat(contact.id).contact.left_lang,'de');
  } finally { store.close(); }
});

test('Electron on Mac uses system languages and hides the primary language from the additional choices',
  { skip:process.platform !== 'darwin' || !process.env.DIALOG_TEST_ELECTRON || !process.env.BROWSER_DRIVER, timeout:25000 }, async t => {
  const root = temp(t);
  let app = await launchDesktop(root);
  t.after(() => app?.close());
  const preferred = await app.evaluate(({app}) => app.getPreferredSystemLanguages());
  const locales = { en:'en',ru:'ru',es:'es-AR',pt:'pt-BR',fr:'fr' };
  const initial = preferred.map(tag => tag.split('-')[0]).find(lang => Object.hasOwn(locales,lang)) ?? 'en';
  const systemPrimary = preferred[0]?.split('-')[0].toLowerCase();
  const initialPrimary = Object.hasOwn(languages,systemPrimary) ? systemPrimary : 'en';
  const chosenPrimary = initialPrimary === 'de' ? 'it' : 'de';
  const extra = 'pt';
  const chosen = initial === 'fr' ? 'en' : 'fr';
  const page = await app.firstWindow();
  await page.waitForFunction(lang => document.documentElement.lang === lang,locales[initial],{ timeout:5000 });
  assert.equal(await page.evaluate(async () => (await (await fetch('/api/interface')).json()).locale),initial);
  await page.locator('#guide-later').click();
  await page.locator('#settings-open').click();
  await page.locator('#interface-language').selectOption(chosen);
  await page.waitForFunction(lang => document.documentElement.lang === lang,locales[chosen],{ timeout:5000 });
  await page.locator('#language-open').click();
  assert.equal(await page.locator('#primary-language').inputValue(),initialPrimary);
  assert.equal(await page.locator('#fluent-'+initialPrimary).isVisible(),false);
  assert.equal(await page.locator('#fluent-languages input:checked').count(),0);
  await page.locator('#fluent-'+chosenPrimary).check();
  if (initialPrimary !== extra) await page.locator('#fluent-'+extra).check();
  await page.locator('#primary-language').selectOption(chosenPrimary);
  assert.equal(await page.locator('#fluent-'+chosenPrimary).isVisible(),false);
  assert.equal(await page.locator('#fluent-'+chosenPrimary).isDisabled(),true);
  assert.equal(await page.locator('#fluent-'+initialPrimary).isVisible(),true);
  if (initialPrimary === extra) await page.locator('#fluent-'+extra).check();
  assert.equal(await page.locator('#fluent-'+extra).isChecked(),true);
  await page.locator('#language-form button[type="submit"]').click();
  await page.locator('#language-dialog').waitFor({state:'hidden'});
  await app.close();
  app = undefined;
  app = await launchDesktop(root);
  const restarted = await app.firstWindow();
  await restarted.waitForFunction(lang => document.documentElement.lang === lang,locales[chosen],{ timeout:5000 });
  assert.equal(await restarted.evaluate(async () => (await (await fetch('/api/interface')).json()).locale),chosen);
  assert.deepEqual(await restarted.evaluate(async () => (await fetch('/api/languages')).json()),{ primary:chosenPrimary,fluent:[extra] });
});

test('Electron on Mac saves the pending draft text and attachment before the native Quit action',
  { skip:process.platform !== 'darwin' || !process.env.DIALOG_TEST_ELECTRON || !process.env.BROWSER_DRIVER, timeout:22_000 }, async t => {
  const root = temp(t);
  const profile = join(root,'Profile');
  await prepareRussianDesktop(root);
  const app = await launchDesktop(root);
  const child = app.process();
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  const page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  await page.locator('#settings-open').waitFor();
  const contact = await page.evaluate(async () => {
    const response = await fetch('/api/contacts',{
      method:'POST', headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify({ name:'Draft quit test',number:'+12025550114',left_lang:'ru',right_lang:'ru' }),
    });
    return response.json();
  });
  await page.locator('#chat-list').getByText('Draft quit test',{ exact:true }).click();
  await page.locator('#compose-attach:not([disabled])').waitFor();
  assert.equal(await page.evaluate(() => {
    const read = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function(data) { setTimeout(() => read.call(this,data),850); };
    const files = document.querySelector('#files-input');
    const transfer = new DataTransfer();
    transfer.items.add(new File(['original draft attachment'],'draft.txt',{type:'text/plain'}));
    files.files = transfer.files;
    files.dispatchEvent(new Event('change',{bubbles:true}));
    const editor = document.querySelector('#compose-text');
    editor.value = 'Быстрый выход с вложением';
    editor.dispatchEvent(new Event('input',{bubbles:true}));
    return document.querySelector('#compose-save-status').textContent;
  }),'Сохраняем черновик…');
  const exited = once(child,'exit');
  await app.evaluate(({ app }) => app.quit()).catch(error => {
    if (!/closed|destroyed/.test(error.message)) throw error;
  });
  assert.deepEqual(await Promise.race([exited,delay(13_000,'quit did not finish',{ref:false})]),[0,null]);
  const store = openStore(workspaceFile(profile));
  try {
    const { messages, files } = store.chat(contact.id);
    assert.equal(messages.length,1);
    assert.equal(messages[0].state,'draft');
    assert.equal(messages[0].left_text,'Быстрый выход с вложением');
    assert.equal(messages[0].files[0].name,'draft.txt');
    assert.equal(Buffer.from(store.file(contact.id,messages[0].files[0].id).content).toString(),'original draft attachment');
    assert.deepEqual(files,[]);
  } finally { store.close(); }
});

test('Electron on Mac waits for an email before quitting and records the result', {
  skip:process.platform !== 'darwin' || !process.env.DIALOG_TEST_ELECTRON || !process.env.BROWSER_DRIVER, timeout:50_000,
}, async t => {
  const { _electron } = await import(process.env.BROWSER_DRIVER);
  for (const [result,expected] of [
    ['accepted','sent'],['refused','draft'],['lost','uncertain'],['no reply','uncertain'],['keep waiting','sent'],
  ]) {
    await t.test(result, async t => {
      const root = temp(t);
      await prepareRussianDesktop(root);
      const app = await _electron.launch({
        executablePath:(await import('electron')).default,
        args:['--use-mock-keychain',fileURLToPath(new URL('./test-fixtures/desktop-mail.mjs',import.meta.url))],
        env:{ ...process.env, DIALOG_DESKTOP_TEST_ROOT:root },
      });
      const child = app.process();
      t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
      const page = await app.firstWindow();
      page.setDefaultTimeout(5000);
      await page.locator('#settings-open').waitFor();
      const contact = await page.evaluate(async () => {
        const post = async (path,body) => {
          const res = await fetch('/api'+path,{ method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body) });
          if (!res.ok) throw new Error(await res.text());
          return res.json();
        };
        await post('/email/connect',{ address:'owner@example.com',password:'test-only',imapHost:'imap.example.com',smtpHost:'smtp.example.com' });
        return post('/contacts',{ name:'Test reply',email:'test@example.com',left_lang:'ru',right_lang:'ru' });
      });
      await page.locator('#chat-list').getByText('Test reply',{exact:true}).click();
      await page.locator('#compose-text').fill('Тест письма при выходе');
      await page.getByRole('button',{name:'Отправить',exact:true}).click();
      await page.waitForFunction(async id => (await (await fetch('/api/chats/'+id)).json()).messages[0]?.state === 'sending',contact.id);
      await app.evaluate(({app,dialog}) => {
        dialog.showMessageBox = async (_window,options) => {
          app.quitPrompt = options.message;
          return new Promise(resolve => { app.answerQuit = response => resolve({response}); });
        };
      });
      const exit = once(child,'exit');
      await app.evaluate(({app}) => app.quit());
      assert.equal(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].isVisible()),true);
      if (result === 'no reply' || result === 'keep waiting') {
        for (let i = 0; i < 110 && !await app.evaluate(({app}) => !!app.quitPrompt); i++) await delay(100);
        assert.equal(await app.evaluate(({app}) => app.quitPrompt),'Ответ об отправке пока не получен.');
        assert.equal(await app.evaluate(({app}) => app.testMail.attempts),1);
        if (result === 'no reply') await app.evaluate(({app}) => app.answerQuit(1));
        else {
          await app.evaluate(({app}) => { app.answerQuit(0); app.testMail.resolve('accepted'); });
          await page.getByRole('img',{name:'Отправлено',exact:true}).waitFor();
          assert.equal(await app.evaluate(({app}) => app.testMail.attempts),1);
          await app.evaluate(({app}) => app.quit()).catch(error => {
            if (!/closed|destroyed/.test(error.message)) throw error;
          });
        }
      } else {
        await app.evaluate(({app},outcome) => app.testMail.resolve(outcome),result);
      }
      assert.deepEqual(await Promise.race([exit,delay(5000,'quit did not finish',{ref:false})]),[0,null]);
      const db = new DatabaseSync(workspaceFile(join(root,'Profile')),{ readOnly:true });
      try {
        const rows = db.prepare('SELECT state,left_text FROM messages WHERE contact=?').all(contact.id);
        assert.deepEqual(rows.map(row => [row.state,row.left_text]),[[expected,'Тест письма при выходе']]);
      } finally { db.close(); }
    });
  }
});

test('Mac microphone test and voice recording use the chosen input without Whisper or any account',
  { skip:process.platform !== 'darwin' || !process.env.DIALOG_TEST_ELECTRON || !process.env.BROWSER_DRIVER, timeout:30000 }, async t => {
  const root = temp(t);
  await prepareRussianDesktop(root);
  const app = await launchDesktop(root,['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']);
  t.after(() => app.close());
  assert.equal(await app.evaluate(({app}) => app.commandLine.hasSwitch('use-fake-device-for-media-stream')),true);
  const page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  const unexpected = [];
  page.on('request',r => { if (/\/(send|translate|dictation|voice\/test)$/.test(r.url())) unexpected.push(r.url()); });
  await page.locator('#settings-open').click();
  await page.locator('#mic-test').click();
  await page.locator('#mic-meter [data-lit]').first().waitFor({state:'attached'});
  await page.locator('#mic-test').click();
  await page.locator('#mic-result[data-phase=success]').waitFor();
  assert.match(await page.locator('#mic-result').textContent(),/Звук есть/);
  await page.locator('#mic-done').click();
  const id = await page.evaluate(() => fetch('/api/contacts',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({name:'Голос',number:'+12025550101',right_lang:'ru'})}).then(r => r.json()).then(c => c.id));
  await page.locator('#chat-list').getByText('Голос',{exact:true}).click();
  await page.locator('#right-lang').selectOption('es');
  await page.getByRole('button',{name:'Начать диктовку'}).click();
  assert.ok(await page.locator('#mic-error').isVisible());
  await page.locator('#right-lang').selectOption('ru');
  await page.getByRole('button',{name:'Записать голосовое'}).waitFor();
  await page.locator('#compose-mic').click();
  await page.waitForFunction(() => [...document.querySelectorAll('#mic-wave i')].some(bar => bar.offsetHeight > 3));
  await page.locator('#mic-stop').click();
  await page.locator('#voice-preview .voice-play').waitFor();
  await page.locator('#create-draft[data-ready]').waitFor();
  const rows = await page.evaluate(id => fetch('/api/chats/'+id).then(r=>r.json()).then(c=>c.messages),id);
  assert.deepEqual(rows.map(m => [m.voice_state,m.state]),[['audio','draft']]);
  assert.deepEqual(unexpected,[]);
});

test('Electron opens the protected board and restores an older Workspace backup through its native buttons',
  { skip:!process.env.DIALOG_TEST_ELECTRON || !process.env.BROWSER_DRIVER, timeout:30_000 }, async t => {
  const root = temp(t), archive = join(root,'saved.dialog-backup');
  await prepareRussianDesktop(root);
  const app = await launchDesktop(root);
  t.after(() => app.close());
  const page = await app.firstWindow();
  await page.locator('.toolbar #pipeline-layout').waitFor();
  assert.equal(await page.title(),'SameReply');
  assert.deepEqual(await app.evaluate(({ app, Menu }) => [app.getName(), app.getPath('userData'),
    process.platform === 'darwin' && Menu.getApplicationMenu().items[0].label]),
  [reviewBundle || process.platform === 'win32' ? 'SameReply' : 'Dialog',root,process.platform === 'darwin' && 'SameReply']);
  if (reviewBundle) assert.equal(await app.evaluate(() => process.mas),true);
  if (brandedExecutable?.endsWith('/MacOS/SameReply')) {
    assert.deepEqual(await app.evaluate(({app}) => [process.arch,app.isPackaged,app.getAppPath()]),
      ['arm64',true,join(brandedExecutable,'../../Resources/app')]);
  }
  const aboutButton = page.getByRole('button',{ name:'О SameReply',exact:true });
  await aboutButton.click();
  const about = page.getByRole('dialog',{ name:'SameReply' });
  let expectedVersion = packageInfo.version;
  if (brandedExecutable) {
    const build = JSON.parse(readFileSync(join(brandedExecutable,'../../Resources/app/package.json'),'utf8'));
    assert.equal(build.version,packageInfo.version);
    assert.match(build.sourceRevision,/^[a-f0-9]{40}$/);
    if (build.devBuild) expectedVersion += ' · '+build.devBuild+' · '+build.sourceRevision.slice(0,7);
  }
  await about.getByText(expectedVersion,{ exact:true }).waitFor();
  await about.getByText('Сергей Оселедчик',{ exact:true }).waitFor();
  assert.equal(await about.locator('img').evaluate(el => el.naturalWidth > 0),true);
  await app.evaluate(({ shell, app }) => {
    shell.openExternal = async url => { app.supportLinkForTest = url; };
  });
  const boardURL = page.url();
  if (reviewBundle) {
    assert.equal(await about.locator('#about-license').isVisible(),false);
    assert.equal(await page.locator('#store-settings').getAttribute('hidden'),null);
  } else {
    const supportLink = about.getByRole('button',{ name:'SameReply Plus',exact:true });
    await supportLink.focus();
    await page.keyboard.press('Enter');
    await page.locator('#license-key').waitFor();
    assert.equal(await page.locator('#license-checkout').isVisible(),false);
    assert.equal(await app.evaluate(({ app }) => app.supportLinkForTest),undefined);
    await page.locator('#delay-close').click();
  }
  assert.equal(page.url(),boardURL);
  await page.keyboard.press('Escape');
  await about.waitFor({ state:'hidden' });
  assert.equal(await aboutButton.evaluate(el => el === document.activeElement),true);
  if (process.platform === 'darwin') {
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items[0].submenu.items[0].click());
    await about.getByRole('button',{ name:'Закрыть' }).click();
    await about.waitFor({ state:'hidden' });
  }
  assert.equal((await fetch(new URL('/api/board',page.url()))).status,403);
  await app.evaluate(({ dialog },path) => {
    dialog.showSaveDialog = async () => ({ canceled:false, filePath:path });
    dialog.showOpenDialog = async () => ({ canceled:false, filePaths:[path] });
    dialog.showMessageBox = async (window,options) => {
      // Flush at the same boundary as pagehide: the restored server is already accepting requests.
      if (options.type === 'info') await window.webContents.executeJavaScript('window.saveSameReplyDrafts()');
      return { response:1 };
    };
  },archive);
  const create = (name,number) => page.evaluate(async ([name,number]) => {
    const res = await fetch('/api/contacts',{ method:'POST', headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify({name,number}) });
    if (!res.ok) throw new Error('Contact creation failed: ' + res.status);
    return res.json();
  },[name,number]);
  const before = await create('Before backup','+12025550102');
  const draft = await page.evaluate(async id => {
    const res = await fetch('/api/contacts/'+id+'/draft',{ method:'POST',headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify({ text:'Draft from the backup' }) });
    return res.json();
  },before.id);
  assert.equal(draft.left_text,'Draft from the backup');
  await page.getByRole('button',{ name:'Настройки' }).click();
  await page.getByRole('button',{ name:'Сделать резервную копию' }).click();
  await page.getByText('Резервная копия сохранена.',{ exact:false }).waitFor();
  simulateOlderBackup(archive);
  const oldArchive = readFileSync(archive);
  await page.keyboard.press('Escape');
  assert.ok((await create('After backup','+12025550103')).id);
  const editor = page.locator('#compose-text');
  const readDrafts = () => page.evaluate(async id => (await (await fetch('/api/chats/'+id)).json()).messages,before.id);
  async function editWithoutSaving(text) {
    await page.getByRole('button',{ name:'Список',exact:true }).click();
    await page.locator('#chat-list').getByRole('button',{ name:/Before backup/ }).click();
    await page.waitForFunction(() => document.querySelector('#compose-text').value === 'Draft from the backup');
    await page.evaluate(() => {
      const setTimer = window.setTimeout.bind(window);
      // Keep this edit local until the restore/reload triggers the pending flush.
      window.setTimeout = (callback,ms,...args) => setTimer(callback,ms === 300 ? 30_000 : ms,...args);
    });
    await editor.fill(text);
    assert.equal(await page.locator('#compose-save-status').textContent(),'Сохраняем черновик…');
  }
  await editWithoutSaving('Unsaved edit from before the restore');
  await page.getByRole('button',{ name:'Настройки' }).click();
  const reloaded = page.waitForEvent('load');
  await page.getByRole('button',{ name:'Восстановить из копии' }).click();
  await reloaded;
  await page.getByText('Before backup',{ exact:true }).waitFor();
  const contacts = await page.evaluate(async () => (await (await fetch('/api/board')).json()).contacts);
  assert.deepEqual(contacts.map(c => c.name),['Before backup']);
  const restoredDrafts = await readDrafts();
  assert.deepEqual(restoredDrafts.map(row => [row.id,row.revision,row.left_text]),[[draft.id,draft.revision,'Draft from the backup']]);
  assert.deepEqual(readFileSync(archive),oldArchive);
  await app.evaluate(({ dialog },path) => {
    dialog.showOpenDialog = async () => ({ canceled:false,filePaths:[path] });
  },join(root,'does-not-exist.dialog-backup'));
  const after = 'Keep this draft if restore fails';
  await editWithoutSaving(after);
  await page.getByRole('button',{ name:'Настройки' }).click();
  await page.getByRole('button',{ name:'Восстановить из копии' }).click();
  await page.getByText('Копию не удалось восстановить. Рабочая база не заменена.',{exact:false}).waitFor();
  await page.waitForFunction(() => document.querySelector('#compose-save-status').textContent === 'Черновик сохранён');
  assert.equal(await editor.inputValue(),after);
  assert.equal((await readDrafts())[0].left_text,after);
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'Настройки'}).click();
  await page.getByRole('button',{name:'Настроить переводчик'}).click();
  const wizard = page.locator('#openai-dialog');
  for (const provider of ['OpenAI','Claude','Gemini']) {
    await wizard.getByRole('radio',{name:'Свой ключ API '+provider}).waitFor();
  }
  await wizard.getByRole('radio',{name:'Свой ключ API Claude'}).check();
  await wizard.getByRole('button',{name:'Далее'}).click();
  assert.equal(await wizard.getByLabel('Свой API-ключ').getAttribute('type'),'password');
  await wizard.getByRole('button',{name:'Назад'}).click();
  await wizard.getByRole('radio',{name:'Свой ключ API Gemini'}).check();
  await wizard.getByRole('button',{name:'Далее'}).click();
  assert.equal(await wizard.getByRole('link',{name:'Где взять API-ключ?'}).getAttribute('href'),'https://aistudio.google.com/api-keys');
});
