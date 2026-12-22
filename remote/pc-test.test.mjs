import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startRelayServer } from '../relay/server.mjs';
import { createRemoteClient } from './client.mjs';
import { DEFAULT_RELAY_URL, InviteParseError, parseInviteInput } from './invite.mjs';
import { buildInviteUrl, startPcTest } from './pc-test.mjs';
import { createPhoneActions } from './phone.mjs';
import { createDesktopInvite, scanDesktopInvite } from './protocol.mjs';
import { createRemoteTransport } from './transport.mjs';

const TEST_TIMEOUT = 20_000;
const BROWSER_JS_FILES = [
  'phone.mjs',
  'sw.js',
  'sw-core.mjs',
  'qr-scanner.mjs',
  'pairing-session.mjs',
  'vendor/jsQR.js',
  'invite.mjs',
  'client.mjs',
  'transport.mjs',
  'protocol.mjs',
  'encoding.mjs',
];

function rawHttp(method, url, headers = {}) {
  const parsed = new URL(url);
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: parsed.hostname,
      port: Number(parsed.port),
      path: parsed.pathname + parsed.search,
      method,
      headers,
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        text: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    req.end();
  });
}
const rawHttpGet = (url, headers = {}) => rawHttp('GET', url, headers);

test('browser deploy files contain no node:* imports or Buffer and manifest is valid', async () => {
  for (const file of BROWSER_JS_FILES) {
    const source = await readFile(new URL(`./${file}`, import.meta.url), 'utf8');
    assert.equal(/\bnode:/.test(source), false, `${file} must not import node:*`);
    assert.equal(/\bBuffer\b/.test(source), false, `${file} must not reference Buffer`);
  }
  const phoneSource = await readFile(new URL('./phone.mjs', import.meta.url), 'utf8');
  assert.ok(phoneSource.includes('history.replaceState'));
  assert.ok(phoneSource.includes('indexedDB'));
  assert.ok(phoneSource.includes('./invite.mjs'));
  assert.equal(phoneSource.includes('./proxy.mjs'), false);
  assert.equal(phoneSource.includes('./allowlist.mjs'), false);

  const manifest = JSON.parse(await readFile(new URL('./manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.name, 'SameReply');
  assert.equal(manifest.icons[0].src, './samereply.svg');
  const icon = await readFile(new URL('./samereply.svg', import.meta.url), 'utf8');
  assert.ok(icon.includes('<svg'));

  const html = await readFile(new URL('./phone.html', import.meta.url), 'utf8');
  assert.ok(html.includes('apple-mobile-web-app-capable'));
  assert.ok(html.includes('manifest.webmanifest'));
  assert.ok(html.includes('./phone.mjs'));
  assert.ok(html.includes('id="pair-hint"'));
});

test('phone actions preserve active connection on empty or invalid invite input', async () => {
  let started = 0;
  let clearedSaved = 0;
  let saved = true;
  let status = 'канал установлен';
  let output = 'ok';
  let hint = '';
  let controls = { paired: true, ready: true };
  const actions = createPhoneActions({
    startTransport() { started++; },
    hasActiveOrSavedPair: () => saved,
    setStatus(text) { status = text; },
    showOutput(text) { output = text; },
    showPairHint(text) { hint = text; },
    updateControls(next) { controls = next; },
    onNewPairingStart() { clearedSaved++; saved = false; },
  });

  // Empty / whitespace input must not disconnect, clear saved pair, or change status.
  const emptyRes = await actions.beginPairingFromRaw('   \n\t ', 'input');
  assert.deepEqual(emptyRes, { ok: false, reason: 'empty' });
  assert.equal(started, 0);
  assert.equal(clearedSaved, 0);
  assert.equal(saved, true);
  assert.equal(status, 'канал установлен');
  assert.equal(output, 'ok');
  assert.equal(hint, 'Вставьте ссылку приглашения');
  assert.deepEqual(controls, { paired: true, ready: true });

  // Invalid invite while paired must not tear down existing state.
  const badRes = await actions.beginPairingFromRaw('not-a-valid-invite', 'hash');
  assert.equal(badRes.ok, false);
  assert.equal(started, 0);
  assert.equal(clearedSaved, 0);
  assert.equal(saved, true);
  assert.equal(status, 'канал установлен');
  assert.equal(hint, '');
  assert.match(output, /Не удалось прочитать приглашение/);
  assert.deepEqual(controls, { paired: true, ready: true });

  // Invalid invite while unpaired shows "нет пары" and keeps pairing controls visible.
  saved = false;
  const badUnpaired = await actions.beginPairingFromRaw('%%%bad', 'input');
  assert.equal(badUnpaired.ok, false);
  assert.equal(status, 'нет пары');
  assert.deepEqual(controls, { paired: false, ready: false });

  // Valid invite swaps transport only after parsing and scan succeed.
  const invite = await createDesktopInvite({ relay: DEFAULT_RELAY_URL });
  const compactUrl = buildInviteUrl('https://samereply-relay.impria.app/app/', invite.qr);
  const okRes = await actions.beginPairingFromRaw(compactUrl, 'input');
  assert.deepEqual(okRes, { ok: true });
  assert.equal(started, 1);
  assert.equal(clearedSaved, 1);
  assert.equal(status, 'подключаюсь');
  assert.deepEqual(controls, { paired: true, ready: false });
});

test('invite parsing supports compact v2, legacy JSON, dirty inputs, and safe diagnostics', async t => {
  const invite = await createDesktopInvite({ relay: DEFAULT_RELAY_URL });
  const expected = JSON.parse(invite.qr);
  const compactUrl = buildInviteUrl('https://samereply-relay.impria.app/app/', invite.qr);
  const legacyUrl = buildInviteUrl('https://samereply-relay.impria.app/app/', invite.qr, { format: 'json' });
  t.diagnostic(`invite url length: legacy=${legacyUrl.length}, compact=${compactUrl.length}`);
  assert.ok(compactUrl.length < legacyUrl.length - 250);

  const compactHash = new URL(compactUrl).hash.slice(1);
  assert.deepEqual(JSON.parse(await parseInviteInput(compactHash, { source: 'hash' })), expected);
  assert.deepEqual(JSON.parse(await parseInviteInput(compactUrl, { source: 'input' })), expected);

  const wrapped = compactUrl.slice(0, 50) + '\n\u00a0 ' + compactUrl.slice(50, 120) + '\u200b\r\n' + compactUrl.slice(120) + '.)';
  assert.deepEqual(JSON.parse(await parseInviteInput(wrapped, { source: 'input' })), expected);
  assert.deepEqual(JSON.parse(await parseInviteInput(encodeURIComponent(compactHash), { source: 'hash' })), expected);

  const paddedStandardB64 = compactHash.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (compactHash.length % 4)) % 4);
  assert.deepEqual(JSON.parse(await parseInviteInput(paddedStandardB64, { source: 'hash' })), expected);

  const legacyHash = new URL(legacyUrl).hash.slice(1);
  assert.deepEqual(JSON.parse(await parseInviteInput(legacyHash, { source: 'hash' })), expected);
  assert.deepEqual(JSON.parse(await parseInviteInput(invite.qr, { source: 'input' })), expected);

  const customInvite = await createDesktopInvite({ relay: 'ws://127.0.0.1:43123/relay' });
  const customUrl = buildInviteUrl('https://samereply-relay.impria.app/app/', customInvite.qr);
  assert.deepEqual(JSON.parse(await parseInviteInput(customUrl)), JSON.parse(customInvite.qr));

  const truncatedMod1 = legacyHash.slice(0, 69);
  await assert.rejects(
    () => parseInviteInput(truncatedMod1, { source: 'hash' }),
    error => {
      assert.ok(error instanceof InviteParseError);
      assert.match(error.message, /src=hash, step=base64_decode, len=69, mod4=1, head="eyJ2Ij"/);
      assert.equal(error.message.includes(expected.secret), false);
      assert.equal(error.message.includes(truncatedMod1), false);
      return true;
    },
  );
  await assert.rejects(
    () => parseInviteInput(compactHash.slice(0, 120), { source: 'hash' }),
    error => error instanceof InviteParseError && error.step === 'binary_unpack' && error.length === 120,
  );
  await assert.rejects(
    () => parseInviteInput('%%%invalid', { source: 'hash' }),
    error => error instanceof InviteParseError && error.step === 'percent_decode',
  );
});

test('pc-test local pairing page enforces path/Host/no-CORS, handles expiry -> new QR, hides QR after pairing, and reconnects without QR', { timeout: TEST_TIMEOUT }, async t => {
  const stateDir = await mkdtemp(join(tmpdir(), 'samereply-pc-test-'));
  const relayServer = await startRelayServer({ port: 0 });
  const relayUrl = `ws://127.0.0.1:${relayServer.address.port}/relay`;
  const logs1 = [];
  const logs2 = [];
  const openedUrls = [];
  let terminalQrCalled = false;
  let savedMobilePairing = null;

  const pc1 = await startPcTest({
    relayUrl,
    appUrl: 'https://samereply-relay.impria.app/app/',
    stateDir,
    inviteTtlMs: 250,
    log: line => logs1.push(line),
    openBrowser: async url => {
      openedUrls.push(url);
      return true;
    },
    renderQr: async () => {
      terminalQrCalled = true;
      return 'QR_TERMINAL';
    },
  });
  let mobile1;
  let mobile2;
  let pc2;
  let pc3;
  t.after(async () => {
    mobile1?.close();
    mobile2?.close();
    await pc1?.stop();
    await pc2?.stop();
    await pc3?.stop();
    await relayServer.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  assert.equal(pc1.usedSavedPairing, false);
  assert.equal(terminalQrCalled, false, 'terminal QR must be off by default');
  assert.equal(existsSync(join(stateDir, 'invite.png')), false, 'invite.png must not be written by default');
  assert.equal(openedUrls.length, 1);
  assert.equal(openedUrls[0], pc1.pairingPageUrl);
  const pageOrigin = new URL(pc1.pairingPageUrl).origin;

  // Wrong Host -> 403, wrong path -> 404, no CORS headers.
  const badHost = await rawHttpGet(`${pc1.pairingPageUrl}/qr.svg`, { Host: 'evil.example' });
  assert.equal(badHost.status, 403);
  const badPath = await rawHttpGet(`${pageOrigin}/wrong-token/qr.svg`);
  assert.equal(badPath.status, 404);
  assert.equal(badPath.headers['access-control-allow-origin'], undefined);

  // Valid page and QR SVG without external resources.
  const pageRes = await rawHttpGet(pc1.pairingPageUrl);
  assert.equal(pageRes.status, 200);
  assert.equal(pageRes.headers['access-control-allow-origin'], undefined);
  assert.ok(pageRes.text.includes('Наведите камеру телефона на QR'));
  assert.ok(pageRes.text.includes('Готово. Можно закрыть это окно'));
  assert.ok(pageRes.text.includes('Показать новый QR'));
  assert.equal(/https?:\/\//i.test(pageRes.text), false, 'pairing page must not reference external origins');

  const firstSvgRes = await rawHttpGet(`${pc1.pairingPageUrl}/qr.svg`);
  assert.equal(firstSvgRes.status, 200);
  assert.match(firstSvgRes.headers['content-type'], /^image\/svg\+xml/);
  assert.ok(firstSvgRes.text.includes('<svg'));

  // Wait for expiry -> qr.svg must return 410 Gone.
  await new Promise(resolve => setTimeout(resolve, 320));
  const expiredQrRes = await rawHttpGet(`${pc1.pairingPageUrl}/qr.svg`);
  assert.equal(expiredQrRes.status, 410);
  const expiredState = JSON.parse((await rawHttpGet(`${pc1.pairingPageUrl}/state`)).text);
  assert.equal(expiredState.expired, true);
  assert.equal(expiredState.inviteAvailable, false);

  // Requesting a new invite with wrong Origin -> 403.
  const badOriginNew = await rawHttp('POST', `${pc1.pairingPageUrl}/new`, { Origin: 'https://evil.example' });
  assert.equal(badOriginNew.status, 403);

  // Requesting a new invite with matching Origin creates a fresh QR.
  const oldInviteUrl = pc1.inviteUrl;
  const freshStateRes = await rawHttp('POST', `${pc1.pairingPageUrl}/new`, { Origin: pageOrigin });
  assert.equal(freshStateRes.status, 200);
  const freshState = JSON.parse(freshStateRes.text);
  assert.equal(freshState.inviteAvailable, true);
  assert.equal(freshState.expired, false);
  assert.ok(pc1.inviteUrl && pc1.inviteUrl !== oldInviteUrl);

  const secondSvgRes = await rawHttpGet(`${pc1.pairingPageUrl}/qr.svg`);
  assert.equal(secondSvgRes.status, 200);
  assert.notEqual(secondSvgRes.text, firstSvgRes.text);

  // Complete pairing with the refreshed invite URL using the browser parser.
  const qrJson = await parseInviteInput(pc1.inviteUrl, { source: 'hash' });
  const scan = await scanDesktopInvite(qrJson);
  let client1;
  mobile1 = createRemoteTransport({
    relay: relayUrl,
    scan,
    onPaired(p) { savedMobilePairing = p; },
    onMessage(msg) { client1.handleMessage(msg); },
    onEpochChange() { client1.handleEpochChange(); },
  });
  client1 = createRemoteClient(mobile1);
  mobile1.start();

  await Promise.all([pc1.waitForReady(), mobile1.waitForReady()]);
  const res1 = await client1.request('GET', '/api/status');
  assert.equal(res1.status, 200);
  assert.ok(res1.json().demo);

  // After pairing, QR and /new must return 410 Gone and state must show paired=true.
  const afterPairQr = await rawHttpGet(`${pc1.pairingPageUrl}/qr.svg`);
  assert.equal(afterPairQr.status, 410);
  const afterPairNew = await rawHttp('POST', `${pc1.pairingPageUrl}/new`, { Origin: pageOrigin });
  assert.equal(afterPairNew.status, 410);
  const afterPairState = JSON.parse((await rawHttpGet(`${pc1.pairingPageUrl}/state`)).text);
  assert.equal(afterPairState.paired, true);
  assert.equal(afterPairState.inviteAvailable, false);
  assert.equal(afterPairState.status, 'канал установлен');

  const fileStat = await stat(pc1.stateFile);
  assert.equal(fileStat.mode & 0o777, 0o600);
  const savedRecord = JSON.parse(await readFile(pc1.stateFile, 'utf8'));
  const logText1 = logs1.join('\n');
  assert.ok(logText1.includes('ждём телефон'));
  assert.ok(logText1.includes('телефон подключён'));
  assert.ok(logText1.includes('пара сохранена'));
  assert.ok(logText1.includes('канал установлен'));
  for (const secret of [
    savedRecord.pairing.pairingKey,
    savedRecord.pairing.ownToken,
    savedRecord.pairing.peerHash,
    savedMobilePairing.ownToken,
  ]) {
    assert.equal(logText1.includes(secret), false, 'pairing secret must not appear in terminal logs');
  }

  // Stop both sides and restart WITHOUT QR, --new, or pairing page.
  client1.closeAll();
  mobile1.close();
  mobile1 = null;
  await pc1.stop();

  pc2 = await startPcTest({
    relayUrl,
    stateDir,
    log: line => logs2.push(line),
    openBrowser: async () => {
      throw new Error('browser must not open when reusing saved pairing');
    },
  });
  assert.equal(pc2.usedSavedPairing, true);
  assert.equal(pc2.pairingPageUrl, null);
  assert.equal(pc2.inviteUrl, null);

  let client2;
  mobile2 = createRemoteTransport({
    relay: relayUrl,
    pairing: savedMobilePairing,
    onMessage(msg) { client2.handleMessage(msg); },
    onEpochChange() { client2.handleEpochChange(); },
  });
  client2 = createRemoteClient(mobile2);
  mobile2.start();
  await Promise.all([pc2.waitForReady(), mobile2.waitForReady()]);
  const res2 = await client2.request('GET', '/api/status');
  assert.equal(res2.status, 200);
  assert.ok(res2.json().demo);
  client2.closeAll();
  mobile2.close();
  mobile2 = null;
  await pc2.stop();

  // Optional --png and --terminal flags still work without overwriting saved pairing.
  let termCalled = false;
  pc3 = await startPcTest({
    relayUrl,
    stateDir,
    forceNew: true,
    writePng: true,
    printTerminalQr: true,
    log() {},
    openBrowser: async () => true,
    renderQr: async () => { termCalled = true; return 'QR'; },
  });
  assert.equal(termCalled, true);
  assert.ok(pc3.invitePngPath && existsSync(pc3.invitePngPath));
  const pngStat = await stat(pc3.invitePngPath);
  assert.equal(pngStat.mode & 0o777, 0o600);
  const stillOld = JSON.parse(await readFile(pc3.stateFile, 'utf8'));
  assert.equal(stillOld.pairing.pair, savedRecord.pairing.pair);
});
