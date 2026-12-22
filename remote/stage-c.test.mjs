import assert from 'node:assert/strict';
import { needsHomeScreenHint } from './sw-core.mjs';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createPhonePairing } from '../phone-pairing.mjs';
import { startRelayServer } from '../relay/server.mjs';
import { startDialog } from '../server.mjs';
import { createRemoteClient } from './client.mjs';
import { parseInviteInput } from './invite.mjs';
import { createPairingSession } from './pairing-session.mjs';
import { scanDesktopInvite } from './protocol.mjs';
import { detectDeviceInfo, formatVerificationCode } from './sw-core.mjs';

const swSource = await readFile(new URL('./sw.js', import.meta.url), 'utf8');
const {
  HTML_CSP, buildResponseBody, buildResponseHeaders, findOwnerClient, formatSseEvent,
  injectRemoteMobileFlag, isSseRequest, serializeRequestHeaders, shouldBypassSw,
} = new Function('self', `${swSource}\nreturn { HTML_CSP, buildResponseBody, buildResponseHeaders, findOwnerClient,
  formatSseEvent, injectRemoteMobileFlag, isSseRequest, serializeRequestHeaders, shouldBypassSw };`)({ addEventListener() {} });

const TEST_TIMEOUT = 25_000;
const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

function createMemoryStore() {
  let state = { v: 1, pairs: [], events: [] };
  return {
    checkAvailable() {},
    load: () => ({ v: 1, pairs: state.pairs.map(p => ({ ...p })), events: state.events.map(e => ({ ...e })) }),
    save(next) {
      state = { v: 1, pairs: next.pairs.map(p => ({ ...p })), events: next.events.map(e => ({ ...e })) };
      return this.load();
    },
    appendEvent(current, { device, event }) {
      return {
        ...current,
        events: [...current.events, { at: new Date().toISOString(), device, event }].slice(-20),
      };
    },
  };
}

test('service worker helpers route paths, headers, CSP, SSE, and device metadata safely', () => {
  const origin = 'https://samereply-relay.impria.app';
  assert.equal(shouldBypassSw(`${origin}/relay`, origin), true);
  assert.equal(shouldBypassSw(`${origin}/relay/foo`, origin), true);
  assert.equal(shouldBypassSw(`${origin}/app`, origin), true);
  assert.equal(shouldBypassSw(`${origin}/app/`, origin), true);
  assert.equal(shouldBypassSw(`${origin}/app/sw.js`, origin), true);
  assert.equal(shouldBypassSw(`${origin}/app/vendor/jsQR.js`, origin), true);
  assert.equal(shouldBypassSw('https://other.example/app.js', origin), true);
  assert.equal(shouldBypassSw('data:image/png;base64,abc', origin), true);

  assert.equal(shouldBypassSw(`${origin}/`, origin), false);
  assert.equal(shouldBypassSw(`${origin}/style.css`, origin), false);
  assert.equal(shouldBypassSw(`${origin}/api/status`, origin), false);
  assert.equal(shouldBypassSw(`${origin}/api/events`, origin), false);

  assert.equal(isSseRequest('GET', `${origin}/api/events`, origin), true);
  assert.equal(isSseRequest('POST', `${origin}/api/events`, origin), false);
  assert.equal(isSseRequest('GET', `${origin}/api/status`, origin), false);

  const reqHeaders = serializeRequestHeaders(new Headers({
    'Content-Type': 'application/octet-stream',
    'X-File-Name': 'voice.webm',
    'Range': 'bytes=0-1023',
    'Accept': '*/*',
    'X-Dialog-Session': 'SHOULD-BE-STRIPPED',
    'Cookie': 'SHOULD-BE-STRIPPED',
  }));
  assert.deepEqual(reqHeaders, {
    'content-type': 'application/octet-stream',
    'x-file-name': 'voice.webm',
    range: 'bytes=0-1023',
    accept: '*/*',
  });

  const htmlResHeaders = buildResponseHeaders({
    'Content-Type': 'text/html; charset=UTF-8',
    'Content-Security-Policy': "frame-ancestors 'none'",
    'Set-Cookie': 'bad=1',
  }, 200);
  assert.equal(htmlResHeaders['content-security-policy'], HTML_CSP);
  assert.equal(htmlResHeaders['x-content-type-options'], 'nosniff');
  assert.equal(htmlResHeaders['set-cookie'], undefined);

  const jsResHeaders = buildResponseHeaders({ 'Content-Type': 'application/javascript' }, 200);
  assert.equal(jsResHeaders['content-security-policy'], undefined);
  assert.equal(jsResHeaders['x-content-type-options'], 'nosniff');

  assert.equal(buildResponseBody(new Uint8Array([1, 2]), 204), null);
  assert.equal(buildResponseBody(new Uint8Array([1, 2]), 304), null);
  assert.equal(buildResponseBody(new Uint8Array(0), 200), null);
  assert.deepEqual(buildResponseBody(new Uint8Array([7, 8]), 200), new Uint8Array([7, 8]));

  assert.equal(formatSseEvent({ keepalive: true }), ': keepalive\n\n');
  assert.equal(formatSseEvent({ data: 'changed' }), 'data: changed\n\n');
  assert.equal(formatSseEvent({ event: 'incoming\r\n', data: 'line1\nline2' }), 'event: incoming\ndata: line1\ndata: line2\n\n');

  const owner = findOwnerClient([
    { url: `${origin}/`, focused: true, visibilityState: 'visible' },
    { url: `${origin}/app/`, focused: false, visibilityState: 'visible' },
    { url: `${origin}/app/index.html`, focused: true, visibilityState: 'visible' },
  ], origin);
  assert.equal(owner.url, `${origin}/app/index.html`);
  assert.equal(findOwnerClient([{ url: `${origin}/` }], origin), null);

  assert.deepEqual(detectDeviceInfo('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), { deviceType: 'iphone', deviceName: 'iPhone' });
  assert.deepEqual(detectDeviceInfo('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)'), { deviceType: 'phone', deviceName: 'iPad' });
  assert.deepEqual(detectDeviceInfo('Mozilla/5.0 (Linux; Android 15; SM-S928B)'), { deviceType: 'android', deviceName: 'Android' });
  assert.deepEqual(detectDeviceInfo('Mozilla/5.0 (Macintosh; Intel Mac OS X)'), { deviceType: 'phone', deviceName: 'Телефон' });
  assert.equal(formatVerificationCode('482913'), '482 913');
});

test('sw.js stays a classic script and flags only the entry page as mobile', async () => {
  assert.equal(/^\s*(?:import|export)\s/m.test(swSource), false, 'sw.js must not use ES module import/export');

  const sampleHtml = new TextEncoder().encode('<!doctype html><html lang="ru"><body>hi</body></html>');
  const injected = new TextDecoder().decode(injectRemoteMobileFlag(sampleHtml, 'text/html; charset=utf-8', '/'));
  assert.ok(injected.includes('<html data-remote-mobile="1" lang="ru">'));
  const unchangedJs = injectRemoteMobileFlag(sampleHtml, 'application/javascript', '/app.js');
  assert.equal(unchangedJs, sampleHtml);
  const unchangedOtherHtml = injectRemoteMobileFlag(sampleHtml, 'text/html', '/other.html');
  assert.equal(unchangedOtherHtml, sampleHtml);

  const mobileCss = await readFile(new URL('../public/mobile.css', import.meta.url), 'utf8');
  assert.ok(mobileCss.includes('html[data-remote-mobile]'));
  assert.ok(mobileCss.includes('scroll-snap-type: x mandatory'));
  assert.ok(mobileCss.includes('.mobile-lang-row'));
});

test('Stage C end-to-end: pairing with verification code, approval gate, static UI byte-for-byte, SSE, and revoke', { timeout: TEST_TIMEOUT }, async t => {
  const relayServer = await startRelayServer({ port: 0 });
  const relayUrl = `ws://127.0.0.1:${relayServer.address.port}/relay`;
  const windowToken = randomBytes(24).toString('base64url');
  const proxyToken = randomBytes(24).toString('base64url');
  const runtime = await startDialog({
    demoLocale: 'ru',
    port: 0,
    sessionToken: Buffer.from(windowToken),
    proxySessionToken: Buffer.from(proxyToken),
  });

  let capturedInviteUrl = null;
  let desktopCandidate = null;
  let mobileCode = null;
  let mobileApproved = null;
  let mobileRevoked = false;
  let waitCandidateResolve;
  let waitCodeResolve;
  let waitApprovedResolve;
  let waitRevokedResolve;
  const candidatePromise = new Promise(resolve => { waitCandidateResolve = resolve; });
  const codePromise = new Promise(resolve => { waitCodeResolve = resolve; });
  const approvedPromise = new Promise(resolve => { waitApprovedResolve = resolve; });
  const revokedPromise = new Promise(resolve => { waitRevokedResolve = resolve; });

  const manager = createPhonePairing({
    store: createMemoryStore(),
    relayUrl,
    publicDir: PUBLIC_DIR,
    async renderQrPng(url) {
      capturedInviteUrl = url;
      return 'data:image/png;base64,TEST';
    },
    onChange(status) {
      if (status.invite?.state === 'candidate' && status.invite.candidate) {
        desktopCandidate = status.invite.candidate;
        waitCandidateResolve();
      }
    },
  });

  let mobileSession;
  let mobileClient;
  t.after(async () => {
    mobileClient?.closeAll();
    mobileSession?.close();
    manager.stop();
    await runtime.stop();
    await relayServer.close();
  });

  manager.start({ origin: runtime.origin, proxySessionToken: Buffer.from(proxyToken) });
  await manager.createInvite();
  assert.ok(capturedInviteUrl);

  const qrJson = await parseInviteInput(capturedInviteUrl, { source: 'camera' });
  const scan = await scanDesktopInvite(qrJson);
  mobileSession = createPairingSession({
    relay: scan.relay,
    scan,
    requireApproval: true,
    deviceName: 'iPhone',
    deviceType: 'iphone',
    onVerificationCode({ code }) {
      mobileCode = code;
      waitCodeResolve();
    },
    onApproved(info) {
      mobileApproved = info;
      waitApprovedResolve();
    },
    onRevoked() {
      mobileRevoked = true;
      waitRevokedResolve();
    },
    onMessage(msg) {
      mobileClient.handleMessage(msg);
    },
    onEpochChange() {
      mobileClient.handleEpochChange();
    },
  });
  mobileClient = createRemoteClient(mobileSession);
  mobileSession.start();

  await Promise.all([candidatePromise, codePromise]);
  assert.equal(desktopCandidate.deviceType, 'iphone');
  assert.equal(desktopCandidate.deviceName, 'iPhone');
  assert.match(mobileCode, /^\d{6}$/);
  assert.equal(desktopCandidate.code, mobileCode, 'SAS code must match on phone and PC');
  assert.equal(mobileApproved, null);

  // Before PC approval, API must return 403 immediately.
  const deniedStatus = await mobileClient.request('GET', '/api/status');
  assert.equal(deniedStatus.status, 403);

  // Approve on PC with edited name.
  manager.approveCandidate('Сергей iPhone');
  await approvedPromise;
  assert.equal(mobileApproved.deviceName, 'Сергей iPhone');
  assert.ok(mobileApproved.deviceId);

  // Static UI files must arrive byte-for-byte identical to public/.
  for (const [reqPath, diskPath] of [
    ['/', 'index.html'],
    ['/style.css', 'style.css'],
    ['/app.js', 'app.js'],
    ['/fonts/nunito-wordmark-900.woff2', 'fonts/nunito-wordmark-900.woff2'],
    ['/icons/whatsapp.svg', 'icons/whatsapp.svg'],
    ['/samereply.svg', 'samereply.svg'],
  ]) {
    const res = await mobileClient.request('GET', reqPath);
    assert.equal(res.status, 200, `${reqPath} should return 200`);
    const disk = await readFile(new URL(`../public/${diskPath}`, import.meta.url));
    assert.equal(Buffer.from(res.body).equals(disk), true, `${reqPath} bytes must match public/${diskPath}`);
  }

  // Traversal and disallowed static extensions must return 403.
  for (const forbidden of ['/../server.mjs', '/fonts/nunito-OFL.txt', '/app/sw.js', '/relay']) {
    const res = await mobileClient.request('GET', forbidden);
    assert.equal(res.status, 403, `${forbidden} must return 403`);
  }

  // /api/status succeeds and never leaks window or proxy session tokens.
  const statusRes = await mobileClient.request('GET', '/api/status');
  assert.equal(statusRes.status, 200);
  const statusText = statusRes.text();
  assert.equal(statusText.includes(windowToken), false);
  assert.equal(statusText.includes(proxyToken), false);
  assert.ok(statusRes.json().demo);

  // SSE /api/events opens cleanly.
  const sseOpened = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SSE_OPEN_TIMEOUT')), 5_000);
    const stream = mobileClient.openEvents('/api/events', {
      onOpen() {
        clearTimeout(timer);
        stream.close();
        resolve(true);
      },
      onError(err) {
        clearTimeout(timer);
        reject(err);
      },
    });
  });
  assert.equal(sseOpened, true);

  // Revoke ("Забыть устройство") notifies mobile.
  manager.forgetDevice(mobileApproved.deviceId);
  await revokedPromise;
  assert.equal(mobileRevoked, true);
  assert.equal(manager.status().count, 0);
});

test('Home Screen hint appears only in an unpaired iOS browser tab', () => {
  const iphone = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)', maxTouchPoints: 5 };
  assert.equal(needsHomeScreenHint(iphone), true);
  assert.equal(needsHomeScreenHint({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5 }), true);
  assert.equal(needsHomeScreenHint({ ...iphone, standalone: true }), false);
  assert.equal(needsHomeScreenHint({ ...iphone, hasPairing: true }), false);
  assert.equal(needsHomeScreenHint({ userAgent: 'Mozilla/5.0 (Linux; Android 16)', maxTouchPoints: 5 }), false);
  assert.equal(needsHomeScreenHint({ userAgent: 'Mozilla/5.0 (Macintosh)', maxTouchPoints: 0 }), false);
  assert.equal(needsHomeScreenHint(), false);
});
