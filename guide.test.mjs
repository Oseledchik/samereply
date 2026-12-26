import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openStore } from './store.mjs';
import { prepareWorkspace, workspaceFile } from './workspace.mjs';
import { guideLessons, guideProgress } from './public/guide-content.js';
import { tourSteps, tips } from './public/tour-content.js';
import { placeCoach } from './public/coach.js';
import { interfaceLanguages } from './public/i18n.js';

function temp(t) {
  const root = mkdtempSync(join(tmpdir(),'samereply-guide-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  return root;
}

test('only a new profile is eligible for the welcome guide; upgrades and migration do not show it', async t => {
  const root = temp(t);
  const fresh = join(root,'fresh');
  const migrated = join(root,'migrated');
  const legacy = join(root,'legacy');
  const existing = join(root,'existing');
  const setting = profile => {
    const store = openStore(workspaceFile(profile));
    try { return store.getSetting('guide_state'); }
    finally { store.close(); }
  };
  mkdirSync(legacy);
  openStore(join(legacy,'dialog.sqlite')).close();
  mkdirSync(join(existing,'Workspace'),{recursive:true});
  openStore(workspaceFile(existing)).close();
  await prepareWorkspace(fresh,null);
  await prepareWorkspace(migrated,legacy);
  await prepareWorkspace(existing,null);
  assert.equal(setting(fresh),'welcome');
  assert.equal(setting(migrated),undefined);
  assert.equal(setting(existing),undefined);
});

test('all guide lessons have content in all interface languages and saved progress has valid lesson IDs', () => {
  assert.ok(guideLessons.length >= 12);
  assert.deepEqual(guideLessons.slice(0,5).map(item => item.id),['demo','languages','translator','whatsapp','reply']);
  for (const lesson of guideLessons) {
    assert.deepEqual(Object.keys(lesson.text).sort(),Object.keys(interfaceLanguages).sort());
    for (const strings of Object.values(lesson.text)) assert.ok(strings.length >= 3 && strings.every(Boolean));
  }
  assert.deepEqual(guideProgress({ lesson:'unknown',done:['groups','unknown','groups'] }),{ lesson:'demo',done:['groups'] });
  assert.deepEqual(tourSteps.map(step => step.id),['translator','languages','demo','whatsapp','reply','files','voice',
    'groups','contacts','email','link','board','backup','problems','plus']);
  assert.deepEqual(tourSteps.map(step => step.id).sort(),guideLessons.map(lesson => lesson.id).sort());
  for (const copy of [...tourSteps.map(step => step.titles),...Object.values(tips)]) {
    assert.deepEqual(Object.keys(copy).sort(),Object.keys(interfaceLanguages).sort());
    assert.ok(Object.values(copy).every(Boolean));
  }
});

const native = { skip:process.platform !== 'darwin' || !process.env.DIALOG_TEST_ELECTRON || !process.env.BROWSER_DRIVER, timeout:30000 };

async function nativeGuide(t) {
  const { _electron } = await import(process.env.BROWSER_DRIVER);
  const installed = process.env.SAMEREPLY_TOUR_APP;
  const executablePath = installed ? join(installed,'Contents/MacOS/SameReply') : (await import('electron')).default;
  const root = mkdtempSync(join(tmpdir(),'samereply-guide-ui-'));
  writeFileSync(join(root,'agy'),`#!${process.execPath}
const { createInterface } = require('node:readline');
let effort = 'low';
const configOptions = () => [
  { id:'model',type:'select',category:'model',currentValue:'gemini-test',options:[{value:'gemini-test',name:'Gemini Test'}] },
  { id:'think',type:'select',category:'thought_level',currentValue:effort,options:[{value:'low',name:'Low'},{value:'high',name:'High'}] },
];
const send = message => console.log(JSON.stringify({jsonrpc:'2.0',...message}));
createInterface({input:process.stdin}).on('line', line => {
  const { id,method,params } = JSON.parse(line);
  const reply = result => send({id,result});
  if (method === 'initialize') return reply({protocolVersion:1,authMethods:[{id:'oauth-personal'}]});
  if (method === 'authenticate') return reply({});
  if (method === 'session/new') return reply({sessionId:'test',configOptions:configOptions()});
  if (method === 'session/set_config_option') { effort = params.value; return reply({configOptions:configOptions()}); }
  if (method === 'session/prompt') {
    const { message } = JSON.parse(params.prompt[0].text);
    send({method:'session/update',params:{sessionId:'test',update:{sessionUpdate:'agent_message_chunk',
      content:{type:'text',text:JSON.stringify({translation:'Translated: '+message})}}}});
    return reply({stopReason:'end_turn'});
  }
  throw new Error('Unexpected request: '+method);
});`,{ mode:0o700 });
  let app;
  t.after(async () => {
    try { await app?.close(); }
    finally { rmSync(root,{recursive:true,force:true}); }
  });
  async function start() {
    app = await _electron.launch({ executablePath,args:installed ? [] : [fileURLToPath(new URL('./desktop.mjs',import.meta.url))],
      env:{ ...process.env,HOME:root,PATH:root+':'+process.env.PATH,DIALOG_DESKTOP_TEST_ROOT:root },timeout:10000 });
    const page = await app.firstWindow();
    page.setDefaultTimeout(5000);
    return page;
  }
  async function openDemo(action) {
    const opened = app.waitForEvent('window',{timeout:6000});
    await action();
    return opened;
  }
  return {
    start,openDemo,
    compact:() => app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(430,475)),
    widen:() => app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(1200,820)),
    async restart() { await app.close(); app = undefined; return start(); },
    help:() => app.evaluate(({Menu}) => {
      Menu.getApplicationMenu().items.find(item => item.role === 'help').submenu.items[0].click();
    }),
  };
}

const guideState = page => page.evaluate(async () => (await (await fetch('/api/guide')).json()).state);

async function checkLanguageLayout(page) {
  const layout = await page.locator('#language-dialog[open]').evaluate(dialog => {
    const list = dialog.querySelector('#fluent-languages');
    const controls = [...dialog.querySelectorAll('#language-form :is(h1, select, button)')];
    const bounds = dialog.getBoundingClientRect();
    const coach = dialog.querySelector('#context-coach:popover-open')?.getBoundingClientRect();
    const before = controls.map(el => el.getBoundingClientRect().top);
    list.scrollTop = list.scrollHeight;
    const last = [...list.querySelectorAll('label:not([hidden])')].at(-1).getBoundingClientRect();
    const visible = list.getBoundingClientRect();
    const result = {
      fits: dialog.scrollHeight <= dialog.clientHeight + 1 && bounds.top >= 0 && bounds.bottom <= innerHeight,
      clear: !coach || bounds.bottom <= coach.top || bounds.right <= coach.left,
      fixed: controls.every((el,i) => {
        const rect = el.getBoundingClientRect();
        return rect.top === before[i] && rect.top >= bounds.top && rect.bottom <= bounds.bottom;
      }),
      scrolled: list.scrollTop > 0 && last.top >= visible.top && last.bottom <= visible.bottom + 1,
    };
    list.scrollTop = 0;
    return result;
  });
  assert.deepEqual(layout,{fits:true,clear:true,fixed:true,scrolled:true});
}

test('Mac language settings keep primary language and actions visible without the guide', native, async t => {
  const run = await nativeGuide(t);
  const page = await run.start();
  await page.locator('#guide-later').click();
  await page.locator('#settings-open').click();
  await page.locator('#language-open').click();
  await checkLanguageLayout(page);
  await run.compact();
  await page.waitForFunction(() => innerWidth <= 430);
  await checkLanguageLayout(page);
  const last = page.locator('#fluent-languages label:not([hidden]) input').last();
  await last.check();
  const code = await last.inputValue();
  await page.locator('#language-form [type=submit]').click();
  await page.locator('#language-dialog').waitFor({state:'hidden'});
  await page.locator('#language-open').click();
  assert.equal(await page.locator('#fluent-'+code).isChecked(),true);
});

test('Mac board starts in List with icons and remembers Columns with the add button', native, async t => {
  const run = await nativeGuide(t);
  let page = await run.start();
  await page.locator('#welcome-language').selectOption('en');
  await page.getByRole('button',{ name:'Not now',exact:true }).click();
  await page.locator('#list-view').waitFor();
  for (const [id,label,pressed] of [['columns','Columns','false'],['list','List','true']]) {
    const button = page.getByRole('button',{ name:label,exact:true });
    assert.equal(await button.getAttribute('id'),'layout-'+id);
    assert.equal(await button.getAttribute('aria-pressed'),pressed);
    assert.equal(await button.locator('svg').isVisible(),true);
    assert.equal((await button.textContent()).trim(),'');
  }
  assert.equal(await page.locator('#lane-open').count(),0);
  const add = () => page.locator('.lane-add').first();
  assert.equal(await page.locator('.section-bar').isVisible(),false);
  await page.locator('.toolbar #pipeline-layout').waitFor();
  assert.equal(await page.locator('#needs-reply,#groups-open,.toolbar select').count(),0);
  assert.equal(await page.locator('#pipeline-open').innerText(),'Chats');
  for (const label of ['Help','Settings','New chat']) {
    const button = page.getByRole('button',{name:label,exact:true});
    assert.equal(await button.locator('svg').isVisible(),true);
    assert.equal((await button.textContent()).trim(),'');
    assert.ok((await button.getAttribute('title')).startsWith(label));
  }
  const search = page.getByRole('searchbox',{name:'Find a contact or message'});
  assert.equal(await page.locator('#list-tools #contact-open').isVisible(),true);
  assert.equal(await page.locator('#list-tools #search').isVisible(),true);
  await search.fill('Lucia');
  assert.equal(await add().isVisible(),false);
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/layout')
      && response.request().method() === 'POST' && response.ok()),
    page.getByRole('button',{ name:'Columns',exact:true }).click(),
  ]);
  await add().waitFor();
  assert.equal(await search.inputValue(),'Lucia');
  assert.equal(await page.locator('.toolbar #search').isVisible(),true);
  assert.equal(await page.locator('.toolbar #contact-open').isVisible(),true);
  await page.locator('#contact-open').click();
  await page.locator('#contact-dialog[open] #group-add').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#layout-list').click();
  assert.equal(await page.locator('#list-tools #search').inputValue(),'Lucia');
  await search.clear();
  await page.locator('#layout-columns').click();
  await add().waitFor();
  assert.equal(await add().getAttribute('title'),'Add column to the right');
  assert.deepEqual(await page.locator('.lane-tools').first().locator('button').allTextContents(),['−','✎','+']);
  await add().click();
  const dialog = page.locator('#lane-dialog');
  await dialog.getByText('New column',{ exact:true }).waitFor();
  await page.keyboard.press('Escape');
  await page.evaluate(() => localStorage.removeItem('dialog.pipeline-layout'));
  page = await run.restart();
  await add().waitFor();
  assert.equal(await page.locator('#layout-columns').getAttribute('aria-pressed'),'true');
});

async function setTestStatus(page,fields) {
  await page.evaluate(fields => {
    if (!window.testStatus) {
      const request = window.fetch.bind(window);
      window.fetch = async (url,options) => {
        const response = await request(url,options);
        if (url !== '/api/status' || !response.ok) return response;
        return Response.json({...await response.json(),...window.testStatus});
      };
    }
    window.testStatus = fields;
  },fields);
}

async function checkCoach(page,selector,copy) {
  const box = page.locator('#context-coach:popover-open');
  await box.waitFor();
  if (copy) await box.locator('#coach-message').getByText(copy,{exact:true}).waitFor();
  if (selector) await page.locator(selector+'[data-coach-focus]').waitFor();
  const info = await box.evaluate(async coach => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const target = document.querySelector('[data-coach-focus]');
    const rect = target.getBoundingClientRect(), area = coach.getBoundingClientRect();
    const modal = target.closest('dialog:modal')?.getBoundingClientRect();
    const action = coach.querySelector('#coach-next').getBoundingClientRect();
    return {
      target:target.id || target.className,
      visible:rect.bottom > (modal?.top ?? 0) && rect.top < (modal?.bottom ?? innerHeight) &&
        rect.left < innerWidth && rect.right > 0,
      clear:area.right <= rect.left || area.left >= rect.right || area.bottom <= rect.top || area.top >= rect.bottom,
      nearSettings:target.id !== 'settings-open' || (area.top >= rect.bottom && area.top - rect.bottom <= 16 &&
        area.left <= rect.left && area.right >= rect.right - 1),
      controls:area.left >= 0 && area.right <= innerWidth+1 && area.bottom <= innerHeight+1 &&
        action.top >= area.top && action.bottom <= area.bottom+1 && action.right <= area.right+1,
    };
  });
  assert.ok(info.visible && info.clear && info.controls && info.nearSettings,JSON.stringify(info));
}

async function checkFirstReply(board,run) {
  const actions = [];
  const watch = request => {
    const action = request.url().match(/\/api\/drafts\/[^/]+\/(translate|send)$/);
    if (action) actions.push(action[1]);
  };
  board.on('request',watch);
  await board.locator('#contact-open[data-coach-focus]').click();
  await board.locator('#contact-form [name=number]').fill('+12025550136');
  await board.locator('#contact-form .primary').click();
  const input = board.locator('#compose-text');
  await board.locator('#compose-text[data-coach-focus]').waitFor();
  await input.fill('Привет');
  const arrow = board.locator('#create-draft');
  const right = board.locator('#right-lang');
  assert.equal(await right.inputValue(),'');
  await board.locator('#reply-language-hint').getByText("Choose the contact's language first").waitFor();
  await arrow.click();
  assert.deepEqual(actions,[]);
  await board.locator('#right-lang[data-coach-focus]').waitFor();
  assert.equal(await right.evaluate(el => el === document.activeElement),true);
  const checkPosition = async () => {
    await checkCoach(board);
    const bounds = await board.locator('#chat .compose').evaluate(el => {
      const box = document.getElementById('context-coach').getBoundingClientRect();
      const compose = el.getBoundingClientRect();
      return {left:compose.left,top:compose.top,right:box.right,bottom:box.bottom,height:box.height};
    });
    assert.ok(bounds.right <= bounds.left || bounds.bottom <= bounds.top, JSON.stringify(bounds));
  };
  await checkPosition();
  await right.selectOption('es');
  await board.locator('#right-lang[data-saved="es"]').waitFor();
  await board.locator('#reply-language-hint').waitFor({state:'hidden'});
  const pending = Promise.withResolvers();
  await board.route('**/api/drafts/*/translate', async route => {
    await pending.promise;
    await route.continue();
  },{times:1});
  try {
    await arrow.click();
    await board.locator('#create-draft[aria-busy="true"]:disabled').waitFor();
    await input.press('Enter');
  } finally { pending.resolve(); }
  await board.locator('#create-draft[data-ready]').waitFor();
  assert.equal(await arrow.getAttribute('aria-busy'),'false');
  assert.equal(await board.locator('#compose-translation').inputValue(),'Translated: Привет');
  assert.deepEqual(actions,['translate']);
  await checkPosition();
  await run.compact();
  await board.waitForFunction(() => innerWidth <= 430);
  await checkPosition();
  await board.locator('#chat .chat-close').click();
  await run.widen();
  await board.waitForFunction(() => innerWidth >= 840);
  board.off('request',watch);
}

test('Mac tour walks through every step, dismisses unused windows and preserves unfinished forms', { ...native,timeout:45_000 }, async t => {
  const run = await nativeGuide(t);
  let board = await run.start();
  await board.locator('#welcome-guide').waitFor();
  await run.compact();
  await board.waitForFunction(() => innerWidth <= 430);
  assert.ok(await board.locator('#welcome-guide .welcome-actions').evaluate(actions => [...actions.children].every(button => {
    const {left,right} = button.getBoundingClientRect();
    return left >= 0 && right <= innerWidth;
  })));
  await board.locator('#welcome-language').selectOption('en');
  await board.locator('#guide-try').getByText('Try it',{exact:true}).waitFor();
  await board.locator('#guide-try').click();
  const wizard = board.locator('#openai-dialog[open]');
  const step = number => wizard.locator('#openai-step').getByText('Step '+number,{exact:true}).waitFor();
  const next = label => wizard.getByRole('button',{name:label,exact:true}).click();
  await step(1);
  assert.equal(await board.locator('#context-coach:popover-open').count(),0);
  assert.equal(await board.locator('#tour-demo-open').isVisible(),false);
  await run.widen();
  await wizard.getByRole('radio',{name:/Google Gemini/}).check();
  await next('Next');
  await step(2);
  await wizard.getByRole('button',{name:'Back',exact:true}).click();
  await step(1);
  await next('Next');
  await step(2);
  await next('Sign in with Google');
  await step(3);
  await wizard.locator('#openai-model').selectOption('gemini-test');
  await wizard.locator('#openai-effort').selectOption('high');
  await wizard.locator('#openai-next').click();
  await step(4);
  await wizard.getByText('✓ Test passed',{exact:true}).waitFor();
  await wizard.locator('#ai-share').check();
  await next('Done');
  await wizard.waitFor({state:'hidden'});
  await board.locator('#translator-badge').getByText('Gemini Test · High').waitFor();
  assert.equal(await board.locator('#translator-indicator').getAttribute('title'),'Antigravity · Gemini Test · High');
  await board.locator('#coach-count').getByText('Step 5',{exact:true}).waitFor();
  await board.locator('#settings-open[data-coach-focus]').waitFor();
  await board.waitForFunction(async () => (await (await fetch('/api/guide')).json()).tour === 'languages');
  assert.equal(await board.evaluate(async () => (await fetch('/api/guide/tour',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({step:'translator'}),
  })).status),200);
  board = await run.restart();
  await board.locator('#help-open').click();
  await board.locator('#help-tour').click();
  await board.locator('#coach-count').getByText('Step 5',{exact:true}).waitFor();
  assert.equal(await board.locator('#openai-dialog').isVisible(),false);
  const translationCalls = [];
  const recordTranslationCall = req => {
    if (new URL(req.url()).pathname.startsWith('/api/translation/')) translationCalls.push(req.method());
  };
  board.on('request',recordTranslationCall);
  const replay = board.locator('#openai-dialog[open]');
  const replayStep = number => replay.locator('#openai-step').getByText('Step '+number,{exact:true}).waitFor();
  await board.locator('#coach-prev').click();
  await replayStep(4);
  await replay.getByText('Antigravity · Gemini Test · High',{exact:true}).waitFor();
  for (const number of [3,2,1]) {
    await replay.getByRole('button',{name:'Back',exact:true}).click();
    await replayStep(number);
  }
  for (const number of [2,3,4]) {
    await replay.getByRole('button',{name:'Next',exact:true}).click();
    await replayStep(number);
  }
  await replay.getByRole('button',{name:'Done',exact:true}).click();
  await board.locator('#coach-count').getByText('Step 5',{exact:true}).waitFor();
  await board.locator('#help-open').click();
  await board.locator('#help-restart-tour').click();
  await board.locator('#coach-count').getByText('Step 5',{exact:true}).waitFor();
  assert.equal(await replay.isVisible(),false);
  const preserved = await board.evaluate(async () => (await (await fetch('/api/status')).json()).antigravity.selection);
  assert.deepEqual(preserved,{ model:'gemini-test',name:'Gemini Test',effort:'high' });
  assert.deepEqual(translationCalls,[]);
  board.off('request',recordTranslationCall);
  await board.locator('#settings-open[data-coach-focus]').click();
  await board.locator('#language-open[data-coach-focus]').waitFor();
  assert.equal(await board.locator('#settings #context-coach:popover-open').count(),1);
  await run.compact();
  await board.waitForFunction(() => innerWidth <= 430);
  await board.locator('#settings[data-coach-dock="bottom"]').waitFor();
  assert.ok(await board.locator('#settings').evaluate(el =>
    el.getBoundingClientRect().bottom <= document.getElementById('context-coach').getBoundingClientRect().top));
  await run.widen();
  await board.locator('#language-open[data-coach-focus]').click();
  await board.locator('#primary-language[data-coach-focus]').selectOption('pt');
  await board.locator('#fluent-fr').check();
  await board.route('**/api/languages',route => route.fulfill({status:503,json:{error:'Save failed'}}),{times:1});
  await board.locator('#coach-next').click();
  await board.locator('#language-form .form-error').waitFor();
  assert.equal(await board.locator('#coach-count').textContent(),'Step 5');
  assert.equal(await board.locator('#primary-language').inputValue(),'pt');
  assert.ok(await board.locator('#fluent-fr').isChecked());
  assert.equal(await board.evaluate(async () => (await (await fetch('/api/guide')).json()).tour),'languages');
  await board.locator('#coach-next').click();
  await board.locator('#language-dialog').waitFor({state:'hidden'});
  await board.locator('#coach-count').getByText('Step 6',{exact:true}).waitFor();
  await board.locator('#tour-demo-open[data-coach-focus]').waitFor();
  const preferences = await board.evaluate(async () => (await (await fetch('/api/languages')).json()));
  assert.equal(preferences.primary,'pt');
  assert.ok(preferences.fluent.includes('fr'));
  assert.equal(await board.locator('#settings').isVisible(),false);
  const demo = await run.openDemo(() => board.locator('#tour-demo-open').click());
  await demo.locator('#context-coach:popover-open').getByText(/Write a short phrase/).waitFor();
  assert.equal(await demo.locator('#review-samples button').count(),0);
  assert.equal(await demo.locator('#left-lang').inputValue(),'pt');
  assert.equal(await demo.locator('#right-lang').inputValue(),'es');
  const input = demo.locator('#compose-text');
  const right = demo.locator('#compose-translation');
  await input.fill('My train leaves at nine.');
  await demo.locator('#compose-translation[data-coach-focus]:not([readonly])').waitFor();
  assert.equal(await right.inputValue(),'Translated: My train leaves at nine.');
  await demo.locator('#coach-message').getByText(/You can edit it there/).waitFor();
  assert.ok(await demo.locator('#context-coach').evaluate(box => {
    const coach = box.getBoundingClientRect(), preview = document.getElementById('compose-preview').getBoundingClientRect();
    return coach.right <= preview.left || preview.right <= coach.left || coach.bottom <= preview.top || preview.bottom <= coach.top;
  }));
  await input.fill('My train leaves at ten.');
  await demo.locator('#context-coach:popover-open').getByText(/arrow is blue again/).waitFor();
  await demo.locator('#create-draft:not([data-ready])').click();
  await demo.locator('#create-draft[data-ready]').waitFor();
  assert.equal(await right.inputValue(),'Translated: My train leaves at ten.');
  await input.fill('');
  await demo.locator('#compose-preview').waitFor({state:'hidden'});
  await input.fill('I will take the bus instead.');
  await demo.locator('#create-draft:not([data-ready])').click();
  await demo.locator('#compose-translation:not([readonly])').waitFor();
  await right.fill('Edited: I will take the bus instead.');
  await right.press('Enter');
  await demo.locator('#context-coach:popover-open').getByText(tips.demoSent.en,{exact:true}).waitFor();
  await demo.locator('#review-title[data-coach-focus]').waitFor();
  await demo.locator('#messages').getByText('Edited: I will take the bus instead.',{exact:true}).waitFor();
  await demo.locator('#left-lang').selectOption('fr');
  await demo.locator('#right-lang').selectOption('pt');
  await demo.locator('#left-lang[data-saved="fr"]').waitFor();
  await demo.locator('#right-lang[data-saved="pt"]').waitFor();
  const closed = demo.waitForEvent('close');
  await demo.locator('#coach-next').click();
  await closed;
  await board.locator('#coach-count').getByText('Step 7',{exact:true}).waitFor();
  await checkCoach(board,'#settings-open',tips.waOpen.en);
  await board.locator('#settings-open[data-coach-focus]').click();
  await board.locator('#wa-connect[data-coach-focus]').waitFor();
  assert.ok(await board.locator('#settings').evaluate(el =>
    el.getBoundingClientRect().right <= document.getElementById('context-coach').getBoundingClientRect().left));
  await board.locator('#welcome-guide').waitFor({state:'hidden'});
  assert.equal(await guideState(board),'later');
  assert.deepEqual(await board.evaluate(async () => (await (await fetch('/api/board')).json()).contacts),[]);
  await board.locator('#coach-next').click();
  await board.locator('#coach-message').getByText(tips.noChannel.en,{exact:true}).waitFor();
  await board.locator('#coach-prev').click();
  await board.locator('#settings [data-close]').first().click();
  await board.locator('#settings-open[data-coach-focus]').waitFor();
  await setTestStatus(board,{whatsapp:{state:'connected',number:'12025550136'}});
  await board.locator('#settings-open').click();
  await board.locator('#wa-status[data-coach-focus]').waitFor();
  await board.locator('#coach-message').getByText(tips.waDone.en,{exact:true}).waitFor();
  await board.locator('#coach-next').click();
  assert.equal(await board.locator('#settings').isVisible(),false);
  await board.locator('#contact-open[data-coach-focus]').click();
  await board.locator('#contact-form [name="number"][data-coach-focus]').waitFor();
  await board.locator('#coach-next').click();
  await board.locator('#contact-dialog').waitFor({state:'hidden'});
  await board.locator('#coach-prev').click();
  await checkFirstReply(board,run);
  await board.locator('#coach-next').click();
  const filesDemo = await run.openDemo(() => board.locator('#tour-demo-open[data-coach-focus]').click());
  await filesDemo.locator('#compose-attach[data-coach-focus]').waitFor();
  await filesDemo.locator('#files-input').setInputFiles({name:'demo.txt',mimeType:'text/plain',buffer:Buffer.from('Practice only')});
  await filesDemo.locator('#compose-files').getByText('demo.txt').waitFor();
  await filesDemo.locator('#create-draft:not([data-ready])').click();
  await filesDemo.locator('#coach-message').getByText(tips.fileReady.en,{exact:true}).waitFor();
  await filesDemo.locator('#compose-preview-files[data-coach-focus]').waitFor();
  await filesDemo.locator('#create-draft[data-ready]').click();
  await filesDemo.locator('#messages').getByText('demo.txt',{exact:true}).waitFor();
  const filesClosed = filesDemo.waitForEvent('close');
  await filesDemo.locator('#coach-next').click();
  await filesClosed;
  await board.locator('#coach-count').getByText('Step 10',{exact:true}).waitFor();
  if (process.arch === 'arm64') {
    await board.locator('#voice-install[data-coach-focus]').waitFor();
    assert.equal((await board.evaluate(async () => (await (await fetch('/api/status')).json()).voiceInstall)),'idle');
  }
  await board.locator('#coach-prev').click();
  const skippedFiles = await run.openDemo(() => board.locator('#tour-demo-open[data-coach-focus]').click());
  await skippedFiles.locator('#coach-next').click();
  await board.locator('#coach-count').getByText('Step 10',{exact:true}).waitFor();
  await board.locator('#coach-next').click();
  await board.locator('#contact-open[data-coach-focus]').click();
  await board.route('**/api/whatsapp/groups/list',route => route.fulfill({
    json:[{jid:'12345@g.us',name:'Test group'}],
  }));
  await board.locator('#group-add[data-coach-focus]').click();
  await board.locator('#group-choice[data-coach-focus]').waitFor();
  await board.locator('#coach-next').click();
  await board.locator('#contact-dialog').waitFor({state:'hidden'});
  await board.locator('#address-book-open[data-coach-focus]').click();
  await board.locator('#book-import-wa[data-coach-focus]').waitFor();
  await board.locator('#book-import-file').click();
  await board.locator('#book-file-choose[data-coach-focus]').waitFor();
  await board.locator('#coach-next').click();
  await board.locator('#book-file-dialog').waitFor({state:'hidden'});
  await board.locator('#settings-open[data-coach-focus]').click();
  await board.locator('#email-open[data-coach-focus]').click();
  const email = board.locator('#email-dialog');
  const address = email.locator('[name="address"]');
  await address.fill('unfinished');
  await board.locator('#coach-next').click();
  assert.equal(await email.isVisible(),true);
  assert.equal(await address.inputValue(),'unfinished');
  assert.equal(await board.locator('#context-coach:popover-open').count(),0);
  assert.equal(await board.evaluate(async () => (await (await fetch('/api/guide')).json()).tour),'email');
  await email.locator('[data-close]').click();
  await board.locator('#coach-count').getByText('Step 14',{exact:true}).waitFor();
  await board.locator('#pipeline-open[data-coach-focus]').click();
  assert.equal(await board.locator('#settings').isVisible(),false);
  await board.locator('.chat-list-row[data-coach-focus]').first().waitFor();
  await board.locator('#coach-message').getByText(tips.linkBoard.en,{exact:true}).waitFor();
  await board.locator('#coach-next').click();
  await board.locator('#pipeline-layout[data-coach-focus]').waitFor();
  await board.locator('#coach-next').click();
  await board.locator('#settings-open[data-coach-focus]').click();
  await board.locator('#workspace-save[data-coach-focus]').waitFor();
  await board.locator('#coach-prev').click();
  await board.locator('#pipeline-layout[data-coach-focus]').waitFor();
  assert.equal(await board.locator('#settings').isVisible(),false);
  await board.locator('#coach-next').click();
  await board.locator('#settings-open[data-coach-focus]').click();
  await board.locator('#workspace-save[data-coach-focus]').waitFor();
  await board.locator('#coach-next').click();
  await board.locator('#help-open[data-coach-focus]').waitFor();
  assert.equal(await board.locator('#settings').isVisible(),false);
  await board.locator('#coach-next').click();
  await board.locator('#coach-title').getByText(tourSteps.at(-1).titles.en,{exact:true}).waitFor();
  for (let index = tourSteps.length - 2; index >= 1; index--) {
    await board.locator('#coach-prev').click();
    await board.locator('#coach-title').getByText(tourSteps[index].titles.en,{exact:true}).waitFor();
    await checkCoach(board);
  }
  for (let index = 2; index < tourSteps.length; index++) {
    await board.locator('#coach-next').click();
    await board.locator('#coach-title').getByText(tourSteps[index].titles.en,{exact:true}).waitFor();
    await checkCoach(board);
  }
  await board.locator('#coach-next').click();
  await board.locator('#context-coach:popover-open').waitFor({state:'hidden'});
  await board.waitForFunction(async () => (await (await fetch('/api/guide')).json()).tour === 'done');
});

for (const locale of Object.keys(interfaceLanguages)) {
  for (const connected of [false,true]) {
    test('Mac 18-step tutorial '+locale+(connected ? ' with test connections' : ' without connections'),native,async t => {
      const run = await nativeGuide(t);
      const board = await run.start();
      const click = id => board.locator('#'+id).click();
      const cue = (selector,key) => checkCoach(board,selector,tips[key][locale]);
      const unexpected = [];
      board.on('request',req => {
        if (/\/(send|install|connect|import)$/.test(new URL(req.url()).pathname)) unexpected.push(req.url());
      });
      await setTestStatus(board,connected ? {
        whatsapp:{state:'connected',number:'12025550136'}, email:{state:'connected',address:'test@example.invalid'},
        voiceReady:true,voiceInstall:'ready',
      } : {voiceReady:false,voiceInstall:locale === 'fr' ? null : 'idle'});
      await board.locator('#welcome-language').selectOption(locale);
      await board.waitForFunction(language => document.documentElement.lang.split('-')[0] === language,locale);
      await run.compact();
      await board.waitForFunction(() => innerWidth <= 430);
      await click('guide-try');
      const wizard = board.locator('#openai-dialog[open]');
      // A local test service lets us reach 3 and 4 even when we skip saving the connection.
      await wizard.locator('#antigravity-method input').check();
      for (const key of ['provider','signIn','model','consent']) {
        await wizard.locator('#openai-tour-hint').getByText(tips[key][locale],{exact:true}).waitFor();
        if (key === 'model') await wizard.locator('#openai-model').selectOption('gemini-test');
        if (key === 'consent') {
          const result = wizard.locator('#openai-result');
          await result.waitFor();
          assert.equal(await result.locator('[data-policy]').getAttribute('href'),
            'https://samereply.com/'+(locale==='en'?'':locale+'/')+'privacy');
          assert.equal(await wizard.locator('#openai-next').isDisabled(),true);
          if (connected) await wizard.locator('#ai-share').check();
        }
        const button = key === 'consent' && !connected ? 'openai-tour-skip' : 'openai-next';
        assert.ok(await wizard.locator('#'+button).evaluate(el => {
          const rect = el.getBoundingClientRect();
          return rect.top >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth;
        }),locale+' '+key);
        await click(button);
      }
      await wizard.waitFor({state:'hidden'});
      for (const step of tourSteps.slice(1)) {
        await board.locator('#context-coach:popover-open #coach-title').getByText(step.titles[locale],{exact:true}).waitFor();
        await checkCoach(board);
        switch (step.id) {
          case 'languages': {
            await cue('#settings-open','openLanguages');
            await click('settings-open');
            await cue('#language-open','chooseLanguages');
            await click('language-open');
            await cue('#primary-language','languages');
            await board.locator('#primary-language').selectOption('ru');
            await checkLanguageLayout(board);
            await run.widen();
            await board.locator('#language-dialog[data-coach-dock="side"]').waitFor();
            await checkLanguageLayout(board);
            await board.locator('#fluent-en').check();
            await run.compact();
            await board.locator('#language-dialog[data-coach-dock="bottom"]').waitFor();
            await click(locale === 'en' ? 'language-form [type=submit]' : 'coach-next');
            await board.locator('#language-dialog').waitFor({state:'hidden'});
            const prefs = await board.evaluate(async () => (await (await fetch('/api/languages')).json()));
            assert.deepEqual(prefs,{primary:'ru',fluent:['en']});
            continue;
          }
          case 'demo':
            if (connected) {
              await cue('#tour-demo-open','demo');
              const demo = await run.openDemo(() => click('tour-demo-open'));
              await checkCoach(demo,'#compose-text',tips.write[locale]);
              assert.equal(await demo.locator('#left-lang').inputValue(),'ru');
              await demo.locator('#compose-text').fill('Привет');
              await demo.locator('#create-draft').click();
              await checkCoach(demo,'#compose-translation',tips.edit[locale]);
              await demo.locator('#compose-translation').fill('Hola');
              await demo.locator('#compose-translation').press('Enter');
              await checkCoach(demo,'#review-title',tips.demoSent[locale]);
              await demo.locator('#coach-next').click();
              continue;
            }
            await cue('#openai-open','noDemo');
            break;
          case 'whatsapp':
            if (connected) {
              await cue('#settings-open','waDone');
              await click('settings-open');
              await cue('#wa-status','waDone');
            } else await cue('#wa-connect','waStart');
            break;
          case 'reply':
            if (!connected) await cue('#wa-connect','noChannel');
            else {
              await cue('#contact-open','openChat');
              await click('contact-open');
              await cue('#contact-form [name=number]','newContact');
              await board.locator('#contact-form [name=number]').fill('+12025550143');
              await board.locator('#contact-language').selectOption('ru');
              await click('contact-form .primary');
              await cue('#compose-text','direct');
              await board.locator('#compose-text').fill('Привет');
              await cue('#compose-text','direct');
              await board.locator('#compose-text').fill('');
              await click('chat .chat-close');
            }
            break;
          case 'files':
            if (!connected) await cue('#openai-open','filesInfo');
            else {
              await cue('#tour-demo-open','filesOpen');
              const files = await run.openDemo(() => click('tour-demo-open'));
              await checkCoach(files,'#compose-attach',tips.attach[locale]);
              await files.locator('#files-input').setInputFiles({name:'demo.txt',mimeType:'text/plain',buffer:Buffer.from('test')});
              await checkCoach(files,'#create-draft',tips.attached[locale]);
              await files.locator('#create-draft').click();
              await checkCoach(files,'#compose-preview-files',tips.fileReady[locale]);
              await files.locator('#coach-next').click();
              continue;
            }
            break;
          case 'voice':
            if (connected) await cue('#mic-test','voiceReady');
            else if (locale === 'fr') await cue('#pipeline-open','listen');
            else await cue('#voice-install','voice');
            break;
          case 'groups':
            if (connected) {
              await cue('#contact-open','groups');
              await click('contact-open');
              await cue('#group-add','groupAdd');
              await board.route('**/api/whatsapp/groups/list',route => route.fulfill({json:[{jid:'12345@g.us',name:'Test group'}]}));
              await click('group-add');
              await cue('#group-choice','groupChoose');
            } else await cue(locale === 'fr' ? '#settings-open' : '#wa-connect','groupsNeedWA');
            break;
          case 'contacts':
            await click('address-book-open');
            if (connected) await cue('#book-import-wa','importWA');
            else await cue('#book-import-file','importFile');
            await click('book-import-file');
            await cue('#book-file-choose','chooseFile');
            break;
          case 'email':
            await cue('#settings-open',connected ? 'mailDone' : 'mail');
            await click('settings-open');
            if (connected) await cue('#email-status','mailDone');
            else {
              await cue('#email-open','mailOpen');
              await click('email-open');
              await cue('#email-dialog [name=address]','mailForm');
            }
            break;
          case 'link':
            await cue('#pipeline-open','linkBoard');
            await click('pipeline-open');
            if (connected) {
              await cue('.chat-list-row','linkBoard');
              await board.locator('.chat-list-row').first().click();
              await cue('#add-email','link');
              const email = 'second@example.invalid';
              assert.ok(await board.evaluate(async email => (await fetch('/api/contacts',{
                method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email}),
              })).ok,email));
              await click('add-email');
              await cue('#address-form input','address');
              await board.locator('#address-form input').fill(email);
              await click('address-form .primary');
              await cue('#merge-match','merge');
              assert.ok((await board.locator('#merge-match').textContent()).includes(email));
              await click('merge-cancel');
              await cue('#address-form input','address');
              await click('address-form [data-close]');
              await click('chat .chat-close');
            } else await cue('#pipeline-open','linkEmpty');
            break;
          case 'board':
            await cue('#pipeline-layout','board');
            break;
          case 'backup':
            await click('settings-open');
            await cue('#workspace-save','saveBackup');
            break;
          case 'problems':
            await cue('#help-open','help');
            if (connected) {
              await click('help-open');
              await board.locator('#help-guide[open]').waitFor();
              await board.keyboard.press('Escape');
              continue;
            }
            break;
          case 'plus':
            await click('settings-open');
            await board.locator('#phone-connect[data-coach-focus]').waitFor();
            await checkCoach(board);
            break;
        }
        await click('coach-next');
      }
      await board.waitForFunction(async () => (await (await fetch('/api/guide')).json()).tour === 'done');
      assert.equal(await board.evaluate(async () => (await (await fetch('/api/status')).json()).translatorReady),connected);
      assert.deepEqual(unexpected,[]);
    });
  }
}

test('Mac tour resumes group selection when WhatsApp becomes ready during this step',native,async t => {
  const run = await nativeGuide(t);
  const page = await run.start();
  await setTestStatus(page,{voiceInstall:'idle',whatsapp:{state:'idle'}});
  await page.locator('#welcome-language').selectOption('en');
  await page.locator('#guide-try').click();
  await page.locator('#openai-tour-skip').click();
  for (let step=5;step<11;step++) {
    await page.locator('#coach-count').getByText('Step '+step,{exact:true}).waitFor();
    await page.locator('#coach-next').click();
  }
  await checkCoach(page,'#wa-connect',tips.groupsNeedWA.en);
  await setTestStatus(page,{whatsapp:{state:'connected',number:'12025550136'}});
  // Trigger the same status refresh as a channel event, without connecting a phone.
  await page.evaluate(() => fetch('/api/layout',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({layout:'list'})}).then(r => r.json()));
  await checkCoach(page,'#contact-open',tips.groups.en);
  assert.equal(await page.locator('#settings').isVisible(),false);
});

test('Mac resumes the tutorial from Help after restarting, without a banner above the board', native, async t => {
  const run = await nativeGuide(t);
  let board = await run.start();
  await board.locator('#welcome-language').selectOption('en');
  await board.locator('#guide-later').getByText('Not now',{exact:true}).waitFor();
  await board.locator('#guide-later').click();
  await board.locator('#welcome-guide').waitFor({state:'hidden'});
  assert.equal(await guideState(board),'later');
  const noBanner = async id => {
    assert.equal(await board.locator('#guide-link').count(),0);
    await board.locator('#'+id).waitFor();
    assert.ok(await board.evaluate(id => {
      const toolbar = document.querySelector('.toolbar');
      const gap = document.getElementById(id).getBoundingClientRect().top - toolbar.getBoundingClientRect().bottom;
      return gap >= 0 && gap <= 12 && !document.querySelector('.section-bar').checkVisibility();
    },id));
  };
  await noBanner('list-view');
  await board.locator('#layout-columns').click();
  await noBanner('board');
  board = await run.restart();
  await noBanner('board');
  assert.equal(await board.locator('#welcome-guide').isVisible(),false);
  await board.locator('#help-open').click();
  await board.locator('#help-tour').getByText('Open tips',{exact:true}).click();
  await board.locator('#openai-dialog[open]').waitFor();
  await board.locator('#openai-tour-skip').click();
  await board.locator('#coach-count').getByText('Step 5',{exact:true}).waitFor();
  await board.locator('#coach-next').click();
  await board.locator('#coach-count').getByText('Step 6',{exact:true}).waitFor();
  await board.waitForFunction(async () => (await (await fetch('/api/guide')).json()).tour === 'demo');
  await board.locator('#coach-hide').click();
  await noBanner('board');
  board = await run.restart();
  await noBanner('board');
  await board.locator('#help-open').click();
  await board.locator('#help-tour').getByText('Continue tour',{exact:true}).click();
  await board.locator('#coach-count').getByText('Step 6',{exact:true}).waitFor();
  assert.equal(await board.locator('#openai-dialog').isVisible(),false);
});

test('Mac Do not show again persists but Help still opens the demo', native, async t => {
  const run = await nativeGuide(t);
  let board = await run.start();
  await board.locator('#guide-hide').click();
  await board.locator('#welcome-guide').waitFor({state:'hidden'});
  board = await run.restart();
  await board.locator('#settings-open').waitFor();
  assert.equal(await guideState(board),'hidden');
  assert.equal(await board.locator('#guide-link').count(),0);
  await run.help();
  await board.locator('#help-guide').waitFor();
  assert.equal(await board.locator('#welcome-guide').isVisible(),false);
});

test('Mac help lists the full tour, continues in order and resumes the saved topic in the chosen language', native, async t => {
  const run = await nativeGuide(t);
  let page = await run.start();
  await page.locator('#welcome-language').selectOption('fr');
  await page.locator('#guide-try').getByText('Essayer',{exact:true}).waitFor();
  await page.locator('#guide-try').click();
  await page.locator('#openai-dialog[open]').waitFor();
  await page.locator('#openai-back').click();
  await page.locator('#context-coach:popover-open').waitFor();
  await page.locator('#help-open').click();
  await page.locator('#help-title').getByText('Aide et apprentissage',{exact:true}).waitFor();
  assert.equal(await page.locator('#help-lessons [data-lesson]').count(),guideLessons.length);
  assert.ok(await page.locator('#help-lessons').evaluate(nav => nav.scrollWidth <= nav.clientWidth));
  await page.locator('#help-next').click();
  assert.equal(await page.locator('#help-question').textContent(),'Comment choisir les langues ?');
  assert.equal(await page.locator('[data-lesson="demo"][data-read]').count(),1);
  await page.locator('#help-search').fill('WhatsApp');
  assert.ok(await page.locator('#help-lessons [data-lesson]').count() < guideLessons.length);
  await page.locator('[data-lesson="whatsapp"]').click();
  await page.locator('#help-actions').getByRole('button',{name:'Réglages WhatsApp'}).click();
  await page.locator('#settings').waitFor();
  assert.equal((await page.evaluate(async () => (await (await fetch('/api/status')).json()).whatsapp.state)),'idle');
  await page.locator('#settings [data-close]').first().click();
  await page.locator('#help-guide').waitFor();
  await page.locator('#help-search').fill('');
  await page.locator('[data-lesson="contacts"]').click();
  await page.locator('#help-next').click();
  assert.equal(await page.locator('#help-question').textContent(),'Comment ajouter un groupe WhatsApp ?');
  await page.waitForFunction(async () => {
    const {progress} = await (await fetch('/api/guide')).json();
    return progress.lesson === 'groups' && progress.done.includes('contacts');
  });
  await page.locator('#help-guide [data-close]').click();
  page = await run.restart();
  await page.locator('#help-open').click();
  await page.locator('#help-question').getByText('Comment ajouter un groupe WhatsApp ?', {exact:true}).waitFor();
  assert.equal(await page.locator('[data-lesson="contacts"][data-read]').count(),1);
  await page.locator('#help-hide').click();
  await page.locator('#help-guide').waitFor({state:'hidden'});
  assert.equal(await guideState(page),'hidden');
  await run.help();
  await page.locator('#help-question').getByText('Comment ajouter un groupe WhatsApp ?', {exact:true}).waitFor();
});

test('Step 7 coach stays near settings icon on desktop, short Windows viewports and beside an open composer', () => {
  const settingsRect = { left:1180, right:1218, top:11, bottom:49, width:38, height:38 };
  const placedDesktop = placeCoach({
    innerWidth:1240, innerHeight:800, modal:null, panel:null,
    rect:settingsRect, editor:null, coachWidth:305, coachHeight:150, targetId:'settings-open',
  });
  assert.ok(placedDesktop.top >= settingsRect.bottom && placedDesktop.top - settingsRect.bottom <= 16);
  assert.ok(placedDesktop.left <= settingsRect.left && placedDesktop.left + 305 >= settingsRect.right - 1);
  assert.equal(placedDesktop.maxHeight, '');

  const editorTall = { left:360, right:1240, top:180, bottom:600, height:420 };
  const placedWindows = placeCoach({
    innerWidth:1240, innerHeight:600, modal:null, panel:null,
    rect:settingsRect, editor:editorTall, coachWidth:305, coachHeight:180, targetId:'settings-open',
  });
  assert.equal(placedWindows.top, 59);
  assert.equal(placedWindows.left, 913);
  assert.equal(placedWindows.maxHeight, '111px');

  const placedUltraShort = placeCoach({
    innerWidth:1240, innerHeight:150, modal:null, panel:null,
    rect:settingsRect, editor:null, coachWidth:305, coachHeight:160, targetId:'settings-open',
  });
  assert.equal(placedUltraShort.left, 865);
  assert.equal(placedUltraShort.top, 10);
  assert.equal(placedUltraShort.maxHeight, '130px');

  const modalPanel = { left:200, right:720, top:80, bottom:680 };
  const modalTarget = { left:240, right:520, top:160, bottom:198 };
  const placedModal = placeCoach({
    innerWidth:1240, innerHeight:800, modal:{}, panel:modalPanel,
    rect:modalTarget, editor:null, coachWidth:305, coachHeight:140, targetId:'wa-connect',
  });
  assert.equal(placedModal.left, 730);
  assert.equal(placedModal.top, 160);
});
