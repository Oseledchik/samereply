import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { buildInviteUrl, DEFAULT_RELAY_URL, InviteParseError, parseInviteInput } from './invite.mjs';
import { createPhoneActions } from './phone.mjs';
import { createDesktopInvite } from './protocol.mjs';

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

test('invite parsing supports compact v2, dirty inputs, and safe diagnostics', async t => {
  const invite = await createDesktopInvite({ relay: DEFAULT_RELAY_URL });
  const expected = JSON.parse(invite.qr);
  const compactUrl = buildInviteUrl('https://samereply-relay.impria.app/app/', invite.qr);
  const compactHash = new URL(compactUrl).hash.slice(1);
  assert.deepEqual(JSON.parse(await parseInviteInput(compactHash, { source: 'hash' })), expected);
  assert.deepEqual(JSON.parse(await parseInviteInput(compactUrl, { source: 'input' })), expected);

  const wrapped = compactUrl.slice(0, 50) + '\n\u00a0 ' + compactUrl.slice(50, 120) + '\u200b\r\n' + compactUrl.slice(120) + '.)';
  assert.deepEqual(JSON.parse(await parseInviteInput(wrapped, { source: 'input' })), expected);
  assert.deepEqual(JSON.parse(await parseInviteInput(encodeURIComponent(compactHash), { source: 'hash' })), expected);

  const paddedStandardB64 = compactHash.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (compactHash.length % 4)) % 4);
  assert.deepEqual(JSON.parse(await parseInviteInput(paddedStandardB64, { source: 'hash' })), expected);

  const customInvite = await createDesktopInvite({ relay: 'ws://127.0.0.1:43123/relay' });
  const customUrl = buildInviteUrl('https://samereply-relay.impria.app/app/', customInvite.qr);
  assert.deepEqual(JSON.parse(await parseInviteInput(customUrl)), JSON.parse(customInvite.qr));

  await assert.rejects(
    () => parseInviteInput(compactHash.slice(0, 69), { source: 'hash' }),
    error => {
      assert.ok(error instanceof InviteParseError);
      assert.match(error.message, /src=hash, step=base64_decode, len=69, mod4=1/);
      assert.equal(error.message.includes(expected.secret), false);
      assert.equal(error.message.includes(compactHash.slice(0, 69)), false);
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
