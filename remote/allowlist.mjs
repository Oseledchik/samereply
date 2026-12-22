const DEFAULT_JSON_LIMIT = 96 * 1024;
const DEFAULT_BINARY_LIMIT = 10 * 1024 * 1024;
// Matches server.mjs draft limit: Math.ceil(30 MiB / 3) * 4 + 32 KiB (~40.03 MiB) with margin.
const DRAFT_JSON_LIMIT = 42 * 1024 * 1024;
const MAX_PATH_LENGTH = 1024;
const MAX_STATIC_PATH_LENGTH = 256;
const MAX_SEGMENT_LENGTH = 256;
const MAX_HEADER_VALUE_LENGTH = 4096;

const ALLOWED_STATIC_EXTENSIONS = new Set(['.html', '.js', '.css', '.svg', '.png', '.woff2', '.json', '.ico']);
const STATIC_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

const ALLOWED_REQUEST_HEADERS = new Set(['content-type', 'x-file-name', 'range', 'accept']);
const ALLOWED_RESPONSE_HEADERS = new Set([
  'content-type',
  'content-disposition',
  'content-range',
  'accept-ranges',
  'cross-origin-resource-policy',
  'cache-control',
  'x-content-type-options',
]);

const CONTROL_RE = /[\x00-\x1f\x7f]/;
const ENCODED_FORBIDDEN_RE = /%(?:2e|2f|5c|00)/i;

const route = (method, pattern, options = {}) => ({
  method,
  pattern,
  contentType: options.contentType ?? (method === 'POST' ? 'application/json' : null),
  maxBodyBytes: options.maxBodyBytes ?? (method === 'POST' ? DEFAULT_JSON_LIMIT : 0),
  query: options.query ? new Set(options.query) : new Set(),
  sse: options.sse === true,
});

// Exact approved Stage 1 allowlist (default-deny).
const ALLOWED_ROUTES = [
  // GET (11 routes)
  route('GET', /^\/api\/status$/),
  route('GET', /^\/api\/board$/, { query: ['q', 'view', 'status'] }),
  route('GET', /^\/api\/chats\/[^/]+$/, { query: ['before', 'after', 'from', 'tail', 'files'] }),
  route('GET', /^\/api\/chats\/[^/]+\/files\/[^/]+$/, { query: ['format'] }),
  route('GET', /^\/api\/events$/, { sse: true }),
  route('GET', /^\/api\/languages$/),
  route('GET', /^\/api\/interface$/),
  route('GET', /^\/api\/guide$/),
  route('GET', /^\/api\/layout$/),
  route('GET', /^\/api\/address-book$/, { query: ['q'] }),
  route('GET', /^\/api\/contacts\/[^/]+\/merge-candidates$/),

  // POST base (12 routes)
  route('POST', /^\/api\/chats\/[^/]+\/files$/, {
    contentType: 'application/octet-stream',
    maxBodyBytes: DEFAULT_BINARY_LIMIT,
  }),
  route('POST', /^\/api\/chats\/[^/]+\/dictation$/, {
    contentType: 'application/octet-stream',
    maxBodyBytes: DEFAULT_BINARY_LIMIT,
  }),
  route('POST', /^\/api\/chats\/[^/]+\/read$/),
  route('POST', /^\/api\/chats\/[^/]+\/files\/[^/]+\/remove$/),
  route('POST', /^\/api\/contacts\/[^/]+$/),
  route('POST', /^\/api\/contacts\/[^/]+\/draft$/, { maxBodyBytes: DRAFT_JSON_LIMIT }),
  route('POST', /^\/api\/drafts\/[^/]+\/edit$/),
  route('POST', /^\/api\/drafts\/[^/]+\/edit-translation$/),
  route('POST', /^\/api\/drafts\/[^/]+\/delete$/),
  route('POST', /^\/api\/drafts\/[^/]+\/translate$/),
  route('POST', /^\/api\/drafts\/[^/]+\/send$/),
  route('POST', /^\/api\/messages\/[^/]+\/retry-translation$/),
  route('POST', /^\/api\/messages\/[^/]+\/retry-voice$/),

  // POST harmless UI and voice preferences (9 routes)
  route('POST', /^\/api\/languages$/),
  route('POST', /^\/api\/interface$/),
  route('POST', /^\/api\/sound$/),
  route('POST', /^\/api\/layout$/),
  route('POST', /^\/api\/guide$/),
  route('POST', /^\/api\/guide\/progress$/),
  route('POST', /^\/api\/guide\/tour$/),
  route('POST', /^\/api\/voice\/preferences$/),
  route('POST', /^\/api\/voice\/test$/, {
    contentType: 'application/octet-stream',
    maxBodyBytes: DEFAULT_BINARY_LIMIT,
  }),
];

function mediaType(value) {
  if (typeof value !== 'string') return '';
  return value.split(';', 1)[0].trim().toLowerCase();
}

function validateHeaders(headers, allow) {
  const clean = {};
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return clean;
  for (const [rawName, rawValue] of Object.entries(headers)) {
    const name = rawName.toLowerCase();
    if (!allow.has(name)) continue;
    const value = Array.isArray(rawValue) ? rawValue[0] : rawValue;
    if (typeof value !== 'string' || value.length > MAX_HEADER_VALUE_LENGTH || CONTROL_RE.test(value)) continue;
    clean[name] = value;
  }
  return clean;
}

export function filterRequestHeaders(headers) {
  return validateHeaders(headers, ALLOWED_REQUEST_HEADERS);
}

export function filterResponseHeaders(headers) {
  return validateHeaders(headers, ALLOWED_RESPONSE_HEADERS);
}

export function parseAndValidatePath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.startsWith('/api/') || rawPath.length > MAX_PATH_LENGTH) {
    return null;
  }
  if (CONTROL_RE.test(rawPath) || rawPath.includes('\\') || rawPath.includes('#')) {
    return null;
  }
  const queryIndex = rawPath.indexOf('?');
  const pathname = queryIndex === -1 ? rawPath : rawPath.slice(0, queryIndex);
  const rawQuery = queryIndex === -1 ? '' : rawPath.slice(queryIndex + 1);
  if (ENCODED_FORBIDDEN_RE.test(pathname) || pathname.includes('//')) {
    return null;
  }
  const segments = pathname.slice(1).split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || segment.length > MAX_SEGMENT_LENGTH) {
      return null;
    }
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return null;
    }
    if (!decoded || decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\') || CONTROL_RE.test(decoded)) {
      return null;
    }
  }
  return { pathname, rawQuery };
}

export function parseAndValidateStaticPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.startsWith('/') || rawPath.length > MAX_STATIC_PATH_LENGTH) {
    return null;
  }
  if (CONTROL_RE.test(rawPath) || rawPath.includes('\\') || rawPath.includes('#') || rawPath.includes('?')) {
    return null;
  }
  if (rawPath === '/') return { pathname: '/index.html' };
  if (rawPath.startsWith('/api/') || rawPath === '/api' || rawPath.startsWith('/auth/') || rawPath === '/auth' ||
      rawPath === '/relay' || rawPath.startsWith('/relay/') || rawPath === '/app' || rawPath.startsWith('/app/')) {
    return null;
  }
  if (ENCODED_FORBIDDEN_RE.test(rawPath) || rawPath.includes('//')) {
    return null;
  }
  const segments = rawPath.slice(1).split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || !STATIC_SEGMENT_RE.test(segment)) {
      return null;
    }
  }
  const last = segments[segments.length - 1];
  const dot = last.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = last.slice(dot).toLowerCase();
  if (!ALLOWED_STATIC_EXTENSIONS.has(ext)) return null;
  return { pathname: rawPath };
}

export function matchRoute(method, rawPath, headers = {}) {
  const normalizedMethod = typeof method === 'string' ? method.toUpperCase() : '';
  if (normalizedMethod !== 'GET' && normalizedMethod !== 'POST') {
    return { ok: false, status: 403, error: 'Маршрут недоступен с телефона.' };
  }
  if (typeof rawPath === 'string' && !rawPath.startsWith('/api/')) {
    if (normalizedMethod !== 'GET') {
      return { ok: false, status: 403, error: 'Маршрут недоступен с телефона.' };
    }
    const staticParsed = parseAndValidateStaticPath(rawPath);
    if (!staticParsed) {
      return { ok: false, status: 403, error: 'Маршрут недоступен с телефона.' };
    }
    return {
      ok: true,
      route: null,
      method: 'GET',
      pathname: staticParsed.pathname,
      search: '',
      path: staticParsed.pathname,
      headers: filterRequestHeaders(headers),
      maxBodyBytes: 0,
      isSse: false,
      isStatic: true,
    };
  }
  const parsed = parseAndValidatePath(rawPath);
  if (!parsed) {
    return { ok: false, status: 403, error: 'Маршрут недоступен с телефона.' };
  }
  const { pathname, rawQuery } = parsed;
  const matched = ALLOWED_ROUTES.find(entry => entry.method === normalizedMethod && entry.pattern.test(pathname));
  if (!matched) {
    return { ok: false, status: 403, error: 'Маршрут недоступен с телефона.' };
  }
  let search = '';
  if (rawQuery) {
    const params = new URLSearchParams(rawQuery);
    for (const key of params.keys()) {
      if (!matched.query.has(key)) {
        return { ok: false, status: 403, error: 'Маршрут недоступен с телефона.' };
      }
    }
    const serialized = params.toString();
    search = serialized ? '?' + serialized : '';
  }
  const cleanHeaders = filterRequestHeaders(headers);
  if (matched.contentType && mediaType(cleanHeaders['content-type']) !== matched.contentType) {
    return { ok: false, status: 415, error: 'Неподдерживаемый тип содержимого.' };
  }
  return {
    ok: true,
    route: matched,
    method: normalizedMethod,
    pathname,
    search,
    path: pathname + search,
    headers: cleanHeaders,
    maxBodyBytes: matched.maxBodyBytes,
    isSse: matched.sse,
    isStatic: false,
  };
}
