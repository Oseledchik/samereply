const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });
const BASE64URL_RE = /^[A-Za-z0-9_-]*$/;

export function encodeUtf8(value) {
  return textEncoder.encode(value);
}

export function decodeUtf8(bytes) {
  return textDecoder.decode(bytes);
}

export function encodeJson(value) {
  return textEncoder.encode(JSON.stringify(value));
}

export function decodeJson(bytes) {
  return JSON.parse(textDecoder.decode(bytes));
}

export function toUint8Array(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new TypeError('EXPECTED_BYTES');
}

export function concatBytes(...parts) {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

export function equalBytes(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function randomBytes(length) {
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
}

export function bytesToBase64Url(bytes) {
  const view = toUint8Array(bytes);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < view.byteLength; i += step) {
    const chunk = view.subarray(i, Math.min(view.byteLength, i + step));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(value) {
  if (typeof value !== 'string' || !BASE64URL_RE.test(value) || value.length % 4 === 1) {
    return null;
  }
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  let binary;
  try {
    binary = atob(padded);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytesToBase64Url(bytes) === value ? bytes : null;
}

export function decodeCanonical32(value) {
  if (typeof value !== 'string' || value.length !== 43) return null;
  const bytes = base64UrlToBytes(value);
  return bytes && bytes.byteLength === 32 ? bytes : null;
}

export function randomId() {
  return bytesToBase64Url(randomBytes(16));
}

export function readUint32BE(bytes, offset = 0) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(offset, false);
}

export function writeUint32BE(bytes, offset, value) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint32(offset, value >>> 0, false);
}

export function readUint64BE(bytes, offset = 0) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getBigUint64(offset, false);
}

export function writeUint64BE(bytes, offset, value) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setBigUint64(offset, value, false);
}

export function wipeBytes(bytes) {
  if (bytes instanceof Uint8Array) bytes.fill(0);
}
