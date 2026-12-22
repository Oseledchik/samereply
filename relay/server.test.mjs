import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { MAX_AUTH_BYTES, MAX_PACKET_BYTES } from './core.mjs';
import { desktopInvite, routeCredentials, scanInvite } from './fixtures/client.mjs';
import { startRelayServer } from './server.mjs';

const options = { timeout: 5_000 };

async function localServer(t, config) {
  const server = await startRelayServer({ port: 0, ...config });
  t.after(server.close);
  return { server, origin: `127.0.0.1:${server.address.port}`, url: `ws://127.0.0.1:${server.address.port}/relay` };
}

async function open(url, headers) {
  const socket = new WebSocket(url, { headers });
  await once(socket, 'open');
  return socket;
}

async function exchange(sender, data, receiver = sender, expectedBinary = true) {
  const reply = once(receiver, 'message');
  sender.send(data);
  const [message, binary] = await reply;
  assert.equal(binary, expectedBinary);
  return message;
}

test('the loopback server forwards ciphertext through two real WebSockets', options, async t => {
  const { server, origin, url } = await localServer(t);
  assert.equal(server.address.address, '127.0.0.1');
  for (const path of ['/relay', '/unrelated']) {
    const response = await fetch(`http://${origin}${path}`);
    assert.equal(response.status, 404);
    assert.equal(await response.text(), 'Not Found\n');
  }
  await assert.rejects(open(`ws://${origin}/unrelated`), /Unexpected server response: 404/);
  const [desk, phone] = await Promise.all([open(url), open(url)]);
  const invitation = await desktopInvite();
  const mobile = await scanInvite(invitation.qr);
  for (const [socket, credentials] of [[desk, invitation.auth], [phone, mobile.auth]]) {
    const reply = await exchange(socket, JSON.stringify(credentials), socket, false);
    assert.deepEqual(JSON.parse(reply), { v: 1, op: 'connected' });
  }
  const receivedHello = await exchange(phone, mobile.hello, desk);
  assert.deepEqual(receivedHello, mobile.hello);
  const desktop = await invitation.accept(receivedHello);
  for (const [sender, receiver, encrypt, decrypt, text] of [
    [desk, phone, desktop, mobile.channel, 'example from PC'],
    [phone, desk, mobile.channel, desktop, 'example from phone'],
  ]) {
    const packet = await encrypt.seal(text);
    const forwarded = await exchange(sender, packet, receiver);
    assert.deepEqual(forwarded, packet);
    assert.equal(await decrypt.open(forwarded), text);
  }
  const disconnected = Promise.all([once(desk, 'close'), once(phone, 'close')]);
  await server.close();
  assert.deepEqual((await disconnected).map(([code]) => code), [1001, 1001]);
});

test('ws preserves close code 1009 when maxPayload is exceeded', options, async t => {
  const { url } = await localServer(t);
  const socket = await open(url);
  const { desktop } = await routeCredentials();
  const reply = await exchange(socket, JSON.stringify(desktop), socket, false);
  assert.deepEqual(JSON.parse(reply), { v: 1, op: 'connected' });
  const closed = once(socket, 'close');
  socket.send(Buffer.alloc(MAX_PACKET_BYTES + 1));
  assert.equal((await closed)[0], 1009);
});

test('a second frame or an oversized auth frame is rejected before authentication', options, async t => {
  const { url } = await localServer(t);
  const { desktop } = await routeCredentials();
  const socket = await open(url);
  const frames = [];
  socket.on('message', data => frames.push(JSON.parse(data)));
  const closed = once(socket, 'close');
  // Coalesce the writes so ws receives both frames before the async join can complete.
  socket._socket.cork();
  socket.send(JSON.stringify(desktop));
  socket.send(Buffer.alloc(25));
  socket._socket.uncork();
  assert.equal((await closed)[0], 1008);
  assert.deepEqual(frames, [{ v: 1, op: 'error', code: 'BAD_FRAME' }]);

  const oversized = await open(url);
  const oversizedClosed = once(oversized, 'close');
  const response = await exchange(oversized, ' '.repeat(MAX_AUTH_BYTES + 1), oversized, false);
  assert.deepEqual(JSON.parse(response), { v: 1, op: 'error', code: 'BAD_FRAME' });
  assert.equal((await oversizedClosed)[0], 1008);
});

test('connections are limited by peer IP and take a slot until close', options, async t => {
  const { url } = await localServer(t, { maxConnectionsPerIp: 1 });
  const first = await open(url, { 'X-Forwarded-For': '192.0.2.1' });
  await assert.rejects(open(url, { 'X-Forwarded-For': '192.0.2.2' }), /Unexpected server response: 429/);
  const closed = once(first, 'close');
  first.close();
  await closed;
  await open(url);
});

test('trusted loopback forwarding uses the last valid address from the proxy', options, async t => {
  const { url } = await localServer(t, { maxConnectionsPerIp: 1, trustProxy: true });
  await open(url, { 'X-Forwarded-For': '192.0.2.1, 192.0.2.2' });
  await assert.rejects(open(url, { 'X-Forwarded-For': '192.0.2.3, 192.0.2.2' }), /Unexpected server response: 429/);
  await open(url, { 'X-Forwarded-For': '192.0.2.3' });
  await open(url, { 'X-Forwarded-For': 'invalid' });
  await assert.rejects(open(url), /Unexpected server response: 429/);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`relay CLI exits successfully on ${signal}`, options, async t => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], {
      env: { RELAY_PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exit = once(child, 'exit');
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exit;
    });
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout });
    const [ready] = await Promise.race([once(lines, 'line'), exit]);
    assert.equal(ready, 'RELAY_READY');
    child.kill(signal);
    assert.deepEqual(await exit, [0, null]);
  });
}
