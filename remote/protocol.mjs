import {
  base64UrlToBytes,
  bytesToBase64Url,
  concatBytes,
  decodeCanonical32,
  decodeJson,
  encodeUtf8,
  equalBytes,
  randomBytes,
  readUint32BE,
  readUint64BE,
  toUint8Array,
  wipeBytes,
  writeUint32BE,
  writeUint64BE,
} from './encoding.mjs';

export const VERSION = 1;
export const FRAME_HELLO = 0x01;
export const FRAME_DATA = 0x02;
export const FRAME_HANDSHAKE = 0x03;

export const MAX_PACKET_BYTES = 65_536;
export const MIN_PACKET_BYTES = 25;
export const DATA_HEADER_BYTES = 9;
export const GCM_TAG_BYTES = 16;
export const MAX_PLAINTEXT_BYTES = MAX_PACKET_BYTES - DATA_HEADER_BYTES - GCM_TAG_BYTES;
export const ENVELOPE_HEADER_BYTES = 20;
export const MAX_PAYLOAD_BYTES = MAX_PLAINTEXT_BYTES - ENVELOPE_HEADER_BYTES;
export const HELLO_BYTES = 94;
export const HANDSHAKE_BYTES = 132;
export const HANDSHAKE_VERSION = 0x01;
export const QR_TTL_MS = 120_000;
export const PACKETS_PER_SECOND = 20;
export const MAX_SAFE_SEQUENCE = 0x1_0000_0000n;

export const Kind = Object.freeze({
  SESSION_READY: 0x01,
  ACK: 0x02,
  HTTP_REQ: 0x03,
  HTTP_RES: 0x04,
  BODY_CHUNK: 0x05,
  SSE_EVENT: 0x06,
  STREAM_END: 0x07,
  STREAM_ABORT: 0x08,
  PAIR_CONTROL: 0x09,
  ERROR: 0x0a,
});

export const Flags = Object.freeze({
  FIRST: 0x01,
  LAST: 0x02,
  JSON: 0x04,
  EOF: 0x08,
});

const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
const ROUTE_PREFIX = encodeUtf8('SameReply relay route v1\0');
const HELLO_PREFIX = 'SameReply relay hello v1\0';
const DATA_INFO_PREFIX = 'SameReply relay data v1\0';
const PAIRING_INFO = encodeUtf8('SameReply remote pairing v1');
const HS_AUTH_INFO_PREFIX = 'SameReply remote hs-auth v1\0';
const HS_TRANSCRIPT_PREFIX = encodeUtf8('SameReply remote hs v1\0');
const SAS_INFO = encodeUtf8('SameReply remote sas v1');

const subtle = () => globalThis.crypto.subtle;
const peerSideOf = side => (side === 'desktop' ? 'mobile' : 'desktop');
const sideByteOf = side => (side === 'desktop' ? 0x01 : 0x02);
const helloAAD = pair => encodeUtf8(HELLO_PREFIX + pair);

async function sha256(bytes) {
  return new Uint8Array(await subtle().digest('SHA-256', toUint8Array(bytes)));
}

async function importAesKey(raw) {
  return subtle().importKey('raw', toUint8Array(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function importHkdfMaterial(raw) {
  return subtle().importKey('raw', toUint8Array(raw), 'HKDF', false, ['deriveKey', 'deriveBits']);
}

async function deriveAes256Key(material, salt, info) {
  return subtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function deriveHmacKey(material, salt, info) {
  return subtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info },
    material,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify'],
  );
}

async function derivePairingKeyBytes(ecdhBits, pairBytes) {
  const material = await importHkdfMaterial(ecdhBits);
  const derived = await subtle().deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: pairBytes, info: PAIRING_INFO },
    material,
    256,
  );
  return new Uint8Array(derived);
}

async function deriveDataKeys(ecdhBits, saltBytes, side) {
  const material = await importHkdfMaterial(ecdhBits);
  const txKey = await deriveAes256Key(material, saltBytes, encodeUtf8(DATA_INFO_PREFIX + side));
  const rxKey = await deriveAes256Key(material, saltBytes, encodeUtf8(DATA_INFO_PREFIX + peerSideOf(side)));
  return { txKey, rxKey };
}

async function handshakeAuthKey(pairingKeyBytes, pairBytes, side) {
  const material = await importHkdfMaterial(pairingKeyBytes);
  return deriveHmacKey(material, pairBytes, encodeUtf8(HS_AUTH_INFO_PREFIX + side));
}

function assertSide(side) {
  if (side !== 'desktop' && side !== 'mobile') throw new Error('INVALID_SIDE');
}

function validatePairingRecord(pairing) {
  if (!pairing || typeof pairing !== 'object') throw new Error('INVALID_PAIRING');
  assertSide(pairing.side);
  const pairBytes = decodeCanonical32(pairing.pair);
  const ownToken = decodeCanonical32(pairing.ownToken);
  const peerHash = decodeCanonical32(pairing.peerHash);
  const pairingKeyBytes = decodeCanonical32(pairing.pairingKey);
  if (!pairBytes || !ownToken || !peerHash || !pairingKeyBytes) throw new Error('INVALID_PAIRING');
  return { pairBytes, ownToken, peerHash, pairingKeyBytes };
}

function assertRelayUrl(relay) {
  if (typeof relay !== 'string') throw new Error('INVALID_RELAY_URL');
  let parsed;
  try {
    parsed = new URL(relay);
  } catch {
    throw new Error('INVALID_RELAY_URL');
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new Error('INVALID_RELAY_URL');
  }
  return relay;
}

export function buildConnectAuth({ pair, side, token, peerHash }) {
  assertSide(side);
  return { v: VERSION, op: 'connect', pair, side, token, peerHash };
}

export async function createRouteCredentials() {
  const desktopToken = randomBytes(32);
  const mobileToken = randomBytes(32);
  const desktopHash = await sha256(desktopToken);
  const mobileHash = await sha256(mobileToken);
  const pair = bytesToBase64Url(await sha256(concatBytes(ROUTE_PREFIX, desktopHash, mobileHash)));
  return {
    pair,
    desktopToken: bytesToBase64Url(desktopToken),
    mobileToken: bytesToBase64Url(mobileToken),
    desktopHash: bytesToBase64Url(desktopHash),
    mobileHash: bytesToBase64Url(mobileHash),
    desktopAuth: buildConnectAuth({
      pair,
      side: 'desktop',
      token: bytesToBase64Url(desktopToken),
      peerHash: bytesToBase64Url(mobileHash),
    }),
    mobileAuth: buildConnectAuth({
      pair,
      side: 'mobile',
      token: bytesToBase64Url(mobileToken),
      peerHash: bytesToBase64Url(desktopHash),
    }),
  };
}

function dataParams(pairBytes, header) {
  const iv = new Uint8Array(12);
  iv.set(header.subarray(1, 9), 4);
  return {
    name: 'AES-GCM',
    iv,
    additionalData: concatBytes(pairBytes, header),
  };
}

export function peekDataSequence(frame) {
  const view = toUint8Array(frame);
  if (view.byteLength < MIN_PACKET_BYTES || view[0] !== FRAME_DATA) return null;
  return readUint64BE(view, 1);
}

export function createDataCipher({ pairBytes, txKey, rxKey, maxSafeSequence = MAX_SAFE_SEQUENCE }) {
  const pairCopy = pairBytes.slice();
  let txSeq = 0n;
  let rxLast = 0n;
  return {
    get txSeq() {
      return txSeq;
    },
    get rxLast() {
      return rxLast;
    },
    canSealMore() {
      return txSeq + 1n < maxSafeSequence;
    },
    async seal(plaintext) {
      const next = txSeq + 1n;
      if (next >= maxSafeSequence) throw new Error('SEQUENCE_EXHAUSTED');
      txSeq = next;
      const header = new Uint8Array(DATA_HEADER_BYTES);
      header[0] = FRAME_DATA;
      writeUint64BE(header, 1, next);
      const plain = toUint8Array(plaintext);
      const sealed = new Uint8Array(await subtle().encrypt(dataParams(pairCopy, header), txKey, plain));
      return concatBytes(header, sealed);
    },
    async open(frame) {
      const view = toUint8Array(frame);
      if (view.byteLength < MIN_PACKET_BYTES || view.byteLength > MAX_PACKET_BYTES || view[0] !== FRAME_DATA) {
        throw new Error('INVALID_DATA_FRAME');
      }
      const seq = readUint64BE(view, 1);
      if (seq <= rxLast) throw new Error('REPLAYED_DATA_FRAME');
      const plain = new Uint8Array(
        await subtle().decrypt(dataParams(pairCopy, view.subarray(0, DATA_HEADER_BYTES)), rxKey, view.subarray(DATA_HEADER_BYTES)),
      );
      rxLast = seq;
      return plain;
    },
  };
}

export async function createDesktopInvite({ relay, ttlMs = QR_TTL_MS, now = Date.now } = {}) {
  assertRelayUrl(relay);
  const keys = await subtle().generateKey(ECDH, false, ['deriveBits']);
  const desktopPub = new Uint8Array(await subtle().exportKey('raw', keys.publicKey));
  const route = await createRouteCredentials();
  const pairBytes = decodeCanonical32(route.pair);
  let secret = randomBytes(32);
  let privateKey = keys.privateKey;
  const createdAt = now();
  const expiresAt = createdAt + ttlMs;

  let state = 'waiting';
  let acceptedHelloHash = null;
  let cachedPairedPacket = null;
  let pendingPairing = null;

  function wipeSecrets() {
    if (secret) wipeBytes(secret);
    secret = null;
    privateKey = null;
    acceptedHelloHash = null;
    cachedPairedPacket = null;
    pendingPairing = null;
  }

  function checkExpiry() {
    if (state !== 'confirmed' && state !== 'expired' && now() > expiresAt) {
      state = 'expired';
      wipeSecrets();
    }
    return state === 'expired';
  }

  const qrObject = {
    v: VERSION,
    relay,
    pair: route.pair,
    mobileToken: route.mobileToken,
    desktopHash: route.desktopHash,
    desktopKey: bytesToBase64Url(desktopPub),
    secret: bytesToBase64Url(secret),
    expiresAt,
  };

  return {
    relay,
    pair: route.pair,
    auth: route.desktopAuth,
    expiresAt,
    qr: JSON.stringify(qrObject),
    state() {
      checkExpiry();
      return state;
    },
    async acceptHello(helloInput) {
      if (state === 'confirmed') throw new Error('INVITE_CONFIRMED');
      if (checkExpiry()) throw new Error('INVITE_EXPIRED');
      const hello = toUint8Array(helloInput);
      if (hello.byteLength !== HELLO_BYTES || hello[0] !== FRAME_HELLO) {
        throw new Error('INVALID_HELLO');
      }
      const helloHash = await sha256(hello);
      if (state === 'hello_accepted') {
        if (!equalBytes(helloHash, acceptedHelloHash)) throw new Error('INVITE_USED');
        return { pairedPacket: cachedPairedPacket.slice(), replayed: true };
      }
      const phonePubBytes = new Uint8Array(
        await subtle().decrypt(
          { name: 'AES-GCM', iv: hello.subarray(1, 13), additionalData: helloAAD(route.pair) },
          await importAesKey(secret),
          hello.subarray(13),
        ),
      );
      if (phonePubBytes.byteLength !== 65 || phonePubBytes[0] !== 0x04) {
        throw new Error('INVALID_MOBILE_KEY');
      }
      const phonePub = await subtle().importKey('raw', phonePubBytes, ECDH, false, []);
      const ecdhBits = new Uint8Array(await subtle().deriveBits({ name: 'ECDH', public: phonePub }, privateKey, 256));
      const pairKeys = await deriveDataKeys(ecdhBits, pairBytes, 'desktop');
      const pairingKey = await derivePairingKeyBytes(ecdhBits, pairBytes);
      wipeBytes(ecdhBits);

      const pairCipher = createDataCipher({ pairBytes, ...pairKeys });
      cachedPairedPacket = await pairCipher.seal(encodeUtf8('{"op":"paired"}'));
      acceptedHelloHash = helloHash;
      pendingPairing = {
        pair: route.pair,
        side: 'desktop',
        ownToken: route.desktopToken,
        peerHash: route.mobileHash,
        pairingKey: bytesToBase64Url(pairingKey),
      };
      wipeBytes(pairingKey);
      // After deriving pairingKey we no longer need the invitation's ECDH private key.
      privateKey = null;
      state = 'hello_accepted';
      return { pairedPacket: cachedPairedPacket.slice(), replayed: false };
    },
    async confirmWithHandshake(hsInput) {
      if (state !== 'hello_accepted') throw new Error(state === 'confirmed' ? 'INVITE_CONFIRMED' : 'INVITE_NOT_READY');
      if (checkExpiry()) throw new Error('INVITE_EXPIRED');
      const verified = await verifyHandshakeFrame(pendingPairing, 'mobile', hsInput);
      const pairing = pendingPairing;
      state = 'confirmed';
      wipeSecrets();
      return { pairing, handshake: verified };
    },
    expire() {
      if (state !== 'confirmed') {
        state = 'expired';
        wipeSecrets();
      }
    },
  };
}

export async function scanDesktopInvite(qrInput, { now = Date.now } = {}) {
  const qr = typeof qrInput === 'string' ? JSON.parse(qrInput) : qrInput;
  if (!qr || typeof qr !== 'object' || qr.v !== VERSION) throw new Error('INVALID_QR');
  assertRelayUrl(qr.relay);
  const pairBytes = decodeCanonical32(qr.pair);
  const mobileTokenBytes = decodeCanonical32(qr.mobileToken);
  const desktopHashBytes = decodeCanonical32(qr.desktopHash);
  let secretBytes = decodeCanonical32(qr.secret);
  const desktopPubBytes = base64UrlToBytes(qr.desktopKey);
  if (!pairBytes || !mobileTokenBytes || !desktopHashBytes || !secretBytes || !desktopPubBytes ||
      desktopPubBytes.byteLength !== 65 || desktopPubBytes[0] !== 0x04) {
    throw new Error('INVALID_QR');
  }
  if (typeof qr.expiresAt === 'number' && now() > qr.expiresAt) {
    throw new Error('INVITE_EXPIRED');
  }

  const keys = await subtle().generateKey(ECDH, false, ['deriveBits']);
  const mobilePubBytes = new Uint8Array(await subtle().exportKey('raw', keys.publicKey));
  const iv = randomBytes(12);
  const sealed = new Uint8Array(
    await subtle().encrypt(
      { name: 'AES-GCM', iv, additionalData: helloAAD(qr.pair) },
      await importAesKey(secretBytes),
      mobilePubBytes,
    ),
  );
  let hello = concatBytes(new Uint8Array([FRAME_HELLO]), iv, sealed);
  wipeBytes(secretBytes);
  secretBytes = null;

  const desktopPub = await subtle().importKey('raw', desktopPubBytes, ECDH, false, []);
  const ecdhBits = new Uint8Array(await subtle().deriveBits({ name: 'ECDH', public: desktopPub }, keys.privateKey, 256));
  const pairKeys = await deriveDataKeys(ecdhBits, pairBytes, 'mobile');
  const pairingKeyBytes = await derivePairingKeyBytes(ecdhBits, pairBytes);
  wipeBytes(ecdhBits);

  let pairCipher = createDataCipher({ pairBytes, ...pairKeys });
  const pairing = {
    pair: qr.pair,
    side: 'mobile',
    ownToken: qr.mobileToken,
    peerHash: qr.desktopHash,
    pairingKey: bytesToBase64Url(pairingKeyBytes),
  };
  wipeBytes(pairingKeyBytes);

  function wipeTemp() {
    if (hello) wipeBytes(hello);
    hello = null;
    pairCipher = null;
  }

  return {
    relay: qr.relay,
    pair: qr.pair,
    expiresAt: qr.expiresAt,
    auth: buildConnectAuth({
      pair: qr.pair,
      side: 'mobile',
      token: qr.mobileToken,
      peerHash: qr.desktopHash,
    }),
    getHello() {
      if (!hello) throw new Error('HELLO_CLEARED');
      return hello.slice();
    },
    async openPaired(frame) {
      if (!pairCipher) throw new Error('PAIRING_ALREADY_OPENED');
      const plain = await pairCipher.open(frame);
      const message = decodeJson(plain);
      if (!message || message.op !== 'paired') throw new Error('INVALID_PAIRED_CONFIRMATION');
      wipeTemp();
      return pairing;
    },
    wipeTemp,
  };
}

export async function verifyHandshakeFrame(pairing, expectedSide, frameInput) {
  const { pairBytes, pairingKeyBytes } = validatePairingRecord(pairing);
  assertSide(expectedSide);
  const frame = toUint8Array(frameInput);
  if (frame.byteLength !== HANDSHAKE_BYTES) throw new Error('INVALID_HANDSHAKE_SIZE');
  if (frame[0] !== FRAME_HANDSHAKE || frame[1] !== HANDSHAKE_VERSION || frame[2] !== sideByteOf(expectedSide)) {
    throw new Error('INVALID_HANDSHAKE_HEADER');
  }
  const nonce = frame.subarray(3, 35);
  const pub = frame.subarray(35, 100);
  if (pub[0] !== 0x04) throw new Error('INVALID_HANDSHAKE_KEY');
  const mac = frame.subarray(100, 132);
  const macInput = concatBytes(frame.subarray(0, 100), pairBytes);
  const key = await handshakeAuthKey(pairingKeyBytes, pairBytes, expectedSide);
  const ok = await subtle().verify('HMAC', key, mac, macInput);
  if (!ok) throw new Error('INVALID_HANDSHAKE_MAC');
  return {
    side: expectedSide,
    nonce: nonce.slice(),
    nonceB64: bytesToBase64Url(nonce),
    pub: pub.slice(),
  };
}

export async function createHandshake(pairing, { maxSafeSequence = MAX_SAFE_SEQUENCE } = {}) {
  const { pairBytes, pairingKeyBytes } = validatePairingRecord(pairing);
  const side = pairing.side;
  const keys = await subtle().generateKey(ECDH, false, ['deriveBits']);
  let privateKey = keys.privateKey;
  const ownPub = new Uint8Array(await subtle().exportKey('raw', keys.publicKey));
  const ownNonce = randomBytes(32);

  const prefix = new Uint8Array(100);
  prefix[0] = FRAME_HANDSHAKE;
  prefix[1] = HANDSHAKE_VERSION;
  prefix[2] = sideByteOf(side);
  prefix.set(ownNonce, 3);
  prefix.set(ownPub, 35);

  const authKey = await handshakeAuthKey(pairingKeyBytes, pairBytes, side);
  const mac = new Uint8Array(await subtle().sign('HMAC', authKey, concatBytes(prefix, pairBytes)));
  const frame = concatBytes(prefix, mac);
  wipeBytes(pairingKeyBytes);

  let completed = false;
  return {
    side,
    nonce: ownNonce.slice(),
    nonceB64: bytesToBase64Url(ownNonce),
    pub: ownPub.slice(),
    frame,
    async complete(peerFrameOrParsed) {
      if (completed) throw new Error('HANDSHAKE_ALREADY_COMPLETED');
      completed = true;
      const peerSide = peerSideOf(side);
      const peer = peerFrameOrParsed && peerFrameOrParsed.nonce && peerFrameOrParsed.pub
        ? peerFrameOrParsed
        : await verifyHandshakeFrame(pairing, peerSide, peerFrameOrParsed);
      const peerKey = await subtle().importKey('raw', peer.pub, ECDH, false, []);
      const shared = new Uint8Array(await subtle().deriveBits({ name: 'ECDH', public: peerKey }, privateKey, 256));
      privateKey = null;

      const mobileNonce = side === 'mobile' ? ownNonce : peer.nonce;
      const mobilePub = side === 'mobile' ? ownPub : peer.pub;
      const desktopNonce = side === 'desktop' ? ownNonce : peer.nonce;
      const desktopPub = side === 'desktop' ? ownPub : peer.pub;
      const transcript = await sha256(
        concatBytes(HS_TRANSCRIPT_PREFIX, pairBytes, mobileNonce, mobilePub, desktopNonce, desktopPub),
      );
      const keysOut = await deriveDataKeys(shared, transcript, side);
      wipeBytes(shared);

      return {
        transcript,
        transcriptB64: bytesToBase64Url(transcript),
        peerNonceB64: peer.nonceB64,
        cipher: createDataCipher({ pairBytes, ...keysOut, maxSafeSequence }),
      };
    },
  };
}

export function pairingAuth(pairing) {
  validatePairingRecord(pairing);
  return buildConnectAuth({
    pair: pairing.pair,
    side: pairing.side,
    token: pairing.ownToken,
    peerHash: pairing.peerHash,
  });
}

export async function deriveVerificationCode(pairing, transcriptInput) {
  const { pairBytes, pairingKeyBytes } = validatePairingRecord(pairing);
  const transcriptBytes = typeof transcriptInput === 'string'
    ? base64UrlToBytes(transcriptInput)
    : toUint8Array(transcriptInput);
  if (!transcriptBytes || transcriptBytes.byteLength !== 32) {
    throw new Error('INVALID_TRANSCRIPT');
  }
  try {
    const material = await importHkdfMaterial(pairingKeyBytes);
    const bits = new Uint8Array(
      await subtle().deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt: concatBytes(pairBytes, transcriptBytes), info: SAS_INFO },
        material,
        32,
      ),
    );
    const value = readUint32BE(bits, 0) % 1_000_000;
    return String(value).padStart(6, '0');
  } finally {
    wipeBytes(pairingKeyBytes);
  }
}

export function encodeEnvelope({ kind, flags = 0, streamId = 0, msgSeq = 0, partIndex = 0, payload = new Uint8Array(0) }) {
  const body = toUint8Array(payload);
  if (body.byteLength > MAX_PAYLOAD_BYTES) throw new Error('PAYLOAD_TOO_LARGE');
  const frame = new Uint8Array(ENVELOPE_HEADER_BYTES + body.byteLength);
  frame[0] = HANDSHAKE_VERSION;
  frame[1] = kind;
  frame[2] = flags;
  frame[3] = 0;
  writeUint32BE(frame, 4, streamId);
  writeUint32BE(frame, 8, msgSeq);
  writeUint32BE(frame, 12, partIndex);
  writeUint32BE(frame, 16, body.byteLength);
  frame.set(body, ENVELOPE_HEADER_BYTES);
  return frame;
}

export function decodeEnvelope(bytes) {
  const view = toUint8Array(bytes);
  if (view.byteLength < ENVELOPE_HEADER_BYTES || view[0] !== HANDSHAKE_VERSION || view[3] !== 0) {
    throw new Error('INVALID_ENVELOPE');
  }
  const payloadLen = readUint32BE(view, 16);
  if (ENVELOPE_HEADER_BYTES + payloadLen !== view.byteLength || payloadLen > MAX_PAYLOAD_BYTES) {
    throw new Error('INVALID_ENVELOPE_LENGTH');
  }
  return {
    kind: view[1],
    flags: view[2],
    streamId: readUint32BE(view, 4),
    msgSeq: readUint32BE(view, 8),
    partIndex: readUint32BE(view, 12),
    payload: view.subarray(ENVELOPE_HEADER_BYTES),
  };
}

export function shouldStopReconnect(code) {
  return code === 'AUTH' || code === 'VERSION' || code === 'REPLACED';
}

function defaultRandom() {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return buf[0] / 0x1_0000_0000;
}

export function reconnectDelayMs(attempt, random = defaultRandom) {
  const capped = Math.min(30_000, 250 * (2 ** Math.min(Math.max(0, attempt), 20)));
  return Math.floor(random() * capped);
}
