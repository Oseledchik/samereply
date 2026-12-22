import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createRelay, MAX_PACKET_BYTES, PACKETS_PER_SECOND } from './core.mjs';
import { openRelayStore } from './sqlite-store.mjs';
import { desktopInvite, routeCredentials, scanInvite } from './fixtures/client.mjs';
import { testRelay } from './fixtures/transport.mjs';

const options = { timeout: 5_000 };
const error = code => ({ v: 1, op: 'error', code });

test('QR pairing forwards encrypted packets in both directions and retains only routing metadata', options, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'samereply-relay-'));
  const path = join(dir, 'relay.sqlite');
  const relay = testRelay(t, { store: openRelayStore(path) });
  t.after(() => rm(dir, { recursive: true, force: true }));
  // Let Node emit its SQLite experimental warning before observing relay traffic.
  await new Promise(resolve => setImmediate(resolve));
  const logs = ['log', 'info', 'warn', 'error', 'debug'].map(method => t.mock.method(console, method));
  const desk = relay.socket();
  const phone = relay.socket();
  const invitation = await desktopInvite();
  const mobile = await scanInvite(invitation.qr);
  await desk.connect(invitation.auth);
  await phone.connect(mobile.auth);
  const hello = await phone.request(mobile.hello, desk, 'binary');
  assert.deepEqual(hello, mobile.hello);
  const badHello = Buffer.from(hello);
  badHello[93] ^= 1;
  await assert.rejects(invitation.accept(badHello), { name: 'OperationError' });
  const desktop = await invitation.accept(hello);
  assert.equal(await invitation.accept(hello), desktop);
  const differentPhone = await scanInvite(invitation.qr);
  await assert.rejects(invitation.accept(differentPhone.hello), /Invitation already used/);
  const confirmation = await desktop.seal('{"op":"paired"}');
  const forwardedConfirmation = await desk.request(confirmation, phone, 'binary');
  assert.deepEqual(JSON.parse(await mobile.channel.open(forwardedConfirmation)), { op: 'paired' });

  for (const [source, target, encoder, decoder, plain] of [
    [desk, phone, desktop, mobile.channel, 'Тест: ответ с ПК'],
    [phone, desk, mobile.channel, desktop, 'Тест: ответ с телефона'],
  ]) {
    const packet = await encoder.seal(plain);
    const received = await source.request(packet, target, 'binary');
    assert.deepEqual(received, packet);
    assert.equal(received.includes(Buffer.from(plain)), false);
    assert.equal(await decoder.open(received), plain);
    await assert.rejects(decoder.open(received), /Repeated/);
  }

  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db.prepare('SELECT pair, state FROM relay_routes').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].pair, invitation.auth.pair);
    for (const side of Object.values(JSON.parse(rows[0].state))) {
      assert.deepEqual(Object.keys(side).sort(), ['at', 'id', 'tokens']);
      assert.match(side.id, /^[0-9a-f-]{36}$/);
      assert.equal(typeof side.at, 'number');
      assert.equal(typeof side.tokens, 'number');
    }
    assert.equal(logs.reduce((count, method) => count + method.mock.callCount(), 0), 0);
  } finally {
    db.close();
  }
});

test('invalid proof, wrong version, and binary before authentication are rejected', options, async t => {
  const relay = testRelay(t);
  const auth = await routeCredentials();
  const other = await routeCredentials();
  const stranger = relay.socket();
  let deliveries = 0;
  stranger.on('binary', () => deliveries++);
  const desk = relay.socket();
  const phone = relay.socket();
  await desk.connect(auth.desktop);
  await phone.connect(auth.mobile);
  assert.deepEqual(await stranger.request({ ...auth.mobile, token: other.mobile.token }), error('AUTH'));
  assert.equal(stranger.readyState, 3);
  assert.deepEqual(await relay.socket().request({ ...auth.desktop, side: 'mobile' }), error('AUTH'));
  assert.deepEqual(await relay.socket().request({ ...auth.mobile, v: 2 }), error('VERSION'));
  assert.deepEqual(await relay.socket().request(Buffer.alloc(25)), error('BAD_FRAME'));
  const packet = Buffer.alloc(25, 7);
  assert.deepEqual(await desk.request(packet, phone, 'binary'), packet);
  assert.equal(deliveries, 0);
});

test('size and packet rate limits apply independently and rate survives reconnect', options, async t => {
  let time = 100;
  const relay = testRelay(t, { now: () => time });
  const auth = await routeCredentials();
  let desk = relay.socket();
  const phone = relay.socket();
  await desk.connect(auth.desktop);
  await phone.connect(auth.mobile);
  assert.deepEqual(await desk.request(Buffer.alloc(MAX_PACKET_BYTES + 1)), error('PACKET_SIZE'));
  const packet = Buffer.alloc(MAX_PACKET_BYTES);
  assert.deepEqual(await desk.request(packet, phone, 'binary'), packet);
  for (let i = 1; i < PACKETS_PER_SECOND; i++) {
    await desk.request(Buffer.alloc(25), phone, 'binary');
  }
  assert.deepEqual(await desk.request(Buffer.alloc(25)), error('RATE_LIMIT'));
  assert.deepEqual(await phone.request(Buffer.alloc(25), desk, 'binary'), Buffer.alloc(25));
  desk.terminate();
  desk = relay.socket();
  await desk.connect(auth.desktop);
  assert.deepEqual(await desk.request(Buffer.alloc(25)), error('RATE_LIMIT'));
  time += 50;
  assert.deepEqual(await desk.request(Buffer.alloc(25), phone, 'binary'), Buffer.alloc(25));
});

test('a new socket resumes forwarding after loss and replaces a half-open connection', options, async t => {
  const relay = testRelay(t);
  const invitation = await desktopInvite();
  const mobile = await scanInvite(invitation.qr);
  const desk = relay.socket();
  let phone = relay.socket();
  await desk.connect(invitation.auth);
  await phone.connect(mobile.auth);
  const desktop = await invitation.accept(await phone.request(mobile.hello, desk, 'binary'));
  async function fromDesktop(text, target) {
    const packet = await desktop.seal(text);
    const received = await desk.request(packet, target, 'binary');
    assert.equal(await mobile.channel.open(received), text);
  }
  await fromDesktop('before loss', phone);
  phone.terminate();
  const packet = await desktop.seal('peer offline');
  assert.deepEqual(await desk.request(packet), error('PEER_OFFLINE'));
  phone = relay.socket();
  await phone.connect(mobile.auth);
  await fromDesktop('after recovery', phone);
  const closed = once(phone, 'close');
  const replacement = relay.socket();
  await replacement.connect(mobile.auth);
  assert.deepEqual(await closed, [1008, 'REPLACED']);
  await fromDesktop('after replacement', replacement);
  const answer = await mobile.channel.seal('reply after replacement');
  assert.equal(await desktop.open(await replacement.request(answer, desk, 'binary')), 'reply after replacement');
});

test('the adapter caps queued bytes independently of the frame count', options, async t => {
  const relay = testRelay(t);
  const { desktop } = await routeCredentials();
  const socket = relay.socket();
  await socket.connect(desktop);
  const closed = once(socket, 'close');
  const packet = Buffer.alloc(MAX_PACKET_BYTES);
  for (let i = 0; i < 5; i++) socket.emit('message', packet, true);
  assert.deepEqual(await closed, [1008, 'BUSY']);
});

test('SQLite reopens with rate counters intact and removes stale socket routes', options, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'samereply-relay-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'relay.sqlite');
  const now = () => 100;
  const auth = await routeCredentials();
  const packet = Buffer.alloc(25);
  let store = openRelayStore(path, { now });
  try {
    const relay = createRelay(store, { now });
    const { connection } = await relay.connect('desk-before', auth.desktop);
    await relay.connect('phone-before', auth.mobile);
    for (let i = 0; i < PACKETS_PER_SECOND; i++) {
      assert.equal((await relay.packet(connection, packet)).target, 'phone-before');
    }
  } finally {
    store.close();
  }
  store = openRelayStore(path, { now });
  try {
    const relay = createRelay(store, { now });
    const { connection: desk } = await relay.connect('desk-after', auth.desktop);
    await assert.rejects(relay.packet(desk, packet), { code: 'RATE_LIMIT' });
    const { connection: phone } = await relay.connect('phone-after', auth.mobile);
    assert.equal((await relay.packet(phone, packet)).target, 'desk-after');
  } finally {
    store.close();
  }
});
