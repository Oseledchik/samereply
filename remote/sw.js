// Classic Service Worker (no ES module imports) for maximum iOS Safari / Android Chrome compatibility.
// Pure helper logic mirrors remote/sw-core.mjs (verified by remote/stage-c.test.mjs).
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
const HTML_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; " +
  "connect-src 'self'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'";

const HTTP_TIMEOUT_MS = 60_000;
const STATIC_TIMEOUT_MS = 20_000;
const SSE_OPEN_TIMEOUT_MS = 15_000;
const encoder = new TextEncoder();

function shouldBypassSw(rawUrl, origin) {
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

function isSseRequest(method, rawUrl, origin) {
  if (String(method || '').toUpperCase() !== 'GET') return false;
  let url;
  try {
    url = rawUrl instanceof URL ? rawUrl : new URL(rawUrl, origin);
  } catch {
    return false;
  }
  return url.origin === origin && url.pathname === '/api/events';
}

function filterHeadersMap(headers, allow) {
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

function serializeRequestHeaders(headers) {
  return filterHeadersMap(headers, ALLOWED_REQ_HEADERS);
}

function buildResponseHeaders(rawHeaders, status) {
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

function buildResponseBody(body, status) {
  if (status === 204 || status === 205 || status === 304) return null;
  if (!body) return null;
  const bytes = body instanceof Uint8Array ? body : body instanceof ArrayBuffer ? new Uint8Array(body) : null;
  if (!bytes || bytes.byteLength === 0) return null;
  return bytes;
}

function injectRemoteMobileFlag(body, contentType, path) {
  if (!body || !body.byteLength) return body;
  const isEntry = path === '/' || path === '/index.html';
  if (!isEntry || !String(contentType || '').toLowerCase().includes('text/html')) return body;
  const html = new TextDecoder('utf-8').decode(body);
  if (/data-remote-mobile\b/i.test(html)) return body;
  const patched = html.replace(/<html\b/i, '<html data-remote-mobile="1"');
  if (patched === html) return body;
  return new TextEncoder().encode(patched);
}

function formatSseEvent(event) {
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

function findOwnerClient(clients, origin) {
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

function jsonErrorResponse(status, message) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    },
  });
}

async function getOwnerClient() {
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  return findOwnerClient(list, self.location.origin);
}

async function handleSseFetch(request) {
  const owner = await getOwnerClient();
  if (!owner) return jsonErrorResponse(503, 'Откройте SameReply на телефоне заново.');

  const url = new URL(request.url);
  const path = url.pathname + url.search;
  const channel = new MessageChannel();

  return new Promise(resolve => {
    let settled = false;
    let streamController = null;
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearTimeout(openTimer);
      try { channel.port1.close(); } catch { /* Already closed. */ }
    };

    const openTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { channel.port1.postMessage({ type: 'close' }); } catch { /* Closed. */ }
      cleanup();
      resolve(jsonErrorResponse(504, 'Таймаут подключения к событиям ПК.'));
    }, SSE_OPEN_TIMEOUT_MS);

    channel.port1.onmessage = event => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'open') {
        if (settled) return;
        settled = true;
        clearTimeout(openTimer);
        const stream = new ReadableStream({
          start(controller) {
            streamController = controller;
            controller.enqueue(encoder.encode(': connected\n\n'));
          },
          cancel() {
            try { channel.port1.postMessage({ type: 'close' }); } catch { /* Closed. */ }
            cleanup();
          },
        });
        resolve(new Response(stream, {
          status: 200,
          headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache',
            'x-content-type-options': 'nosniff',
          },
        }));
        return;
      }
      if (msg.type === 'event') {
        if (!streamController || closed) return;
        const text = formatSseEvent(msg.payload);
        if (text) {
          try { streamController.enqueue(encoder.encode(text)); }
          catch { cleanup(); }
        }
        return;
      }
      if (msg.type === 'error') {
        if (!settled) {
          settled = true;
          cleanup();
          resolve(jsonErrorResponse(msg.status || 503, msg.message || 'Нет связи с ПК.'));
          return;
        }
        if (streamController && !closed) {
          try { streamController.close(); } catch { /* Already closed. */ }
        }
        cleanup();
        return;
      }
      if (msg.type === 'end') {
        if (streamController && !closed) {
          try { streamController.close(); } catch { /* Already closed. */ }
        }
        cleanup();
      }
    };

    try {
      owner.postMessage({ type: 'sr-sse-open', path }, [channel.port2]);
    } catch {
      if (!settled) {
        settled = true;
        cleanup();
        resolve(jsonErrorResponse(503, 'Нет связи с владельцем канала.'));
      }
    }
  });
}

async function handleHttpFetch(request) {
  const owner = await getOwnerClient();
  if (!owner) return jsonErrorResponse(503, 'Откройте SameReply на телефоне заново.');

  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const path = url.pathname + url.search;
  const headers = serializeRequestHeaders(request.headers);

  let body = null;
  const transferables = [];
  if (method !== 'GET' && method !== 'HEAD') {
    const buffer = await request.arrayBuffer();
    if (buffer.byteLength > 0) {
      body = new Uint8Array(buffer);
      transferables.push(body.buffer);
    }
  }

  const channel = new MessageChannel();
  transferables.push(channel.port2);
  const timeoutMs = path.startsWith('/api/') ? HTTP_TIMEOUT_MS : STATIC_TIMEOUT_MS;

  return new Promise(resolve => {
    let settled = false;

    const finish = response => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      request.signal?.removeEventListener?.('abort', onAbort);
      try { channel.port1.close(); } catch { /* Closed. */ }
      resolve(response);
    };

    const onAbort = () => {
      try { channel.port1.postMessage({ type: 'abort' }); } catch { /* Closed. */ }
      finish(jsonErrorResponse(499, 'Запрос отменён.'));
    };

    const timer = setTimeout(() => {
      try { channel.port1.postMessage({ type: 'abort' }); } catch { /* Closed. */ }
      finish(jsonErrorResponse(504, 'Нет ответа от ПК. Проверьте связь.'));
    }, timeoutMs);

    if (request.signal) {
      if (request.signal.aborted) {
        onAbort();
        return;
      }
      request.signal.addEventListener('abort', onAbort, { once: true });
    }

    channel.port1.onmessage = event => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'res') {
        const status = Number(msg.status) || 502;
        const responseHeaders = buildResponseHeaders(msg.headers, status);
        const rawBody = buildResponseBody(msg.body, status);
        const responseBody = injectRemoteMobileFlag(rawBody, responseHeaders['content-type'], path);
        try {
          finish(new Response(responseBody, { status, headers: responseHeaders }));
        } catch {
          finish(jsonErrorResponse(502, 'Не удалось обработать ответ ПК.'));
        }
        return;
      }
      if (msg.type === 'error') {
        finish(jsonErrorResponse(msg.status || 503, msg.message || 'Нет связи с ПК.'));
      }
    };

    try {
      owner.postMessage({ type: 'sr-http-req', method, path, headers, body }, transferables);
    } catch {
      finish(jsonErrorResponse(503, 'Нет связи с владельцем канала.'));
    }
  });
}

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (shouldBypassSw(request.url, self.location.origin)) return;
  if (isSseRequest(request.method, request.url, self.location.origin)) {
    event.respondWith(handleSseFetch(request));
    return;
  }
  event.respondWith(handleHttpFetch(request));
});
