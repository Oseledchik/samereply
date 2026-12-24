import { createPublicKey, verify, webcrypto } from 'node:crypto';

export const VERSION = 1;
export const MAX_AUTH_BYTES = 512;
export const MAX_PACKET_BYTES = 65_536;
export const MIN_PACKET_BYTES = 25;
export const PACKETS_PER_SECOND = 20;
const SIDES = ['desktop', 'mobile'];
const PREFIX = Buffer.from('SameReply relay route v1\0');

export class RelayError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function decode32(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64url');
  return bytes.toString('base64url') === value ? bytes : null;
}

async function authenticate(auth) {
  if (!auth || auth.op !== 'connect') throw new RelayError('BAD_FRAME');
  if (auth.v !== VERSION) throw new RelayError('VERSION');
  const { pair, side } = auth;
  const token = decode32(auth.token);
  const peerHash = decode32(auth.peerHash);
  if (!SIDES.includes(side) || !decode32(pair) || !token || !peerHash) {
    throw new RelayError('AUTH');
  }
  const ownHash = Buffer.from(await webcrypto.subtle.digest('SHA-256', token));
  const hashes = side === 'desktop' ? [ownHash, peerHash] : [peerHash, ownHash];
  // Both ends have different capabilities. Knowing a commitment is not enough to join.
  if (ownHash.equals(peerHash)) throw new RelayError('AUTH');
  const route = Buffer.from(await webcrypto.subtle.digest('SHA-256', Buffer.concat([PREFIX, ...hashes])));
  if (route.toString('base64url') !== pair) throw new RelayError('AUTH');
  return { pair, side };
}

// store.update performs an atomic read, synchronous mutation and write for one pair.
// update(pair, mutate) calls mutate(record), with a fresh record if none exists.
// passKey: raw Ed25519 public key (base64). Without it the relay is open, as in local tests.
export function createRelay(store, { now = Date.now, passKey } = {}) {
  const publicKey = passKey && createPublicKey({ format:'jwk',
    key:{ kty:'OKP', crv:'Ed25519', x:Buffer.from(passKey,'base64').toString('base64url') } });
  // Only the computer pays; its phones join the pair it opened.
  function subscription({ side, pass }) {
    if (!publicKey || side !== 'desktop') return {};
    const [, body, plan, until, signature] = /^(([a-f0-9]{32})\.(\d{13}))\.([a-f0-9]{128})$/.exec(pass) ?? [];
    if (!body || Number(until) <= now() || !verify(null, Buffer.from(body), publicKey, Buffer.from(signature, 'hex'))) {
      throw new RelayError('PLAN');
    }
    return { plan, until:Number(until) };
  }
  return {
    async connect(id, auth) {
      const { pair, side } = await authenticate(auth);
      const paid = subscription(auth);
      const replaced = await store.update(pair, record => {
        const previous = record[side].id;
        record[side].id = id;
        return previous;
      });
      return { connection: { id, pair, side, ...paid }, replaced };
    },

    async packet(connection, bytes) {
      if (!connection) throw new RelayError('AUTH');
      if (!(bytes instanceof Uint8Array) || bytes.byteLength < MIN_PACKET_BYTES) {
        throw new RelayError('BAD_FRAME');
      }
      if (bytes.byteLength > MAX_PACKET_BYTES) throw new RelayError('PACKET_SIZE');
      const { id, pair, side } = connection;
      const target = await store.update(pair, record => {
        const sender = record[side];
        if (sender.id !== id) throw new RelayError('STALE');
        const time = Math.max(now(), sender.at);
        const tokens = Math.min(PACKETS_PER_SECOND,
          sender.tokens + (time - sender.at) * PACKETS_PER_SECOND / 1_000);
        if (tokens < 1) throw new RelayError('RATE_LIMIT');
        sender.at = time;
        sender.tokens = tokens - 1;
        return record[side === 'desktop' ? 'mobile' : 'desktop'].id;
      });
      if (target === null) throw new RelayError('PEER_OFFLINE');
      return { target, bytes };
    },

    async disconnect({ id, pair, side }) {
      await store.update(pair, record => {
        if (record[side].id === id) record[side].id = null;
      });
    },
  };
}
