import { EventEmitter, once } from 'node:events';
import assert from 'node:assert/strict';
import { createRelay } from '../core.mjs';
import { openMemoryRelayStore } from '../memory-store.mjs';
import { attachWebSocketRelay } from '../websocket.mjs';

export class TestSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;

  send(data, { binary }, callback) {
    this.emit(binary ? 'binary' : 'control', binary ? Buffer.from(data) : JSON.parse(data));
    callback();
  }

  close(code, reason) {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.emit('close', code, reason);
  }

  terminate() { this.close(1006); }
  ping() { this.emit('pong'); }

  request(frame, response = this, event = 'control') {
    const result = once(response, event).then(([value]) => value);
    const binary = Buffer.isBuffer(frame);
    this.emit('message', binary ? frame : Buffer.from(JSON.stringify(frame)), binary);
    return result;
  }

  async connect(auth) {
    assert.deepEqual(await this.request(auth), { v: 1, op: 'connected' });
  }
}

export function testRelay(t, { now = Date.now, store = openMemoryRelayStore({ now }) } = {}) {
  const server = new EventEmitter();
  const close = attachWebSocketRelay(server, {
    // A new core handles each operation, even on the same live socket.
    connect: (...args) => createRelay(store, { now }).connect(...args),
    packet: (...args) => createRelay(store, { now }).packet(...args),
    disconnect: (...args) => createRelay(store, { now }).disconnect(...args),
  });
  t.after(async () => {
    await close();
    store.close();
  });
  return {
    socket() {
      const socket = new TestSocket();
      server.emit('connection', socket);
      return socket;
    },
  };
}
