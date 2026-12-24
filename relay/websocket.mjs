import { webcrypto } from 'node:crypto';
import { MAX_AUTH_BYTES, MAX_PACKET_BYTES, RelayError, VERSION } from './core.mjs';

export const websocketOptions = { maxPayload: MAX_PACKET_BYTES, perMessageDeflate: false };
export const MAX_CONNECTIONS = 2_500;
const OPEN = 1;
const MAX_PENDING = 32;
const MAX_PER_PLAN = 8;
const MAX_BUFFERED = 4 * MAX_PACKET_BYTES;

// Accepts an existing ws-compatible WebSocketServer. It owns the sockets for
// exactly one relay instance. The caller owns the HTTP upgrade and TLS.
export function attachWebSocketRelay(server, relay, { maxConnections = MAX_CONNECTIONS } = {}) {
  const sockets = new Map();
  const pending = new Set();
  function track(work) {
    pending.add(work);
    void work.then(() => pending.delete(work));
    return work;
  }
  function disconnect(connection) {
    return track(relay.disconnect(connection).catch(() => {}));
  }
  function retire(state) {
    if (!sockets.delete(state.id)) return;
    clearTimeout(state.authTimer);
    if (state.connection) disconnect(state.connection);
  }
  function abort(state, code) {
    retire(state);
    if (state.socket.readyState !== OPEN) return;
    if (code) state.socket.close(1008, code);
    else state.socket.terminate();
  }
  function send(state, data, binary = false) {
    const { socket } = state;
    const size = binary ? data.byteLength : Buffer.byteLength(data);
    if (!sockets.has(state.id) || socket.readyState !== OPEN) return false;
    if (socket.bufferedAmount + size > MAX_BUFFERED) {
      abort(state, 'BACKPRESSURE');
      return false;
    }
    try {
      socket.send(data, { binary }, error => { if (error) abort(state); });
      return true;
    } catch {
      abort(state);
      return false;
    }
  }
  const control = (state, message) => send(state, JSON.stringify({ v: VERSION, ...message }));

  async function receive(state, data, binary) {
    if (!sockets.has(state.id)) return;
    try {
      if (!state.connection) {
        let auth;
        try { auth = JSON.parse(data.toString('utf8')); } catch { throw new RelayError('BAD_FRAME'); }
        const { connection, replaced } = await relay.connect(state.id, auth);
        if (!sockets.has(state.id)) {
          await disconnect(connection);
          return;
        }
        // One plan is one computer: up to 3 phones, an invitation and sockets being replaced.
        const { plan } = connection;
        if (plan && [...sockets.values()].filter(other => other.connection?.plan === plan).length >= MAX_PER_PLAN) {
          await disconnect(connection);
          throw new RelayError('PLAN');
        }
        state.connection = connection;
        clearTimeout(state.authTimer);
        const old = sockets.get(replaced);
        if (old) abort(old, 'REPLACED');
        control(state, { op: 'connected' });
        return;
      }

      if (!binary) throw new RelayError('BAD_FRAME');
      const { target, bytes } = await relay.packet(state.connection, data);
      const peer = sockets.get(target);
      if (!peer?.connection || !send(peer, bytes, true)) throw new RelayError('PEER_OFFLINE');
    } catch (error) {
      const code = error instanceof RelayError ? error.code : 'INTERNAL';
      control(state, { op: 'error', code });
      if (!state.connection || ['BAD_FRAME', 'STALE', 'INTERNAL'].includes(code)) {
        abort(state, code);
      }
    }
  }

  function onConnection(socket) {
    socket.binaryType = 'nodebuffer';
    let state;
    socket.on('error', () => { if (state) abort(state); });
    if (sockets.size >= maxConnections) {
      socket.close(1013, 'BUSY');
      return;
    }
    const id = webcrypto.randomUUID();
    state = { id, socket, connection: null, alive: true, queued: 0, queuedBytes: 0, tail: Promise.resolve() };
    sockets.set(id, state);
    state.authTimer = setTimeout(() => abort(state, 'AUTH_TIMEOUT'), 5_000).unref();
    socket.on('close', () => retire(state));
    socket.on('pong', () => { state.alive = true; });
    socket.on('message', (data, binary) => {
      if (!sockets.has(id)) return;
      const size = data.byteLength;
      if (!state.connection && (binary || size > MAX_AUTH_BYTES || state.queued > 0)) {
        control(state, { op: 'error', code: 'BAD_FRAME' });
        abort(state, 'BAD_FRAME');
        return;
      }
      if (state.queued >= MAX_PENDING || state.queuedBytes + size > MAX_BUFFERED) {
        abort(state, 'BUSY');
        return;
      }
      state.queued++;
      state.queuedBytes += size;
      state.tail = track(state.tail.then(() => receive(state, data, binary))
        .finally(() => {
          state.queued--;
          state.queuedBytes -= size;
        }));
    });
  }

  const heartbeat = setInterval(() => {
    for (const state of sockets.values()) {
      try {
        if (!state.alive || state.socket.readyState !== OPEN) abort(state);
        else if (state.connection?.until <= Date.now()) abort(state, 'PLAN');
        else {
          state.alive = false;
          state.socket.ping();
        }
      } catch {
        abort(state);
      }
    }
  }, 30_000).unref();
  server.on('connection', onConnection);
  return async function close() {
    server.off('connection', onConnection);
    clearInterval(heartbeat);
    for (const state of sockets.values()) {
      retire(state);
      if (state.socket.readyState === OPEN) state.socket.close(1001);
    }
    while (pending.size) await Promise.all(pending);
  };
}
