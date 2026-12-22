import {
  base64UrlToBytes,
  bytesToBase64Url,
  concatBytes,
  decodeCanonical32,
  decodeUtf8,
  encodeUtf8,
  readUint64BE,
  writeUint64BE,
} from './encoding.mjs';

export const COMPACT_INVITE_VERSION = 0x02;
export const DEFAULT_RELAY_URL = 'wss://samereply-relay.impria.app/relay';
const RELAY_ID_CUSTOM = 0x00;
const RELAY_ID_DEFAULT = 0x01;
const ROUTE_PREFIX = encodeUtf8('SameReply relay route v1\0');
const FIXED_PART_BYTES = 32 + 32 + 64 + 32 + 8; // mobileToken + desktopHash + desktopKey(X,Y) + secret + expiresAt
const BASE64_CLEAN_RE = /^[A-Za-z0-9_-]+$/;
const STRIP_WS_RE = /[\s\u00a0\u200b-\u200d\ufeff]+/g;
const TRAILING_PUNCT_RE = /[.,;)>\]'"]+$/;

export class InviteParseError extends Error {
  constructor({ step, reason, length = 0, head = '', source = '' }) {
    const safeHead = String(head).replace(/[^\x21-\x7e]/g, '?').slice(0, 6);
    const mod4 = length % 4;
    const prefix = source ? `src=${source}, ` : '';
    const detail = `${prefix}step=${step}, len=${length}, mod4=${mod4}, head="${safeHead}"` +
      (reason ? `, reason=${reason}` : '');
    super(detail);
    this.name = 'InviteParseError';
    this.step = step;
    this.length = length;
    this.mod4 = mod4;
    this.head = safeHead;
    this.reason = reason;
    this.source = source;
  }
}

async function sha256(bytes) {
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
}

function readUint16BE(bytes, offset) {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function writeUint16BE(bytes, offset, value) {
  bytes[offset] = (value >>> 8) & 0xff;
  bytes[offset + 1] = value & 0xff;
}

export function encodeCompactInvite(qrInput) {
  const qr = typeof qrInput === 'string' ? JSON.parse(qrInput) : qrInput;
  if (!qr || typeof qr !== 'object' || qr.v !== 1) throw new Error('INVALID_QR');
  const mobileToken = decodeCanonical32(qr.mobileToken);
  const desktopHash = decodeCanonical32(qr.desktopHash);
  const desktopKey = base64UrlToBytes(qr.desktopKey);
  const secret = decodeCanonical32(qr.secret);
  if (!mobileToken || !desktopHash || !secret || !desktopKey || desktopKey.byteLength !== 65 || desktopKey[0] !== 0x04) {
    throw new Error('INVALID_QR');
  }
  const relayBytes = qr.relay === DEFAULT_RELAY_URL
    ? new Uint8Array([RELAY_ID_DEFAULT])
    : (() => {
      const encoded = encodeUtf8(qr.relay);
      if (!encoded.byteLength || encoded.byteLength > 1024) throw new Error('INVALID_RELAY_URL');
      const out = new Uint8Array(1 + 2 + encoded.byteLength);
      out[0] = RELAY_ID_CUSTOM;
      writeUint16BE(out, 1, encoded.byteLength);
      out.set(encoded, 3);
      return out;
    })();
  const expiresMs = typeof qr.expiresAt === 'number' && Number.isSafeInteger(qr.expiresAt) && qr.expiresAt >= 0
    ? BigInt(qr.expiresAt)
    : 0n;
  const fixed = new Uint8Array(FIXED_PART_BYTES);
  let offset = 0;
  fixed.set(mobileToken, offset); offset += 32;
  fixed.set(desktopHash, offset); offset += 32;
  fixed.set(desktopKey.subarray(1, 65), offset); offset += 64;
  fixed.set(secret, offset); offset += 32;
  writeUint64BE(fixed, offset, expiresMs);
  return bytesToBase64Url(concatBytes(new Uint8Array([COMPACT_INVITE_VERSION]), relayBytes, fixed));
}

export async function decodeCompactInvite(bytes, meta = {}) {
  const fail = reason => {
    throw new InviteParseError({ step: 'binary_unpack', reason, ...meta });
  };
  if (bytes.byteLength < 2 + FIXED_PART_BYTES || bytes[0] !== COMPACT_INVITE_VERSION) {
    fail('truncated');
  }
  let offset = 1;
  const relayId = bytes[offset++];
  let relay;
  if (relayId === RELAY_ID_DEFAULT) {
    relay = DEFAULT_RELAY_URL;
  } else if (relayId === RELAY_ID_CUSTOM) {
    if (offset + 2 > bytes.byteLength) fail('relay_length_missing');
    const relayLen = readUint16BE(bytes, offset);
    offset += 2;
    if (!relayLen || offset + relayLen + FIXED_PART_BYTES !== bytes.byteLength) fail('length_mismatch');
    try {
      relay = decodeUtf8(bytes.subarray(offset, offset + relayLen));
    } catch {
      fail('relay_utf8_invalid');
    }
    offset += relayLen;
  } else {
    fail('unknown_relay_id');
  }
  if (offset + FIXED_PART_BYTES !== bytes.byteLength) fail('length_mismatch');

  const mobileToken = bytes.subarray(offset, offset + 32); offset += 32;
  const desktopHash = bytes.subarray(offset, offset + 32); offset += 32;
  const desktopKeyXY = bytes.subarray(offset, offset + 64); offset += 64;
  const secret = bytes.subarray(offset, offset + 32); offset += 32;
  const expiresBig = readUint64BE(bytes, offset);

  const mobileHash = await sha256(mobileToken);
  const pair = await sha256(concatBytes(ROUTE_PREFIX, desktopHash, mobileHash));
  const desktopKey = concatBytes(new Uint8Array([0x04]), desktopKeyXY);
  const qr = {
    v: 1,
    relay,
    pair: bytesToBase64Url(pair),
    mobileToken: bytesToBase64Url(mobileToken),
    desktopHash: bytesToBase64Url(desktopHash),
    desktopKey: bytesToBase64Url(desktopKey),
    secret: bytesToBase64Url(secret),
    ...(expiresBig > 0n ? { expiresAt: Number(expiresBig) } : {}),
  };
  return JSON.stringify(qr);
}

export function buildInviteUrl(appUrl, qrJson, { format = 'compact' } = {}) {
  const base = appUrl.endsWith('/') ? appUrl : `${appUrl}/`;
  const payload = format === 'json'
    ? bytesToBase64Url(encodeUtf8(qrJson))
    : encodeCompactInvite(qrJson);
  return `${base}#${payload}`;
}

function normalizeCandidate(raw, source) {
  let text = String(raw ?? '').trim();
  if (!text) {
    throw new InviteParseError({ step: 'empty', reason: 'empty_input', length: 0, head: '', source });
  }
  // Preserve spaces only for raw JSON input; URLs and base64 payloads never need whitespace.
  if (!text.startsWith('{')) {
    text = text.replace(STRIP_WS_RE, '');
  }
  if (/^https?:\/\//i.test(text)) {
    const hashIndex = text.indexOf('#');
    if (hashIndex === -1) {
      throw new InviteParseError({
        step: 'extract_hash',
        reason: 'missing_hash',
        length: text.length,
        head: text,
        source,
      });
    }
    text = text.slice(hashIndex + 1);
  } else if (text.startsWith('#')) {
    text = text.slice(1);
  }
  if (!text) {
    throw new InviteParseError({ step: 'extract_hash', reason: 'empty_hash', length: 0, head: '', source });
  }
  if (!text.startsWith('{')) {
    text = text.replace(TRAILING_PUNCT_RE, '');
  }
  if (text.includes('%')) {
    try {
      text = decodeURIComponent(text);
    } catch {
      throw new InviteParseError({
        step: 'percent_decode',
        reason: 'invalid_percent',
        length: text.length,
        head: text,
        source,
      });
    }
    if (!text.startsWith('{')) {
      text = text.replace(STRIP_WS_RE, '').replace(TRAILING_PUNCT_RE, '');
    }
  }
  return text;
}

export async function parseInviteInput(raw, { source = '' } = {}) {
  const cleaned = normalizeCandidate(raw, source);
  const meta = { length: cleaned.length, head: cleaned, source };

  if (cleaned.startsWith('{')) {
    let parsed;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      throw new InviteParseError({ step: 'json_parse', reason: 'invalid_json', ...meta });
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new InviteParseError({ step: 'json_parse', reason: 'not_object', ...meta });
    }
    return cleaned;
  }

  // Normalize standard base64 (+, /, =) into unpadded base64url.
  const normalized = cleaned.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const normMeta = { length: normalized.length, head: normalized, source };
  if (!normalized || !BASE64_CLEAN_RE.test(normalized)) {
    throw new InviteParseError({ step: 'base64_decode', reason: 'invalid_chars', ...normMeta });
  }
  if (normalized.length % 4 === 1) {
    throw new InviteParseError({ step: 'base64_decode', reason: 'bad_length_mod4', ...normMeta });
  }
  const bytes = base64UrlToBytes(normalized);
  if (!bytes) {
    throw new InviteParseError({ step: 'base64_decode', reason: 'decode_failed', ...normMeta });
  }

  if (bytes[0] === COMPACT_INVITE_VERSION) {
    return decodeCompactInvite(bytes, normMeta);
  }

  let jsonText;
  try {
    jsonText = decodeUtf8(bytes);
  } catch {
    throw new InviteParseError({ step: 'utf8_decode', reason: 'invalid_utf8', ...normMeta });
  }
  try {
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object') throw new Error('NOT_OBJECT');
  } catch {
    throw new InviteParseError({ step: 'json_parse', reason: 'invalid_json', ...normMeta });
  }
  return jsonText;
}
