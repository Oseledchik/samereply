import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { createLoginItem } from './desktop-login-item.mjs';
import { bindPhonePairingPowerEvents, registerPhonePairingIpc } from './phone-pairing-ipc.mjs';
import { createPhonePairing } from './phone-pairing.mjs';
import { uiMessages } from './public/ui-messages.js';
import { diagnosticMessages } from './public/diagnostic-messages.js';
import { interfaceLanguages, translate } from './public/i18n.js';

function createFakeApp({ getResult = { openAtLogin: false, status: 'not-registered' }, setHandler } = {}) {
  const calls = { get: [], set: [] };
  let state = { ...getResult };
  return {
    calls,
    getLoginItemSettings(options) {
      calls.get.push(options);
      if (state instanceof Error) throw state;
      return { ...state };
    },
    setLoginItemSettings(options) {
      calls.set.push(options);
      if (setHandler) {
        state = setHandler(options, state);
      } else {
        state = { openAtLogin: Boolean(options.openAtLogin), status: options.openAtLogin ? 'enabled' : 'not-registered' };
      }
    },
    setRawState(next) {
      state = next;
    },
  };
}

function createFakeIpc() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, fn) {
      assert.equal(handlers.has(channel), false, `duplicate IPC handler: ${channel}`);
      handlers.set(channel, fn);
    },
    invoke(channel, event, ...args) {
      const fn = handlers.get(channel);
      assert.ok(fn, `missing IPC handler: ${channel}`);
      return fn(event, ...args);
    },
  };
}

function createFakeStore(initialPairs = []) {
  let saved = { v: 1, pairs: [...initialPairs], events: [], preventSleep: false };
  return {
    checkAvailable() {},
    load() {
      return {
        v: 1,
        pairs: saved.pairs.map(item => ({ ...item })),
        events: saved.events.map(item => ({ ...item })),
        preventSleep: Boolean(saved.preventSleep),
      };
    },
    save(next) {
      saved = {
        v: 1,
        pairs: next.pairs.map(item => ({ ...item })),
        events: next.events.map(item => ({ ...item })),
        preventSleep: Boolean(next.preventSleep),
      };
      return this.load();
    },
    appendEvent(state, { device, event }) {
      return {
        ...state,
        events: [...state.events, { at: '2026-01-01T00:00:00.000Z', device, event }].slice(-20),
      };
    },
  };
}

test('desktop-login-item reports actual OS state across macOS, MAS, Windows and failures', () => {
  const macApp = createFakeApp();
  const mac = createLoginItem({ app: macApp, platform: 'darwin', appStore: false });
  assert.deepEqual(mac.get(), { supported: true, enabled: false, status: 'disabled' });
  assert.deepEqual(mac.set(true), { supported: true, enabled: true, status: 'enabled' });
  assert.equal(macApp.calls.set[0].openAtLogin, true);
  assert.equal(macApp.calls.get.length, 2);

  const approvalApp = createFakeApp({
    setHandler: () => ({ openAtLogin: false, status: 'requires-approval' }),
  });
  const approval = createLoginItem({ app: approvalApp, platform: 'darwin', appStore: false });
  assert.deepEqual(approval.set(true), { supported: true, enabled: false, status: 'requires-approval' });

  const masApp = createFakeApp({ getResult: { openAtLogin: false, status: 'not-found' } });
  const mas = createLoginItem({ app: masApp, platform: 'darwin', appStore: true });
  // Never registered is not the same as unsupported.
  assert.deepEqual(mas.get(), { supported: true, enabled: false, status: 'disabled' });
  assert.deepEqual(masApp.calls.get[0], { type: 'mainAppService' });
  assert.deepEqual(mas.set(true), { supported: true, enabled: true, status: 'enabled' });

  const refused = createFakeApp({
    getResult: { openAtLogin: false, status: 'not-found' },
    setHandler: (_options, state) => state,
  });
  assert.throws(() => createLoginItem({ app: refused, platform: 'darwin' }).set(true), /автозапуска/);

  const winApp = createFakeApp({
    getResult: { openAtLogin: false },
    setHandler: options => ({ openAtLogin: Boolean(options.openAtLogin) }),
  });
  const execPath = 'C:\\Program Files\\SameReply\\SameReply.exe';
  const win = createLoginItem({ app: winApp, platform: 'win32', execPath });
  assert.deepEqual(win.set(true), { supported: true, enabled: true, status: 'enabled' });
  assert.deepEqual(winApp.calls.set[0], { openAtLogin: true, path: execPath, args: [] });
  assert.deepEqual(winApp.calls.get[0], { path: execPath, args: [] });
  assert.deepEqual(win.set(false), { supported: true, enabled: false, status: 'disabled' });

  const throwApp = createFakeApp({
    setHandler: () => { throw new Error('boom'); },
  });
  const failing = createLoginItem({ app: throwApp, platform: 'darwin' });
  assert.throws(() => failing.set(true), /Не удалось изменить настройку автозапуска\./);

  throwApp.setRawState(new Error('denied'));
  assert.deepEqual(failing.get(), { supported: false, enabled: false, status: 'unavailable' });

  const linux = createLoginItem({ app: macApp, platform: 'linux' });
  assert.deepEqual(linux.get(), { supported: false, enabled: false, status: 'unavailable' });
  assert.deepEqual(linux.set(true), { supported: false, enabled: false, status: 'unavailable' });
});

test('phone-pairing IPC enforces trusted(event) on all handlers and sanitizes inputs', async () => {
  const ipc = createFakeIpc();
  const calls = [];
  const trustedEvent = { id: 'main-frame' };
  const untrustedEvent = { id: 'evil-frame' };
  const trusted = event => {
    if (event !== trustedEvent) throw new Error('Недоступно вне окна SameReply.');
  };
  const phonePairing = {
    status: () => { calls.push(['status']); return { ok: true }; },
    createInvite: () => { calls.push(['createInvite']); return { ok: true }; },
    cancelInvite: () => { calls.push(['cancelInvite']); return { ok: true }; },
    approveCandidate: name => { calls.push(['approve', name]); return { ok: true }; },
    rejectCandidate: () => { calls.push(['reject']); return { ok: true }; },
    forgetDevice: id => { calls.push(['forget', id]); return { ok: true }; },
    setPreventSleep: enabled => { calls.push(['setPreventSleep', enabled]); return { ok: true }; },
  };
  const loginItem = {
    get: () => { calls.push(['loginGet']); return { supported: true, enabled: false, status: 'disabled' }; },
    set: enabled => { calls.push(['loginSet', enabled]); return { supported: true, enabled, status: enabled ? 'enabled' : 'disabled' }; },
  };

  registerPhonePairingIpc({ ipc, trusted, phonePairing, loginItem });
  const expectedChannels = [
    'phone-pairing:status',
    'phone-pairing:create-invite',
    'phone-pairing:cancel-invite',
    'phone-pairing:approve',
    'phone-pairing:reject',
    'phone-pairing:forget',
    'phone-pairing:set-prevent-sleep',
    'login-item:get',
    'login-item:set',
  ];
  assert.deepEqual([...ipc.handlers.keys()], expectedChannels);

  for (const channel of expectedChannels) {
    assert.throws(() => ipc.invoke(channel, untrustedEvent, 'arg'), /Недоступно вне окна SameReply\./);
  }
  assert.equal(calls.length, 0);

  await ipc.invoke('phone-pairing:status', trustedEvent);
  await ipc.invoke('phone-pairing:create-invite', trustedEvent);
  await ipc.invoke('phone-pairing:cancel-invite', trustedEvent);
  await ipc.invoke('phone-pairing:approve', trustedEvent, 12345);
  await ipc.invoke('phone-pairing:approve', trustedEvent, 'Мой iPhone');
  await ipc.invoke('phone-pairing:reject', trustedEvent);
  await ipc.invoke('phone-pairing:forget', trustedEvent, { bad: true });
  await ipc.invoke('phone-pairing:forget', trustedEvent, 'dev-1');
  await ipc.invoke('phone-pairing:set-prevent-sleep', trustedEvent, 'yes');
  await ipc.invoke('phone-pairing:set-prevent-sleep', trustedEvent, true);
  await ipc.invoke('login-item:get', trustedEvent);
  await ipc.invoke('login-item:set', trustedEvent, 'yes');
  await ipc.invoke('login-item:set', trustedEvent, true);

  assert.deepEqual(calls, [
    ['status'],
    ['createInvite'],
    ['cancelInvite'],
    ['approve', undefined],
    ['approve', 'Мой iPhone'],
    ['reject'],
    ['forget', ''],
    ['forget', 'dev-1'],
    ['setPreventSleep', false],
    ['setPreventSleep', true],
    ['loginGet'],
    ['loginSet', false],
    ['loginSet', true],
  ]);

  const preload = readFileSync(new URL('./desktop-preload.cjs', import.meta.url), 'utf8');
  for (const channel of [...expectedChannels, 'phone-pairing:changed']) {
    assert.ok(preload.includes(`'${channel}'`), `preload missing channel ${channel}`);
  }
});

test('phone-pairing lifecycle reacts to powerMonitor, emits safe changes, and cancels old QR on new invite', async () => {
  let time = 1_700_000_000_000;
  let nextTimerId = 1;
  const timers = new Map();
  const changes = [];
  const sessions = [];
  const proxies = [];
  const proxyToken = 'SUPER_SECRET_PROXY_TOKEN_XYZ';

  const savedPair = {
    id: 'pair-1',
    name: 'iPhone',
    deviceType: 'iphone',
    relay: 'wss://relay.test/relay',
    pairedAt: '2026-01-01T00:00:00.000Z',
    pairing: {
      pair: 'pair-route-secret',
      side: 'desktop',
      ownToken: 'own-token-secret',
      peerHash: 'peer-hash-secret',
      pairingKey: 'pairing-key-secret',
    },
  };

  let nextBlockerId = 1;
  const activeBlockers = new Set();
  const blockerModes = [];
  const powerSaveBlocker = {
    start(mode) {
      blockerModes.push(mode);
      const id = nextBlockerId++;
      activeBlockers.add(id);
      return id;
    },
    stop(id) { activeBlockers.delete(id); },
    isStarted(id) { return activeBlockers.has(id); },
  };

  const manager = createPhonePairing({
    store: createFakeStore([savedPair]),
    relayUrl: 'wss://relay.test/relay',
    powerSaveBlocker,
    now: () => time,
    setTimer(fn, ms) {
      const id = nextTimerId++;
      timers.set(id, { fn, at: time + ms });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    renderQrPng: async () => 'data:image/png;base64,FAKEQR',
    createSession(options) {
      const s = {
        options,
        started: 0,
        cancelled: 0,
        closed: 0,
        start() { this.started++; },
        cancel() { this.cancelled++; },
        close() { this.closed++; },
        reject() { this.cancelled++; },
        revoke() { this.closed++; },
        isOnline: () => false,
        lastSeenAt: () => null,
        pairing: () => savedPair.pairing,
      };
      sessions.push(s);
      return s;
    },
    createProxy(options) {
      const p = {
        options,
        closed: 0,
        close() { this.closed++; },
        handleMessage() {},
        handleEpochChange() {},
      };
      proxies.push(p);
      return p;
    },
    onChange: snapshot => changes.push(snapshot),
  });

  const powerMonitor = new EventEmitter();
  const detach = bindPhonePairingPowerEvents({ powerMonitor, phonePairing: manager });

  manager.start({ origin: 'http://127.0.0.1:4318', proxySessionToken: proxyToken });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].started, 1);

  const first = await manager.createInvite();
  assert.equal(first.invite.state, 'waiting');
  assert.equal(first.invite.expiresAt, time + 120_000);
  assert.equal(first.invite.qrPng, 'data:image/png;base64,FAKEQR');

  const second = await manager.createInvite();
  assert.equal(sessions[1].cancelled, 1, 'previous QR session must be cancelled immediately');
  assert.equal(second.invite.state, 'waiting');

  const snapshotJson = JSON.stringify(changes);
  for (const secret of [proxyToken, 'pair-route-secret', 'own-token-secret', 'peer-hash-secret', 'pairing-key-secret']) {
    assert.equal(snapshotJson.includes(secret), false, `status leaked secret ${secret}`);
  }

  assert.equal(activeBlockers.size, 0, 'sleep blocker stays off while preventSleep is false');
  manager.setPreventSleep(true);
  assert.deepEqual(blockerModes, ['prevent-app-suspension']);
  assert.equal(activeBlockers.size, 1);

  powerMonitor.emit('lock-screen');
  assert.equal(manager.status().paused, false, 'lock-screen must not pause phones');
  assert.equal(manager.status().invite?.state, 'waiting', 'lock-screen must not cancel active QR');
  assert.equal(sessions[2].cancelled, 0);
  assert.equal(proxies[0].closed, 0);
  assert.equal(activeBlockers.size, 1);

  powerMonitor.emit('unlock-screen');
  assert.equal(manager.status().paused, false);
  assert.equal(sessions.length, 3, 'unlock-screen must not restart active pairs');

  powerMonitor.emit('suspend');
  assert.equal(manager.status().paused, true);
  assert.equal(manager.status().invite, null);
  assert.equal(sessions[2].cancelled, 1);
  assert.equal(proxies[0].closed, 1);
  assert.equal(activeBlockers.size, 0);

  powerMonitor.emit('resume');
  assert.equal(manager.status().paused, false);
  assert.equal(manager.status().invite, null);
  assert.equal(sessions.length, 4, 'saved pair restored on resume without recreating QR');
  assert.equal(activeBlockers.size, 1);

  manager.setPreventSleep(false);
  assert.equal(activeBlockers.size, 0);
  manager.setPreventSleep(true);
  assert.equal(activeBlockers.size, 1);

  manager.stop();
  assert.equal(sessions[3].closed, 1);
  assert.equal(proxies[1].closed, 1);
  assert.equal(activeBlockers.size, 0);
  detach();
});

test('Stage B UI strings are complete across all 5 languages without duplicates', () => {
  const languages = Object.keys(interfaceLanguages);
  assert.deepEqual(languages, ['ru', 'en', 'es', 'pt', 'fr']);

  const allRows = [...uiMessages, ...diagnosticMessages];
  const phrases = new Map(allRows.map(row => [row[0], row]));

  const uiCounts = new Map();
  for (const row of uiMessages) {
    assert.equal(row.length, 5, `expected 5 translations for "${row[0]}"`);
    for (const [index, cell] of row.entries()) {
      assert.equal(typeof cell, 'string', `non-string translation at ${index} for "${row[0]}"`);
      assert.ok(cell.trim().length > 0, `empty translation at ${index} for "${row[0]}"`);
    }
    uiCounts.set(row[0], (uiCounts.get(row[0]) || 0) + 1);
  }
  const duplicates = [...uiCounts.entries()].filter(([, count]) => count > 1).map(([key]) => key);
  assert.deepEqual(duplicates, [], `duplicate keys in ui-messages.js: ${duplicates.join(', ')}`);

  const html = readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');
  const extractSection = pattern => {
    const match = html.match(pattern);
    assert.ok(match, `missing HTML block for ${pattern}`);
    return match[0];
  };
  const blocks = [
    extractSection(/<section class="setting" id="phone-settings"[\s\S]*?<\/section>/),
    extractSection(/<section class="setting" id="startup-settings"[\s\S]*?<\/section>/),
    extractSection(/<dialog id="phone-pairing-dialog"[\s\S]*?<\/dialog>/),
    extractSection(/<dialog id="phone-forget-dialog"[\s\S]*?<\/dialog>/),
    extractSection(/<dialog id="phone-events-dialog"[\s\S]*?<\/dialog>/),
  ];

  const htmlKeys = new Set();
  for (const block of blocks) {
    for (const m of block.matchAll(/>([^<>]+)</g)) {
      const text = m[1].trim();
      if (text && text !== '×') htmlKeys.add(text);
    }
    for (const m of block.matchAll(/\b(?:aria-label|alt)="([^"]+)"/g)) {
      htmlKeys.add(m[1]);
    }
  }

  const appJs = readFileSync(new URL('./public/app.js', import.meta.url), 'utf8');
  const phoneStart = appJs.indexOf('const phoneErrorCodes =');
  const phoneEnd = appJs.indexOf('let statusVersion = 0');
  assert.ok(phoneStart > 0 && phoneEnd > phoneStart, 'could not locate phone UI block in app.js');
  const phoneBlock = appJs.slice(phoneStart, phoneEnd);

  const jsKeys = new Set();
  for (const m of phoneBlock.matchAll(/\bt\(\s*'([^']+)'/g)) jsKeys.add(m[1]);
  for (const m of phoneBlock.matchAll(/:\s*'([А-ЯЁ«][^']+)'/g)) jsKeys.add(m[1]);

  const errorKeys = [
    'Не удалось изменить настройку автозапуска.',
    'Связь с телефонами на паузе.',
    'Можно подключить до 3 устройств. Сначала отсоедините одно.',
    'Срок приглашения истёк.',
    'Не удалось сохранить состояние телефона.',
    'Хранилище ключей системы недоступно.',
  ];

  for (const key of [...htmlKeys, ...jsKeys, ...errorKeys]) {
    assert.ok(phrases.has(key), `missing i18n key: "${key}"`);
    for (const lang of languages) {
      const value = translate(lang, key);
      assert.ok(value && value.trim().length > 0, `empty translation (${lang}) for "${key}"`);
    }
  }
});

test('Stage B HTML sections satisfy static keyboard, ARIA, placement, and Electron-only visibility checks', () => {
  const html = readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');

  const mailIdx = html.indexOf('<h2>Почта</h2>');
  const phoneIdx = html.indexOf('id="phone-settings"');
  const startupIdx = html.indexOf('id="startup-settings"');
  const langIdx = html.indexOf('<h2>Языки</h2>');
  assert.ok(mailIdx > 0 && mailIdx < phoneIdx && phoneIdx < startupIdx && startupIdx < langIdx,
    'Phone and Startup sections must follow Email and precede Languages');

  const phoneSection = html.match(/<section class="setting" id="phone-settings"[^>]*>/)[0];
  const startupSection = html.match(/<section class="setting" id="startup-settings"[^>]*>/)[0];
  assert.ok(phoneSection.includes('hidden'), 'phone-settings must start hidden outside Electron');
  assert.ok(startupSection.includes('hidden'), 'startup-settings must start hidden outside Electron');

  for (const [id, titleId] of [
    ['phone-pairing-dialog', 'phone-pairing-title'],
    ['phone-forget-dialog', 'phone-forget-title'],
    ['phone-events-dialog', 'phone-events-title'],
  ]) {
    const dialog = html.match(new RegExp(`<dialog id="${id}"[\\s\\S]*?<\\/dialog>`))?.[0];
    assert.ok(dialog, `missing dialog #${id}`);
    assert.ok(dialog.includes(`aria-labelledby="${titleId}"`), `${id} missing aria-labelledby`);
    assert.match(dialog, new RegExp(`<h1 id="${titleId}"[^>]*tabindex="-1"`), `${titleId} must be programmatically focusable`);
    assert.equal(/\bonclick=/i.test(dialog), false, `${id} must not use inline onclick`);
    for (const btn of dialog.matchAll(/<button\b([^>]*)>([^<]*)<\/button>/g)) {
      assert.ok(btn[1].includes('type="button"'), `button in ${id} must specify type="button"`);
      if (btn[2].trim() === '×') {
        assert.match(btn[1], /aria-label="[^"]+"/, `icon button in ${id} missing aria-label`);
      }
    }
  }

  assert.match(html, /<label for="phone-device-name">[\s\S]*?<input id="phone-device-name"[^>]*maxlength="60"/);
  assert.match(html, /<label[^>]*for="phone-prevent-sleep"><input type="checkbox" id="phone-prevent-sleep">/);
  assert.match(html, /<label[^>]*for="launch-at-login"><input type="checkbox" id="launch-at-login">/);
  assert.match(html, /<img id="phone-qr"[^>]*width="280"[^>]*height="280"[^>]*alt="[^"]+"/);
  assert.match(html, /<p id="phone-qr-timer" role="timer" aria-live="off"><\/p>/);
  assert.match(html, /<p id="phone-storage-error"[^>]*role="alert"/);
  assert.match(html, /<p id="phone-paused" role="status"/);
  assert.match(html, /<p id="launch-status" role="status"/);
  assert.match(html, /<p id="phone-expired-note" role="status"/);

  for (const existing of ['<h2>WhatsApp</h2>', '<h2>Почта</h2>', '<h2>Языки</h2>', 'id="sound-settings"', 'id="voice-settings"', 'id="workspace-settings"', 'id="license-settings"', 'id="translator-settings"']) {
    assert.ok(html.includes(existing), `existing settings marker missing: ${existing}`);
  }
});
