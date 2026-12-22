import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { WebSocketServer } from 'ws';
import { createRelay } from '../relay/core.mjs';
import { openMemoryRelayStore } from '../relay/memory-store.mjs';
import { startRelayServer } from '../relay/server.mjs';
import { attachWebSocketRelay, websocketOptions } from '../relay/websocket.mjs';
import { startDialog } from '../server.mjs';
import { matchRoute } from './allowlist.mjs';
import { createRemoteClient } from './client.mjs';
import { randomId } from './encoding.mjs';
import {
  createDesktopInvite,
  createHandshake,
  Kind,
  QR_TTL_MS,
  reconnectDelayMs,
  scanDesktopInvite,
  shouldStopReconnect,
} from './protocol.mjs';
import { createRemoteProxy } from './proxy.mjs';
import { createRemoteTransport } from './transport.mjs';

const TEST_TIMEOUT = 25_000;
const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex');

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
  const { port } = server.address();
  return {
    url: `ws://127.0.0.1:${port}/relay`,
    capturedBinary,
    async close() {
      await closeRelay();
      await new Promise(resolve => wss.close(resolve));
      await new Promise(resolve => server.close(resolve));
      store.close();
    },
  };
}

function createTrackingWebSocketFactory() {
  const opened = [];
  class TrackingWebSocket extends globalThis.WebSocket {
    constructor(url) {
      super(url);
      this.sentBinary = [];
      opened.push(this);
    }
    send(data) {
      if (data instanceof Uint8Array || data instanceof ArrayBuffer) {
        this.sentBinary.push(Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data));
      }
      return super.send(data);
    }
  }
  return { WebSocketImpl: TrackingWebSocket, opened };
}

async function pairEndpoints(relayUrl, { targetOrigin, sessionToken, desktopOptions = {}, mobileOptions = {}, onDenied } = {}) {
  const invite = await createDesktopInvite({ relay: relayUrl });
  const scan = await scanDesktopInvite(invite.qr);
  let proxy;
  let client;
  let desktopPairing;
  let mobilePairing;

  const desktop = createRemoteTransport({
    relay: relayUrl,
    invite,
    onPaired(p) { desktopPairing = p; },
    onMessage(msg) { proxy?.handleMessage(msg); },
    onEpochChange() { proxy?.handleEpochChange(); },
    onError(err) { console.error('[desktop-error]', err.message); },
    ...desktopOptions,
  });
  const mobile = createRemoteTransport({
    relay: relayUrl,
    scan,
    onPaired(p) { mobilePairing = p; },
    onMessage(msg) { client?.handleMessage(msg); },
    onEpochChange() { client?.handleEpochChange(); },
    onError(err) { console.error('[mobile-error]', err.message); },
    ...mobileOptions,
  });
  if (targetOrigin) {
    proxy = createRemoteProxy({ transport: desktop, targetOrigin, sessionToken, onDenied });
  }
  client = createRemoteClient(mobile);

  desktop.start();
  mobile.start();
  await Promise.all([desktop.waitForReady(), mobile.waitForReady()]);
  return {
    desktop,
    mobile,
    proxy,
    client,
    invite,
    desktopPairing,
    mobilePairing,
    close() {
      client?.closeAll();
      proxy?.close();
      mobile.close();
      desktop.close();
    },
  };
}

function waitFor(predicate, timeoutMs = 5_000, stepMs = 20) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      try {
        const value = predicate();
        if (value) {
          resolve(value);
          return;
        }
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

test('shared remote modules use only Web APIs without node:* imports or Buffer', async () => {
  const files = ['encoding.mjs', 'allowlist.mjs', 'protocol.mjs', 'transport.mjs', 'client.mjs', 'pairing-session.mjs', 'invite.mjs', 'phone.mjs'];
  for (const file of files) {
    const source = await readFile(new URL(`./${file}`, import.meta.url), 'utf8');
    assert.equal(/\bnode:/.test(source), false, `${file} must not import node:*`);
    assert.equal(/\bBuffer\b/.test(source), false, `${file} must not reference Buffer`);
  }
  assert.equal(shouldStopReconnect('AUTH'), true);
  assert.equal(shouldStopReconnect('VERSION'), true);
  assert.equal(shouldStopReconnect('REPLACED'), true);
  assert.equal(shouldStopReconnect('PEER_OFFLINE'), false);
  assert.equal(reconnectDelayMs(0, () => 0.5), 125);
  assert.equal(reconnectDelayMs(20, () => 0.9999), 29_997);
});

test('QR TTL 120s and single-use invitation rules are enforced', async () => {
  let time = 1_000;
  const invite = await createDesktopInvite({ relay: 'wss://relay.invalid/relay', now: () => time });
  const firstScan = await scanDesktopInvite(invite.qr, { now: () => time });
  const secondScan = await scanDesktopInvite(invite.qr, { now: () => time });
  assert.equal(invite.expiresAt, time + QR_TTL_MS);

  const firstHello = firstScan.getHello();
  const firstAccepted = await invite.acceptHello(firstHello);
  assert.equal(firstAccepted.replayed, false);
  assert.equal(invite.state(), 'hello_accepted');

  // Exact replay returns the exact same pre-encrypted buffer (no IV reuse).
  const replayed = await invite.acceptHello(firstHello);
  assert.equal(replayed.replayed, true);
  assert.deepEqual(replayed.pairedPacket, firstAccepted.pairedPacket);

  // Different hello is rejected.
  await assert.rejects(invite.acceptHello(secondScan.getHello()), /INVITE_USED/);

  // Confirm with valid 0x03 from mobile; afterwards all 0x01 are rejected.
  const pairing = await firstScan.openPaired(firstAccepted.pairedPacket);
  const mobileHs = await createHandshake(pairing);
  const confirmed = await invite.confirmWithHandshake(mobileHs.frame);
  assert.equal(invite.state(), 'confirmed');
  assert.equal(confirmed.pairing.pair, pairing.pair);
  await assert.rejects(invite.acceptHello(firstHello), /INVITE_CONFIRMED/);

  // Expired invite rejects hello even before first accept.
  const expiring = await createDesktopInvite({ relay: 'wss://relay.invalid/relay', now: () => time });
  const expiringScan = await scanDesktopInvite(expiring.qr, { now: () => time });
  time += QR_TTL_MS + 1;
  await assert.rejects(expiring.acceptHello(expiringScan.getHello()), /INVITE_EXPIRED/);
  assert.equal(expiring.state(), 'expired');
});

test('allowlist enforces default-deny, UI settings, and strict path normalization', () => {
  const allowed = [
    ['GET', '/api/status', {}],
    ['GET', '/api/board?q=hello&view=all&status=open', {}],
    ['GET', '/api/chats/abc-123?tail=1&files=1', {}],
    ['GET', '/api/chats/abc-123/files/f1', { range: 'bytes=0-100' }],
    ['GET', '/api/events', { accept: 'text/event-stream' }],
    ['POST', '/api/chats/abc-123/files', { 'content-type': 'application/octet-stream', 'x-file-name': 'voice.ogg' }],
    ['POST', '/api/chats/abc-123/dictation', { 'content-type': 'application/octet-stream' }],
    ['POST', '/api/voice/test', { 'content-type': 'application/octet-stream' }],
    ['POST', '/api/voice/preferences', { 'content-type': 'application/json' }],
    ['POST', '/api/languages', { 'content-type': 'application/json; charset=utf-8' }],
    ['POST', '/api/interface', { 'content-type': 'application/json' }],
    ['POST', '/api/sound', { 'content-type': 'application/json' }],
    ['POST', '/api/layout', { 'content-type': 'application/json' }],
    ['POST', '/api/guide', { 'content-type': 'application/json' }],
    ['POST', '/api/guide/progress', { 'content-type': 'application/json' }],
    ['POST', '/api/guide/tour', { 'content-type': 'application/json' }],
    ['POST', '/api/contacts/c1/draft', { 'content-type': 'application/json' }],
    ['GET', '/', {}],
    ['GET', '/index.html', {}],
    ['GET', '/app.js', {}],
    ['GET', '/style.css', {}],
    ['GET', '/fonts/nunito-wordmark-900.woff2', {}],
    ['GET', '/icons/whatsapp.svg', {}],
    ['GET', '/icons/gemini.png', {}],
    ['GET', '/voice-models.json', {}],
  ];
  for (const [method, path, headers] of allowed) {
    assert.equal(matchRoute(method, path, headers).ok, true, `${method} ${path} should be allowed`);
  }

  const denied = [
    ['GET', '/auth/callback', {}],
    ['GET', '/api/translation/codex', {}],
    ['GET', '/api/translation/openai/models/api', {}],
    ['POST', '/api/translation/openai/key', { 'content-type': 'application/json' }],
    ['POST', '/api/translation/codex/install', { 'content-type': 'application/json' }],
    ['POST', '/api/whatsapp/connect', { 'content-type': 'application/json' }],
    ['POST', '/api/whatsapp/disconnect', { 'content-type': 'application/json' }],
    ['POST', '/api/whatsapp/groups/list', { 'content-type': 'application/json' }],
    ['POST', '/api/whatsapp/contacts/preview', { 'content-type': 'application/json' }],
    ['POST', '/api/email/connect', { 'content-type': 'application/json' }],
    ['POST', '/api/email/discover', { 'content-type': 'application/json' }],
    ['POST', '/api/voice/install', { 'content-type': 'application/json' }],
    ['POST', '/api/store/cancel', { 'content-type': 'application/json' }],
    ['POST', '/api/license/activate', { 'content-type': 'application/json' }],
    ['POST', '/api/contacts', { 'content-type': 'application/json' }],
    ['POST', '/api/contacts/c1', { 'content-type': 'application/json' }],
    ['POST', '/api/contacts/c1/exit', { 'content-type': 'application/json' }],
    ['POST', '/api/lanes', { 'content-type': 'application/json' }],
    ['POST', '/api/address-book/import', { 'content-type': 'application/json' }],
    ['GET', '/app/index.html', {}],
    ['GET', '/relay', {}],
    ['GET', '/server.mjs', {}],
    ['POST', '/index.html', {}],
    ['GET', '/index.html?x=1', {}],
    ['GET', '/../../package.json', {}],
    ['GET', '/api/../auth/callback', {}],
    ['GET', '/api/%2e%2e/auth/callback', {}],
    ['GET', '/api/chats/a%2fb/files/f1', {}],
    ['GET', '/api/status?evil=1', {}],
    ['DELETE', '/api/status', {}],
  ];
  for (const [method, path, headers] of denied) {
    assert.equal(matchRoute(method, path, headers).status, 403, `${method} ${path} should be denied`);
  }
  assert.equal(matchRoute('POST', '/api/sound', { 'content-type': 'text/plain' }).status, 415);
});

test('real relay/server.mjs + demo startDialog: GET, POST, deny, SSE, no token leak, no plaintext', { timeout: TEST_TIMEOUT }, async t => {
  const relayServer = await startRelayServer({ port: 0 });
  const relayUrl = `ws://127.0.0.1:${relayServer.address.port}/relay`;
  const sessionToken = randomBytes(24).toString('base64url');
  const sessionTokenBuf = Buffer.from(sessionToken, 'utf8');
  const demo = await startDialog({ demoLocale: 'ru', sessionToken: sessionTokenBuf, port: 0 });
  const deniedSeen = [];
  const pair = await pairEndpoints(relayUrl, {
    targetOrigin: demo.origin,
    sessionToken: sessionTokenBuf,
    onDenied: info => deniedSeen.push(info),
  });
  t.after(async () => {
    pair.close();
    await demo.stop();
    await relayServer.close();
  });

  // Direct comparison for /api/status and /api/board.
  const directStatus = await (await fetch(`${demo.origin}/api/status`, {
    headers: { 'X-Dialog-Session': sessionToken },
  })).json();
  const remoteStatusRes = await pair.client.request('GET', '/api/status');
  assert.equal(remoteStatusRes.status, 200);
  assert.deepEqual(remoteStatusRes.json(), directStatus);

  const directBoard = await (await fetch(`${demo.origin}/api/board`, {
    headers: { 'X-Dialog-Session': sessionToken },
  })).json();
  const remoteBoardRes = await pair.client.request('GET', '/api/board');
  assert.equal(remoteBoardRes.status, 200);
  assert.deepEqual(remoteBoardRes.json(), directBoard);

  // Open SSE stream before triggering a change via allowed POST.
  const sseEvents = [];
  let sseOpened = false;
  const sse = pair.client.openEvents('/api/events', {
    onOpen() { sseOpened = true; },
    onEvent(ev) { sseEvents.push(ev); },
  });
  t.after(() => sse.close());
  await waitFor(() => sseOpened && sseEvents.some(e => e.data === 'connected'));

  const chatId = directBoard.contacts[0].id;
  const directChat = await (await fetch(`${demo.origin}/api/chats/${chatId}`, {
    headers: { 'X-Dialog-Session': sessionToken },
  })).json();
  const msgId = directChat.messages[0].id;

  // Allowed POST (even if phone sends spoofed X-Dialog-Session / Origin / Host).
  const readRes = await pair.client.request('POST', `/api/chats/${chatId}/read`, {
    headers: {
      'content-type': 'application/json',
      'x-dialog-session': 'spoofed-token',
      origin: 'https://evil.example',
      host: 'evil.example',
    },
    body: JSON.stringify({ message: msgId }),
  });
  assert.equal(readRes.status, 200);
  assert.equal(readRes.text().includes(sessionToken), false);
  await waitFor(() => sseEvents.some(e => e.data === 'changed'));

  // Allowed draft POST in demo mode with unique marker.
  const draftMarker = 'SECRET_REMOTE_DRAFT_MARKER_9812';
  const draftRes = await pair.client.request('POST', `/api/contacts/${chatId}/draft`, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: draftMarker, attachments: [], voice: false, replyTo: null }),
  });
  assert.equal(draftRes.status, 200);
  assert.equal(draftRes.json().left_text, draftMarker);

  // Forbidden routes are rejected on PC proxy before reaching server.mjs.
  for (const [method, path, body] of [
    ['POST', '/api/translation/openai/key', JSON.stringify({ key: 'sk-test-123456789012' })],
    ['POST', '/api/whatsapp/connect', '{}'],
    ['POST', '/api/license/activate', JSON.stringify({ key: 'test' })],
    ['POST', '/api/contacts', JSON.stringify({ name: 'Nope' })],
    ['POST', `/api/contacts/${chatId}/exit`, JSON.stringify({ outcome: 'delete', confirmed: true })],
    ['GET', '/auth/callback', undefined],
  ]) {
    const res = await pair.client.request(method, path, {
      headers: method === 'POST' ? { 'content-type': 'application/json' } : {},
      body,
    });
    assert.equal(res.status, 403, `${method} ${path} must return 403`);
    assert.equal(res.text().includes(sessionToken), false);
  }
  assert.equal(deniedSeen.length, 6);
});

test('relay sees no plaintext, sessionToken, paths, or file payload across 3 MiB transfer and Range', { timeout: TEST_TIMEOUT }, async t => {
  const relay = await startInspectableRelay();
  const sessionToken = 'tok_' + randomBytes(18).toString('base64url');
  const uploadedFiles = new Map();
  let deniedTargetHits = 0;

  const target = createServer((req, res) => {
    assert.equal(req.headers.host, `127.0.0.1:${target.address().port}`);
    assert.equal(req.headers['x-dialog-session'], sessionToken);
    if (req.url === '/api/translation/openai/key' || req.url === '/api/contacts') {
      deniedTargetHits++;
      res.writeHead(500).end();
      return;
    }
    if (req.method === 'POST' && req.url === '/api/chats/c1/files') {
      assert.equal(req.headers.origin, `http://127.0.0.1:${target.address().port}`);
      assert.equal(req.headers['content-type'], 'application/octet-stream');
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const buf = Buffer.concat(chunks);
        uploadedFiles.set('f1', { buf, name: req.headers['x-file-name'] || 'file.bin' });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'f1', size: buf.length }));
      });
      return;
    }
    if (req.method === 'GET' && req.url === '/api/chats/c1/files/f1') {
      const entry = uploadedFiles.get('f1');
      if (!entry) {
        res.writeHead(404).end();
        return;
      }
      const range = req.headers.range;
      if (range) {
        const m = /^bytes=(\d+)-(\d+)$/.exec(range);
        const start = Number(m[1]);
        const end = Number(m[2]);
        const slice = entry.buf.subarray(start, end + 1);
        res.writeHead(206, {
          'Content-Type': 'audio/ogg',
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${entry.buf.length}`,
          'Content-Length': String(slice.length),
        });
        res.end(slice);
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'audio/ogg',
        'Content-Length': String(entry.buf.length),
      });
      res.end(entry.buf);
      return;
    }
    if (req.method === 'GET' && req.url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'secret=should-strip' });
      res.end(JSON.stringify({ marker: 'STATUS_PLAINTEXT_MARKER_4455' }));
      return;
    }
    res.writeHead(404).end();
  });
  target.listen(0, '127.0.0.1');
  await once(target, 'listening');
  const origin = `http://127.0.0.1:${target.address().port}`;
  const pair = await pairEndpoints(relay.url, { targetOrigin: origin, sessionToken });
  t.after(async () => {
    pair.close();
    await new Promise(resolve => target.close(resolve));
    await relay.close();
  });

  // Verify response header filtering strips Set-Cookie and status plaintext is encrypted.
  const status = await pair.client.request('GET', '/api/status');
  assert.equal(status.status, 200);
  assert.equal(status.headers['set-cookie'], undefined);
  assert.equal(status.json().marker, 'STATUS_PLAINTEXT_MARKER_4455');

  // Denied path must never hit the local HTTP server.
  const denied = await pair.client.request('POST', '/api/translation/openai/key', {
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(denied.status, 403);
  assert.equal(deniedTargetHits, 0);

  // Body > 64 KiB (128 KiB) + 3 MiB binary voice file byte-for-byte round-trip.
  const medium = randomBytes(128 * 1024);
  const big = randomBytes(3 * 1024 * 1024 + 137);
  const needle = Buffer.from('VOICE_FILE_PLAINTEXT_NEEDLE_7788');
  big.set(needle, 1024);

  const upMed = await pair.client.request('POST', '/api/chats/c1/files', {
    headers: { 'content-type': 'application/octet-stream', 'x-file-name': 'medium.ogg' },
    body: medium,
  });
  assert.equal(upMed.status, 200);
  assert.equal(sha256Hex(uploadedFiles.get('f1').buf), sha256Hex(medium));

  const upBig = await pair.client.request('POST', '/api/chats/c1/files', {
    headers: { 'content-type': 'application/octet-stream', 'x-file-name': 'voice.ogg' },
    body: big,
  });
  assert.equal(upBig.status, 200);
  assert.equal(upBig.json().size, big.length);
  assert.equal(sha256Hex(uploadedFiles.get('f1').buf), sha256Hex(big));

  const downBig = await pair.client.request('GET', '/api/chats/c1/files/f1');
  assert.equal(downBig.status, 200);
  assert.equal(sha256Hex(downBig.body), sha256Hex(big));

  const partial = await pair.client.request('GET', '/api/chats/c1/files/f1', {
    headers: { range: 'bytes=1000-70000' },
  });
  assert.equal(partial.status, 206);
  assert.equal(sha256Hex(partial.body), sha256Hex(big.subarray(1000, 70_001)));

  // Check zero plaintext leakage in every binary frame observed by relay.
  const forbiddenNeedles = [
    sessionToken,
    '/api/status',
    '/api/chats/c1/files',
    'STATUS_PLAINTEXT_MARKER_4455',
    'VOICE_FILE_PLAINTEXT_NEEDLE_7788',
    '{"op":"paired"}',
  ].map(s => Buffer.from(s, 'utf8'));
  assert.ok(relay.capturedBinary.length > 100);
  for (const frame of relay.capturedBinary) {
    for (const marker of forbiddenNeedles) {
      assert.equal(frame.includes(marker), false, `relay frame leaked ${marker.toString()}`);
    }
  }
});

test('reconnect, POST deduplication, sequence rotation, replay resistance, and fresh keys after restart', { timeout: TEST_TIMEOUT }, async t => {
  const relay = await startInspectableRelay();
  const sessionToken = 'tok_restart_check';
  // Check mid-flight drop during multi-chunk download does not lose or duplicate bytes.
  const dropBlob = randomBytes(512 * 1024 + 77);
  let targetHitCount = 0;
  let midDropTriggered = false;
  let postHits = 0;
  const target = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/chats/c1/read') {
      postHits++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, hit: postHits }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/chats/c1/files/big') {
      targetHitCount++;
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(dropBlob.length),
      });
      res.end(dropBlob);
      return;
    }
    if (req.method === 'GET' && req.url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, marker: 'SAME_PLAINTEXT' }));
      return;
    }
    res.writeHead(404).end();
  });
  target.listen(0, '127.0.0.1');
  await once(target, 'listening');
  const origin = `http://127.0.0.1:${target.address().port}`;

  const desktopWs = createTrackingWebSocketFactory();
  const mobileWs = createTrackingWebSocketFactory();
  const pair = await pairEndpoints(relay.url, {
    targetOrigin: origin,
    sessionToken,
    desktopOptions: { WebSocketImpl: desktopWs.WebSocketImpl, maxSafeSequence: 12n, random: () => 0.05 },
    mobileOptions: { WebSocketImpl: mobileWs.WebSocketImpl, maxSafeSequence: 12n, random: () => 0.05 },
  });
  const savedDesktop = pair.desktopPairing;
  const savedMobile = pair.mobilePairing;
  pair.close();

  // Reopen as a simulated full app restart using only saved pairing records (no persisted sequence!).
  const mobileWs2 = createTrackingWebSocketFactory();
  const desktopWs2 = createTrackingWebSocketFactory();
  let proxy2;
  let client2;
  let rxChunks = 0;
  const desktop2 = createRemoteTransport({
    relay: relay.url,
    pairing: savedDesktop,
    WebSocketImpl: desktopWs2.WebSocketImpl,
    maxSafeSequence: 10n,
    random: () => 0.05,
    onMessage: msg => proxy2?.handleMessage(msg),
    onEpochChange: () => proxy2?.handleEpochChange(),
  });
  const mobile2 = createRemoteTransport({
    relay: relay.url,
    pairing: savedMobile,
    WebSocketImpl: mobileWs2.WebSocketImpl,
    maxSafeSequence: 10n,
    random: () => 0.05,
    onMessage(msg) {
      if (msg.kind === Kind.BODY_CHUNK && !midDropTriggered) {
        rxChunks++;
        if (rxChunks === 2) {
          midDropTriggered = true;
          mobileWs2.opened.at(-1).close(1006);
        }
      }
      client2?.handleMessage(msg);
    },
    onEpochChange: () => client2?.handleEpochChange(),
  });
  proxy2 = createRemoteProxy({ transport: desktop2, targetOrigin: origin, sessionToken });
  client2 = createRemoteClient(mobile2);
  t.after(async () => {
    client2.closeAll();
    proxy2.close();
    mobile2.close();
    desktop2.close();
    await new Promise(resolve => target.close(resolve));
    await relay.close();
  });

  desktop2.start();
  mobile2.start();
  await Promise.all([desktop2.waitForReady(), mobile2.waitForReady()]);

  // Capture mobile's 0x03 frame from this session to test replay against live desktop later.
  const oldMobileHandshake = mobileWs2.opened[0].sentBinary.find(frame => frame[0] === 0x03);
  const firstDataFrameRestart1 = mobileWs2.opened[0].sentBinary.find(frame => frame[0] === 0x02);
  assert.ok(oldMobileHandshake && firstDataFrameRestart1);

  // Deduplication: sending same reqId twice executes POST only once and both streams get identical response.
  const reqId = randomId();
  const dedupeBodies = new Map();
  const origHandle = client2.handleMessage;
  const dupWait = new Promise(resolve => {
    client2.handleMessage = msg => {
      if ((msg.streamId === 501 || msg.streamId === 502) && msg.kind === Kind.BODY_CHUNK && msg.payload.byteLength) {
        dedupeBodies.set(msg.streamId, JSON.parse(Buffer.from(msg.payload).toString('utf8')));
        if (dedupeBodies.size === 2) resolve();
      }
      origHandle(msg);
    };
  });
  mobile2.sendJson(Kind.HTTP_REQ, 501, {
    reqId,
    method: 'POST',
    path: '/api/chats/c1/read',
    headers: { 'content-type': 'application/json' },
    hasBody: false,
  });
  mobile2.sendJson(Kind.HTTP_REQ, 502, {
    reqId,
    method: 'POST',
    path: '/api/chats/c1/read',
    headers: { 'content-type': 'application/json' },
    hasBody: false,
  });
  await dupWait;
  assert.equal(postHits, 1);
  assert.deepEqual(dedupeBodies.get(501), { ok: true, hit: 1 });
  assert.deepEqual(dedupeBodies.get(502), { ok: true, hit: 1 });

  // Multi-chunk download with forced mid-transfer drop + sequence exhaustion rotations.
  const sessionsBefore = mobile2.stats().sessions;
  const downloaded = await client2.request('GET', '/api/chats/c1/files/big');
  assert.equal(downloaded.status, 200);
  assert.equal(midDropTriggered, true, 'mid-transfer socket drop should have triggered');
  assert.equal(targetHitCount, 1, 'target must serve the download exactly once');
  assert.equal(sha256Hex(downloaded.body), sha256Hex(dropBlob));
  assert.ok(mobile2.stats().sessions > sessionsBefore, 'drop/sequence exhaustion must rotate ephemeral ECDH session');

  // Replaying an old captured 0x03 must NOT disrupt the active session.
  mobileWs2.opened.at(-1).send(oldMobileHandshake);
  const afterReplay = await client2.request('GET', '/api/status');
  assert.equal(afterReplay.status, 200);

  // Simulate another fresh restart with same saved pairing: seq=1 ciphertext MUST differ (new keys).
  mobile2.close();
  desktop2.close();
  const mobileWs3 = createTrackingWebSocketFactory();
  const desktopWs3 = createTrackingWebSocketFactory();
  const desktop3 = createRemoteTransport({
    relay: relay.url,
    pairing: savedDesktop,
    WebSocketImpl: desktopWs3.WebSocketImpl,
    random: () => 0.05,
  });
  const mobile3 = createRemoteTransport({
    relay: relay.url,
    pairing: savedMobile,
    WebSocketImpl: mobileWs3.WebSocketImpl,
    random: () => 0.05,
  });
  desktop3.start();
  mobile3.start();
  await Promise.all([desktop3.waitForReady(), mobile3.waitForReady()]);
  const firstDataFrameRestart2 = mobileWs3.opened[0].sentBinary.find(frame => frame[0] === 0x02);
  assert.ok(firstDataFrameRestart2);
  assert.equal(firstDataFrameRestart1.subarray(1, 9).equals(firstDataFrameRestart2.subarray(1, 9)), true); // Both start at seq=1
  assert.equal(firstDataFrameRestart1.equals(firstDataFrameRestart2), false); // Different ephemeral keys -> different ciphertext!
  mobile3.close();
  desktop3.close();

  // Verify REPLACED stops automatic reconnect.
  const desktop4 = createRemoteTransport({
    relay: relay.url,
    pairing: savedDesktop,
    random: () => 0.05,
    onError() {},
  });
  const desktop5 = createRemoteTransport({
    relay: relay.url,
    pairing: savedDesktop,
    random: () => 0.05,
    onError() {},
  });
  desktop4.start();
  await waitFor(() => desktop4.state() === 'handshaking' || desktop4.state() === 'reconnecting' || desktop4.state() === 'ready');
  desktop5.start();
  await waitFor(() => desktop4.state() === 'stopped');
  assert.equal(desktop4.stats().stoppedReason, 'REPLACED');
  desktop4.close();
  desktop5.close();
});
