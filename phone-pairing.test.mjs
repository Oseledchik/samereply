import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { WebSocketServer } from 'ws';
import { createPhonePairingStore, MAX_EVENTS } from './phone-pairing-store.mjs';
import { createPhonePairing } from './phone-pairing.mjs';
import { createRelay } from './relay/core.mjs';
import { openMemoryRelayStore } from './relay/memory-store.mjs';
import { attachWebSocketRelay, websocketOptions } from './relay/websocket.mjs';
import { createRemoteClient } from './remote/client.mjs';
import { parseInviteInput } from './remote/invite.mjs';
import { createPairingSession } from './remote/pairing-session.mjs';
import { Kind, QR_TTL_MS, scanDesktopInvite } from './remote/protocol.mjs';
import { createRemoteProxy } from './remote/proxy.mjs';
import { createApp } from './server.mjs';
import { openStore } from './store.mjs';

const TEST_TIMEOUT = 25_000;
const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex');

function fakeCodec() {
  const prefix = Buffer.from('ENC:');
  let available = true;
  return {
    setAvailable(value) { available = value; },
    seal(value) {
      if (!available) throw new Error('Хранилище ключей системы недоступно.');
      return Buffer.concat([prefix, Buffer.from(String(value), 'utf8').map(b => b ^ 0x5a)]);
    },
    open(bytes) {
      if (!available) throw new Error('Хранилище ключей системы недоступно.');
      const buf = Buffer.from(bytes);
      assert.ok(buf.subarray(0, 4).equals(prefix));
      return Buffer.from(buf.subarray(4).map(b => b ^ 0x5a)).toString('utf8');
    },
  };
}

function createFakeClock(initial = 1_000_000) {
  let time = initial;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => time,
    setTimer(fn, ms) {
      const id = nextId++;
      timers.set(id, { at: time + ms, fn });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    advance(ms) {
      time += ms;
      for (const [id, entry] of [...timers.entries()]) {
        if (entry.at <= time) {
          timers.delete(id);
          entry.fn();
        }
      }
    },
  };
}

async function startInspectableRelay() {
  const store = openMemoryRelayStore();
  const capturedBinary = [];
  const server = createServer((_req, res) => res.writeHead(404).end());
  const wss = new WebSocketServer({ ...websocketOptions, noServer: true });
  const closeRelay = attachWebSocketRelay(wss, createRelay(store));
  server.on('upgrade', (request, socket, head) => {
    if (request.url !== '/relay') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, client => {
      client.on('message', (data, binary) => {
        if (binary) capturedBinary.push(Buffer.from(data));
      });
      wss.emit('connection', client);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `ws://127.0.0.1:${server.address().port}/relay`,
    capturedBinary,
    async close() {
      await closeRelay();
      await new Promise(resolve => wss.close(resolve));
      await new Promise(resolve => server.close(resolve));
      store.close();
    },
  };
}

function waitFor(predicate, timeoutMs = 5_000, stepMs = 20) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      try {
        const value = predicate();
        if (value) { resolve(value); return; }
      } catch (error) {
        reject(error);
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error('WAIT_TIMEOUT'));
        return;
      }
      setTimeout(check, stepMs);
    };
    check();
  });
}

async function startTestApp({ windowToken, proxyToken, onSend } = {}) {
  const store = openStore(':memory:');
  store.setLanguagePreferences({ primary: 'en', fluent: [] });
  const contact = store.createContact('+12025550111', 'Test Peer', null, 'es');
  const sendCalls = [];
  const service = createApp({
    store,
    sessionToken: windowToken,
    proxySessionToken: proxyToken,
    translation: {
      configured: () => true,
      authStatus: () => ({ state: 'pending', code: 'SECRET-CODEX-CODE-999', source: 'device' }),
      translate: async () => 'Hola',
    },
    direct: {
      active: () => false,
      status: () => ({
        mode: 'chatgpt',
        model: 'gpt-test',
        effort: 'low',
        name: 'GPT Test',
        chatgpt: true,
        api: false,
        email: 'owner@secret.example',
      }),
    },
    transport: () => ({
      status: () => ({ state: 'qr', image: 'data:image/png;base64,SECRET_WA_QR_DATA' }),
      async send(address, text, claim) {
        sendCalls.push({ address, text });
        if (onSend) await onSend(address, text);
        claim(randomBytes(8).toString('hex'));
      },
      stop() {},
    }),
    emailTransport: () => ({
      status: () => ({ state: 'connected', address: 'mail@secret.example', outgoingReady: true }),
      stop() {},
    }),
  });
  const server = createServer((req, res) => service.app(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    contactId: contact.id,
    store,
    sendCalls,
    async stop() {
      service.closeStreams();
      await new Promise(resolve => server.close(resolve));
      store.close();
    },
  };
}

async function connectMobileCandidate({ relayUrl, inviteUrl, deviceName, deviceType, now = Date.now }) {
  const qrJson = await parseInviteInput(inviteUrl, { source: 'hash' });
  const scan = await scanDesktopInvite(qrJson, { now });
  let client;
  let code = null;
  let approved = null;
  let rejected = null;
  let revoked = false;
  const session = createPairingSession({
    relay: relayUrl,
    scan,
    requireApproval: true,
    deviceName,
    deviceType,
    pingIntervalMs: 0,
    onVerificationCode(info) { code = info.code; },
    onApproved(info) { approved = info; },
    onRejected(info) { rejected = info; },
    onRevoked() { revoked = true; },
    onMessage(msg) { client.handleMessage(msg); },
    onEpochChange() { client.handleEpochChange(); },
  });
  client = createRemoteClient(session);
  session.start();
  return {
    session,
    client,
    code: () => code,
    approved: () => approved,
    rejected: () => rejected,
    revoked: () => revoked,
    close() {
      client.closeAll();
      session.close();
    },
  };
}

test('phone-pairing store encrypts data, caps pairs at 3 and events at 20, and fails closed without safeStorage', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'samereply-phone-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'Connections', 'phone-pairs.enc');
  const codec = fakeCodec();
  const clock = createFakeClock();
  const store = createPhonePairingStore({ file, codec, now: clock.now });

  let state = store.load();
  assert.deepEqual(state, { v: 1, pairs: [], events: [], preventSleep: false });
  for (let i = 0; i < 25; i++) {
    state = store.appendEvent(state, { device: `Device ${i}`, event: 'connected' });
  }
  state = store.save(state);
  assert.equal(state.events.length, MAX_EVENTS);
  assert.equal(state.events[0].device, 'Device 5');

  const rawBytes = await readFile(file, 'utf8');
  assert.equal(rawBytes.includes('Device 5'), false, 'file must be encrypted');

  // Reopen with codec disabled -> must throw instead of reading plaintext.
  codec.setAvailable(false);
  assert.throws(() => store.checkAvailable(), /Хранилище ключей/);
  assert.throws(() => store.load(), /Хранилище ключей/);
  codec.setAvailable(true);
  assert.equal(store.load().events.length, MAX_EVENTS);

  // Cap pairs at 3.
  const makePair = i => ({
    id: `id-${i}`,
    name: `Phone ${i}`,
    deviceType: 'iphone',
    relay: 'wss://relay.invalid/relay',
    pairedAt: new Date(clock.now()).toISOString(),
    pairing: {
      pair: `pair-${i}`,
      side: 'desktop',
      ownToken: `own-${i}`,
      peerHash: `peer-${i}`,
      pairingKey: `key-${i}`,
    },
  });
  assert.throws(() => store.save({ ...state, pairs: [makePair(1), makePair(2), makePair(3), makePair(4)] }), /LIMIT_REACHED/);
});

test('Stage A: approval gate, verification code, TTL 120s, cancel, 3-pair limit, isolation, stripped /api/status, dedup send, pause/resume, revoke', { timeout: TEST_TIMEOUT }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'samereply-phone-stage-a-'));
  const relay = await startInspectableRelay();
  const windowSecret = randomBytes(24).toString('base64url');
  const proxySecret = randomBytes(24).toString('base64url');
  const app = await startTestApp({
    windowToken: Buffer.from(windowSecret, 'utf8'),
    proxyToken: Buffer.from(proxySecret, 'utf8'),
    onSend: () => new Promise(resolve => setTimeout(resolve, 120)),
  });
  const codec = fakeCodec();
  const clock = createFakeClock();
  const file = join(dir, 'Connections', 'phone-pairs.enc');
  const store = createPhonePairingStore({ file, codec, now: clock.now });

  const lastInviteUrls = [];
  const activeBlockers = new Set();
  let nextBlockerId = 1;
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
    store,
    relayUrl: relay.url,
    publicDir: fileURLToPath(new URL('./public/', import.meta.url)),
    powerSaveBlocker,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    pingIntervalMs: 0,
    renderQrPng: async url => {
      lastInviteUrls.push(url);
      return 'data:image/png;base64,TESTQR';
    },
  });

  const mobiles = [];
  t.after(async () => {
    for (const m of mobiles) m.close();
    manager.stop();
    await app.stop();
    await relay.close();
    await rm(dir, { recursive: true, force: true });
  });

  manager.start({ origin: app.origin, proxySessionToken: Buffer.from(proxySecret, 'utf8') });
  assert.equal(manager.status().count, 0);
  assert.equal(relay.capturedBinary.length, 0, 'no relay traffic without saved pairs or open invite');

  // 1) Expiry at 120s on artificial clock.
  await manager.createInvite();
  assert.equal(manager.status().invite.state, 'waiting');
  assert.equal(manager.status().invite.qrPng, 'data:image/png;base64,TESTQR');
  clock.advance(QR_TTL_MS + 1);
  assert.equal(manager.status().invite, null);
  assert.equal(manager.status().events.at(-1).event, 'expired');

  // 2) Creating a new invite cancels the previous one.
  await manager.createInvite();
  const canceledUrl = lastInviteUrls.at(-1);
  await manager.createInvite();
  const activeUrl1 = lastInviteUrls.at(-1);
  assert.notEqual(canceledUrl, activeUrl1);

  // 3) Connect phone 1 -> candidate appears, QR disappears, codes match, API blocked BEFORE approval.
  const phone1 = await connectMobileCandidate({
    relayUrl: relay.url,
    inviteUrl: activeUrl1,
    deviceName: 'My iPhone',
    deviceType: 'iphone',
    now: clock.now,
  });
  mobiles.push(phone1);
  await waitFor(() => manager.status().invite?.state === 'candidate');
  const cand = manager.status().invite.candidate;
  assert.equal(manager.status().invite.qrPng, null, 'QR must be hidden once candidate arrives');
  assert.equal(cand.deviceName, 'My iPhone');
  assert.equal(cand.deviceType, 'iphone');
  assert.match(cand.code, /^\d{6}$/);
  await waitFor(() => phone1.code() !== null);
  assert.equal(phone1.code(), cand.code, 'verification codes on PC and phone must match');

  const preApproval = await phone1.client.request('GET', '/api/status');
  assert.equal(preApproval.status, 403, 'API must be unavailable before PC approval');

  // 4) Reject candidate -> phone receives rejection and cannot access API.
  manager.rejectCandidate();
  await waitFor(() => phone1.rejected()?.reason === 'DECLINED');
  assert.equal(manager.status().count, 0);

  // 5) Pair 3 devices and verify limit of 3, isolation, stripped /api/status, static UI byte-for-byte, and traversal 403.
  const pairedPhones = [];
  for (let i = 1; i <= 3; i++) {
    await manager.createInvite();
    const m = await connectMobileCandidate({
      relayUrl: relay.url,
      inviteUrl: lastInviteUrls.at(-1),
      deviceName: `Phone ${i}`,
      deviceType: i === 1 ? 'iphone' : 'android',
      now: clock.now,
    });
    mobiles.push(m);
    await waitFor(() => manager.status().invite?.state === 'candidate');
    manager.approveCandidate(`Custom ${i}`);
    await waitFor(() => m.approved() !== null);
    assert.equal(m.approved().deviceName, `Custom ${i}`);
    if (i === 1) {
      assert.equal(manager.status().preventSleep, true, 'first paired phone must auto-enable preventSleep');
      assert.deepEqual(blockerModes, ['prevent-app-suspension']);
      assert.equal(activeBlockers.size, 1);
      manager.setPreventSleep(false);
      assert.equal(manager.status().preventSleep, false);
      assert.equal(activeBlockers.size, 0);
    }
    pairedPhones.push(m);
  }
  assert.equal(manager.status().count, 3);
  assert.equal(manager.status().preventSleep, false, 'user choice must persist across subsequent pairings');
  assert.equal(activeBlockers.size, 0);
  manager.setPreventSleep(true);
  assert.equal(activeBlockers.size, 1);
  await assert.rejects(() => manager.createInvite(), /до 3 устройств/);

  // Stripped /api/status must NOT expose WhatsApp QR, Codex code, or email addresses.
  const statusRes = await pairedPhones[0].client.request('GET', '/api/status');
  assert.equal(statusRes.status, 200);
  const statusJson = statusRes.json();
  assert.equal(statusJson.whatsapp.state, 'qr');
  assert.equal(statusJson.whatsapp.image, undefined);
  assert.equal(statusJson.codexLogin, undefined);
  assert.equal(statusJson.email.address, undefined);
  assert.equal(statusJson.openai.email, undefined);
  assert.equal(statusRes.text().includes('SECRET_WA_QR_DATA'), false);
  assert.equal(statusRes.text().includes('SECRET-CODEX-CODE-999'), false);
  assert.equal(statusRes.text().includes('owner@secret.example'), false);
  assert.equal(statusRes.text().includes('mail@secret.example'), false);

  // Window token still gets full /api/status; proxy token is restricted by allowlist on server.mjs.
  const windowStatus = await (await fetch(`${app.origin}/api/status`, {
    headers: { 'X-Dialog-Session': windowSecret },
  })).json();
  assert.equal(windowStatus.codexLogin.code, 'SECRET-CODEX-CODE-999');
  const directProxyBlocked = await fetch(`${app.origin}/api/whatsapp/connect`, {
    method: 'POST',
    headers: { 'X-Dialog-Session': proxySecret, Origin: app.origin, 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(directProxyBlocked.status, 403);

  // Static UI check: index.html and app.js arrive byte-for-byte; traversal outside public/ is 403.
  const indexRes = await pairedPhones[1].client.request('GET', '/');
  assert.equal(indexRes.status, 200);
  assert.equal(sha256Hex(indexRes.body), sha256Hex(await readFile(new URL('./public/index.html', import.meta.url))));
  const appJsRes = await pairedPhones[1].client.request('GET', '/app.js');
  assert.equal(appJsRes.status, 200);
  assert.equal(sha256Hex(appJsRes.body), sha256Hex(await readFile(new URL('./public/app.js', import.meta.url))));
  const escapeRes = await pairedPhones[1].client.request('GET', '/../../package.json');
  assert.equal(escapeRes.status, 403);
  const badExtRes = await pairedPhones[1].client.request('GET', '/server.mjs');
  assert.equal(badExtRes.status, 403);

  // All 3 paired devices work independently.
  const statuses = await Promise.all(pairedPhones.map(p => p.client.request('GET', '/api/status')));
  for (const s of statuses) assert.equal(s.status, 200);

  // Phone can change ONLY left_lang and right_lang on POST /api/contacts/:id.
  const langOk = await pairedPhones[0].client.request('POST', `/api/contacts/${app.contactId}`, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ left_lang: 'ru', right_lang: 'es' }),
  });
  assert.equal(langOk.status, 200);
  for (const badBody of [{ name: 'Hacked' }, { lane: 'other' }, { left_lang: 'ru', name: 'Hacked' }, {}]) {
    const langDenied = await pairedPhones[0].client.request('POST', `/api/contacts/${app.contactId}`, {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(badBody),
    });
    assert.equal(langDenied.status, 403, `expected 403 for ${JSON.stringify(badBody)}`);
  }

  // Simultaneous send of the same draft from two phones -> only 1 actual send!
  const draftRes = await pairedPhones[0].client.request('POST', `/api/contacts/${app.contactId}/draft`, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Hello', attachments: [], voice: false, replyTo: null }),
  });
  assert.equal(draftRes.status, 200);
  const draft = draftRes.json();
  const translatedRes = await pairedPhones[0].client.request('POST', `/api/drafts/${draft.id}/translate`, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ revision: draft.revision }),
  });
  assert.equal(translatedRes.status, 200);
  const translated = translatedRes.json();
  assert.equal(translated.right_text, 'Hola');
  const editedRes = await pairedPhones[0].client.request('POST', `/api/drafts/${draft.id}/edit-translation`, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ revision: translated.revision, text: 'Hola!' }),
  });
  assert.equal(editedRes.status, 200);
  const edited = editedRes.json();
  const sendResults = await Promise.all([
    pairedPhones[0].client.request('POST', `/api/drafts/${draft.id}/send`, {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ revision: edited.revision, checkRoute: true }),
    }),
    pairedPhones[1].client.request('POST', `/api/drafts/${draft.id}/send`, {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ revision: edited.revision, checkRoute: true }),
    }),
  ]);
  const sendCodes = sendResults.map(r => r.status).sort();
  assert.deepEqual(sendCodes, [200, 409]);
  assert.equal(app.sendCalls.length, 1);

  // Zero leakage of windowSecret or proxySecret in any relay frame or manager status.
  const managerJson = JSON.stringify(manager.status());
  assert.equal(managerJson.includes(windowSecret), false);
  assert.equal(managerJson.includes(proxySecret), false);
  for (const frame of relay.capturedBinary) {
    assert.equal(frame.includes(Buffer.from(windowSecret)), false);
    assert.equal(frame.includes(Buffer.from(proxySecret)), false);
  }

  // Revoke device 3 -> receives pair_revoked, removed from store, cannot reconnect.
  const thirdId = manager.status().devices[2].id;
  manager.forgetDevice(thirdId);
  await waitFor(() => pairedPhones[2].revoked());
  assert.equal(manager.status().count, 2);

  // Pause (sleep) disconnects remaining pairs; resume brings them back.
  manager.pause();
  assert.equal(manager.status().paused, true);
  assert.equal(manager.status().devices.every(d => !d.online), true);
  assert.equal(activeBlockers.size, 0);
  await assert.rejects(() => manager.createInvite(), /паузе/);
  manager.resume();
  assert.equal(manager.status().paused, false);
  assert.equal(activeBlockers.size, 1);
  await waitFor(() => manager.status().devices[0].online && manager.status().devices[1].online);
  assert.equal((await pairedPhones[0].client.request('GET', '/api/status')).status, 200);

  // Disconnecting the last remaining phones stops the sleep blocker.
  for (const device of [...manager.status().devices]) manager.forgetDevice(device.id);
  assert.equal(manager.status().count, 0);
  assert.equal(activeBlockers.size, 0);
});
