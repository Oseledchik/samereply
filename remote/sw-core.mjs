const ALLOWED_REQ_HEADERS = new Set(['content-type', 'x-file-name', 'range', 'accept']);
const ALLOWED_RES_HEADERS = new Set([
  'content-type',
  'content-disposition',
  'content-range',
  'accept-ranges',
  'cross-origin-resource-policy',
  'cache-control',
  'x-content-type-options',
]);
const CONTROL_RE = /[\x00-\x1f\x7f]/;

export const HTML_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; " +
  "connect-src 'self'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'";

export function shouldBypassSw(rawUrl, origin) {
  let url;
  try {
    url = rawUrl instanceof URL ? rawUrl : new URL(rawUrl, origin);
  } catch {
    return true;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;
  if (url.origin !== origin) return true;
  const p = url.pathname;
  return p === '/relay' || p.startsWith('/relay/') || p === '/app' || p.startsWith('/app/');
}

export function isSseRequest(method, rawUrl, origin) {
  if (String(method || '').toUpperCase() !== 'GET') return false;
  let url;
  try {
    url = rawUrl instanceof URL ? rawUrl : new URL(rawUrl, origin);
  } catch {
    return false;
  }
  return url.origin === origin && url.pathname === '/api/events';
}

export function filterHeadersMap(headers, allow) {
  const clean = {};
  if (!headers) return clean;
  const entries = typeof headers.entries === 'function' ? headers.entries() : Object.entries(headers);
  for (const [rawName, rawValue] of entries) {
    const name = String(rawName).toLowerCase();
    if (!allow.has(name)) continue;
    const value = Array.isArray(rawValue) ? rawValue[0] : rawValue;
    if (typeof value !== 'string' || CONTROL_RE.test(value)) continue;
    clean[name] = value;
  }
  return clean;
}

export const serializeRequestHeaders = headers => filterHeadersMap(headers, ALLOWED_REQ_HEADERS);

export function buildResponseHeaders(rawHeaders, { status = 200 } = {}) {
  const headers = filterHeadersMap(rawHeaders, ALLOWED_RES_HEADERS);
  headers['x-content-type-options'] = 'nosniff';
  const contentType = (headers['content-type'] || '').toLowerCase();
  if (contentType.includes('text/html') || contentType.includes('javascript') || contentType.includes('text/css')) {
    headers['cache-control'] = 'no-store';
  }
  const isHtml = contentType.includes('text/html');
  if (isHtml && status !== 204 && status !== 205 && status !== 304) {
    headers['content-security-policy'] = HTML_CSP;
  }
  return headers;
}

export function buildResponseBody(body, status) {
  if (status === 204 || status === 205 || status === 304) return null;
  if (!body) return null;
  const bytes = body instanceof Uint8Array ? body : body instanceof ArrayBuffer ? new Uint8Array(body) : null;
  if (!bytes || bytes.byteLength === 0) return null;
  return bytes;
}

export function injectRemoteMobileFlag(body, contentType, path) {
  if (!body || !body.byteLength) return body;
  const isEntry = path === '/' || path === '/index.html';
  if (!isEntry || !String(contentType || '').toLowerCase().includes('text/html')) return body;
  const html = new TextDecoder('utf-8').decode(body);
  if (/data-remote-mobile\b/i.test(html)) return body;
  const patched = html.replace(/<html\b/i, '<html data-remote-mobile="1"');
  if (patched === html) return body;
  return new TextEncoder().encode(patched);
}

export function formatSseEvent(event) {
  if (!event || typeof event !== 'object') return '';
  if (event.keepalive === true) return ': keepalive\n\n';
  let out = '';
  if (typeof event.event === 'string' && event.event) {
    const name = event.event.replace(/[\r\n]+/g, '');
    if (name) out += `event: ${name}\n`;
  }
  const lines = String(event.data ?? '').split(/\r?\n/);
  for (const line of lines) {
    out += `data: ${line}\n`;
  }
  return out + '\n';
}

export function findOwnerClient(clients, origin) {
  if (!Array.isArray(clients) || !clients.length) return null;
  const matches = [];
  for (const client of clients) {
    if (!client || typeof client.url !== 'string') continue;
    let url;
    try {
      url = new URL(client.url);
    } catch {
      continue;
    }
    if (url.origin !== origin) continue;
    if (url.pathname === '/app/' || url.pathname === '/app' || url.pathname === '/app/index.html') {
      matches.push(client);
    }
  }
  if (!matches.length) return null;
  return matches.find(c => c.focused) || matches.find(c => c.visibilityState === 'visible') || matches[0];
}

export function detectDeviceInfo(userAgent = '') {
  const ua = String(userAgent || '');
  if (/iPhone/i.test(ua)) return { deviceType: 'iphone', deviceName: 'iPhone' };
  if (/iPad/i.test(ua)) return { deviceType: 'phone', deviceName: 'iPad' };
  if (/Android/i.test(ua)) return { deviceType: 'android', deviceName: 'Android' };
  return { deviceType: 'phone', deviceName: 'Телефон' };
}

export function formatVerificationCode(code) {
  return String(code || '').replace(/^(\d{3})(\d{3})$/, '$1 $2');
}
