import { webcrypto } from 'node:crypto';

const { subtle } = webcrypto;
const random = size => Buffer.from(webcrypto.getRandomValues(new Uint8Array(size)));
const digest = async bytes => Buffer.from(await subtle.digest('SHA-256', bytes));
const b64 = bytes => Buffer.from(bytes).toString('base64url');
const decode = value => Buffer.from(value, 'base64url');
const ecdh = { name: 'ECDH', namedCurve: 'P-256' };
const aesKey = bytes => subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
const helloAAD = pair => Buffer.from(`SameReply relay hello v1\0${pair}`);

export async function routeCredentials() {
  const desktopToken = random(32);
  const mobileToken = random(32);
  const desktopHash = await digest(desktopToken);
  const mobileHash = await digest(mobileToken);
  const pair = b64(await digest(Buffer.concat([
    Buffer.from('SameReply relay route v1\0'), desktopHash, mobileHash,
  ])));
  return {
    desktop: { v: 1, op: 'connect', pair, side: 'desktop', token: b64(desktopToken), peerHash: b64(mobileHash) },
    mobile: { v: 1, op: 'connect', pair, side: 'mobile', token: b64(mobileToken), peerHash: b64(desktopHash) },
  };
}

async function session(privateKey, peerPublic, pair, side) {
  const peerKey = await subtle.importKey('raw', peerPublic, ecdh, false, []);
  const secret = await subtle.deriveBits({ name: 'ECDH', public: peerKey }, privateKey, 256);
  const material = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  const key = direction => subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: decode(pair),
    info: Buffer.from(`SameReply relay data v1\0${direction}`),
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const outbound = await key(side);
  const inbound = await key(side === 'desktop' ? 'mobile' : 'desktop');
  let counter = 0n;
  let last = 0n;
  function params(header) {
    return {
      name: 'AES-GCM',
      iv: Buffer.concat([Buffer.alloc(4), header.subarray(1)]),
      additionalData: Buffer.concat([decode(pair), header]),
    };
  }
  return {
    async seal(text) {
      const header = Buffer.alloc(9, 2);
      header.writeBigUInt64BE(++counter, 1);
      const sealed = await subtle.encrypt(params(header), outbound, Buffer.from(text));
      return Buffer.concat([header, Buffer.from(sealed)]);
    },
    async open(frame) {
      if (frame.length < 25 || frame[0] !== 2) throw new Error('Invalid data frame');
      const sequence = frame.readBigUInt64BE(1);
      if (sequence <= last) throw new Error('Repeated or out of order data frame');
      const plain = await subtle.decrypt(params(frame.subarray(0, 9)), inbound, frame.subarray(9));
      last = sequence;
      return Buffer.from(plain).toString();
    },
  };
}

export async function desktopInvite() {
  const keys = await subtle.generateKey(ecdh, false, ['deriveBits']);
  const { desktop, mobile } = await routeCredentials();
  const secret = random(32);
  let accepted;
  return {
    auth: desktop,
    qr: JSON.stringify({
      v: 1, relay: 'wss://relay.invalid/relay', pair: desktop.pair,
      mobileToken: mobile.token, desktopHash: mobile.peerHash,
      desktopKey: b64(await subtle.exportKey('raw', keys.publicKey)),
      secret: b64(secret),
    }),
    async accept(hello) {
      if (hello[0] !== 1 || hello.byteLength !== 94) throw new Error('Invalid hello frame');
      if (accepted) {
        if (!accepted.hello.equals(hello)) throw new Error('Invitation already used');
        return accepted.channel;
      }
      const phoneKey = await subtle.decrypt({
        name: 'AES-GCM', iv: hello.subarray(1, 13), additionalData: helloAAD(desktop.pair),
      }, await aesKey(secret), hello.subarray(13));
      const channel = await session(keys.privateKey, phoneKey, desktop.pair, 'desktop');
      accepted = { hello: Buffer.from(hello), channel };
      return channel;
    },
  };
}

export async function scanInvite(qrJson) {
  const qr = JSON.parse(qrJson);
  const keys = await subtle.generateKey(ecdh, false, ['deriveBits']);
  const iv = random(12);
  const sealed = await subtle.encrypt({
    name: 'AES-GCM', iv, additionalData: helloAAD(qr.pair),
  }, await aesKey(decode(qr.secret)), await subtle.exportKey('raw', keys.publicKey));
  return {
    auth: { v: 1, op: 'connect', pair: qr.pair, side: 'mobile', token: qr.mobileToken, peerHash: qr.desktopHash },
    hello: Buffer.concat([Buffer.from([1]), iv, Buffer.from(sealed)]),
    channel: await session(keys.privateKey, decode(qr.desktopKey), qr.pair, 'mobile'),
  };
}
