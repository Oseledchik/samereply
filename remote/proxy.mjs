import { realpathSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { filterResponseHeaders, matchRoute } from './allowlist.mjs';
import { concatBytes, encodeUtf8 } from './encoding.mjs';
import { Flags, Kind } from './protocol.mjs';

const DEFAULT_PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

const DEFAULT_DEDUPE_MAX = 256;
const DEFAULT_DEDUPE_TTL_MS = 5 * 60_000;
const DEFAULT_DEDUPE_BODY_MAX = 256 * 1024;
const MAX_SSE_EVENT_BYTES = 256 * 1024;

function parseTarget(targetOrigin) {
  const url = new URL(targetOrigin);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') {
    throw new Error('INVALID_TARGET_ORIGIN');
  }
  return {
    hostname: url.hostname,
    port: Number(url.port || 80),
    hostHeader: url.host,
    originHeader: url.origin,
  };
}

function sessionHeaderValue(sessionToken) {
  if (!sessionToken) return null;
  if (typeof sessionToken === 'string') return sessionToken;
  if (sessionToken instanceof Uint8Array) return Buffer.from(sessionToken).toString('utf8');
  throw new TypeError('INVALID_SESSION_TOKEN');
}

function parseSseBlock(block) {
  const lines = block.split(/\r?\n/);
  let eventName = null;
  const dataLines = [];
  let hasComment = false;
  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith(':')) {
      hasComment = true;
      continue;
    }
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') eventName = value;
    else if (field === 'data') dataLines.push(value);
  }
  if (dataLines.length) {
    return eventName
      ? { event: eventName, data: dataLines.join('\n') }
      : { data: dataLines.join('\n') };
  }
  if (hasComment) return { keepalive: true };
  return null;
}

export function createRemoteProxy({
  transport,
  targetOrigin,
  sessionToken,
  publicDir = DEFAULT_PUBLIC_DIR,
  maxDedupe = DEFAULT_DEDUPE_MAX,
  dedupeTtlMs = DEFAULT_DEDUPE_TTL_MS,
  maxDedupeBodyBytes = DEFAULT_DEDUPE_BODY_MAX,
  now = Date.now,
  onDenied,
} = {}) {
  if (!transport || !targetOrigin) throw new Error('INVALID_PROXY_OPTIONS');
  const target = parseTarget(targetOrigin);
  const tokenValue = sessionHeaderValue(sessionToken);
  const resolvedPublicDir = publicDir ? realpathSync(publicDir) : null;

  // streamId -> { req, res, bodyBytes, maxBodyBytes, reqId, sse, aborted, finished, ... }
  const activeStreams = new Map();
  // reqId -> { createdAt, status, headers, body, pendingWaiters, done }
  const dedupeCache = new Map();
  let sseEventCounter = 1;
  let closed = false;

  function pruneDedupe() {
    const cutoff = now() - dedupeTtlMs;
    for (const [id, entry] of dedupeCache) {
      if (entry.done && entry.createdAt < cutoff) dedupeCache.delete(id);
    }
    while (dedupeCache.size > maxDedupe) {
      const oldestKey = dedupeCache.keys().next().value;
      const oldest = dedupeCache.get(oldestKey);
      if (!oldest.done) break;
      dedupeCache.delete(oldestKey);
    }
  }

  function sendJsonError(streamId, status, errorMessage) {
    const body = encodeUtf8(JSON.stringify({ error: errorMessage }));
    transport.sendJson(Kind.HTTP_RES, streamId, {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      hasBody: true,
      bodyLength: body.byteLength,
    });
    void transport.sendBodyChunk(streamId, body, { partIndex: 0, eof: true }).then(() => {
      if (!closed) transport.sendJson(Kind.STREAM_END, streamId, { ok: true });
    }).catch(() => {});
  }

  function replayCachedResponse(streamId, cached) {
    const hasBody = Boolean(cached.body && cached.body.byteLength > 0);
    transport.sendJson(Kind.HTTP_RES, streamId, {
      status: cached.status,
      headers: cached.headers,
      hasBody,
      bodyLength: hasBody ? cached.body.byteLength : 0,
    });
    const sendEnd = () => {
      if (!closed) transport.sendJson(Kind.STREAM_END, streamId, { ok: true });
    };
    if (hasBody) {
      void transport.sendBodyChunk(streamId, cached.body, { partIndex: 0, eof: true })
        .then(sendEnd)
        .catch(() => {});
    } else {
      sendEnd();
    }
  }

  function storeDedupeResult(entry, status, headers, bodyBytes) {
    if (!entry) return;
    entry.done = true;
    entry.createdAt = now();
    entry.status = status;
    entry.headers = headers;
    entry.hasBody = Boolean(bodyBytes && bodyBytes.byteLength > 0);
    entry.body = bodyBytes && bodyBytes.byteLength <= maxDedupeBodyBytes ? bodyBytes : null;
    for (const waiterStreamId of entry.pendingWaiters) {
      if (closed) break;
      if (entry.body !== null || !entry.hasBody) replayCachedResponse(waiterStreamId, entry);
      else {
        transport.sendJson(Kind.STREAM_END, waiterStreamId, {
          code: 'DUPLICATE_IN_FLIGHT',
          message: 'Запрос уже выполнен.',
        });
      }
    }
    entry.pendingWaiters = [];
  }

  function abortStream(streamId) {
    const entry = activeStreams.get(streamId);
    if (!entry) return;
    entry.aborted = true;
    activeStreams.delete(streamId);
    try { entry.httpReq?.destroy(); } catch { /* Already destroyed. */ }
    try { entry.httpRes?.destroy(); } catch { /* Already destroyed. */ }
  }

  function forwardToLocal(streamId, match, reqMeta, dedupeEntry) {
    const headers = {
      ...match.headers,
      host: target.hostHeader,
    };
    if (match.method === 'POST') {
      headers.origin = target.originHeader;
      if (Number.isInteger(reqMeta.bodyLength) && reqMeta.bodyLength >= 0) {
        headers['content-length'] = String(reqMeta.bodyLength);
      }
    }
    if (tokenValue) {
      headers['x-dialog-session'] = tokenValue;
    }

    const state = {
      streamId,
      httpReq: null,
      httpRes: null,
      sse: match.isSse,
      maxBodyBytes: match.maxBodyBytes,
      receivedBodyBytes: 0,
      aborted: false,
      finished: false,
      dedupeEntry,
      chain: Promise.resolve(),
      partIndex: 0,
    };
    activeStreams.set(streamId, state);

    const req = httpRequest({
      hostname: target.hostname,
      port: target.port,
      method: match.method,
      path: match.path,
      headers,
    });
    state.httpReq = req;

    req.on('error', () => {
      if (state.aborted || state.finished) return;
      state.finished = true;
      activeStreams.delete(streamId);
      if (dedupeEntry && !dedupeEntry.done) {
        dedupeCache.delete(reqMeta.reqId);
        for (const waiterStreamId of dedupeEntry.pendingWaiters) {
          transport.sendJson(Kind.STREAM_END, waiterStreamId, {
            code: 'LOCAL_SERVER_ERROR',
            message: 'Не удалось связаться с SameReply на ПК.',
          });
        }
        dedupeEntry.pendingWaiters = [];
      }
      if (!closed) {
        transport.sendJson(Kind.STREAM_END, streamId, {
          code: 'LOCAL_SERVER_ERROR',
          message: 'Не удалось связаться с SameReply на ПК.',
        });
      }
    });

    req.on('response', res => {
      state.httpRes = res;
      if (state.aborted || closed) {
        res.destroy();
        return;
      }
      const resHeaders = filterResponseHeaders(res.headers);
      const isSseResponse = match.isSse && (resHeaders['content-type'] || '').toLowerCase().startsWith('text/event-stream');

      if (isSseResponse) {
        transport.sendJson(Kind.HTTP_RES, streamId, {
          status: res.statusCode ?? 200,
          headers: resHeaders,
          hasBody: false,
          sse: true,
        });
        const sseDecoder = new TextDecoder('utf-8');
        let buffer = '';
        res.on('data', chunk => {
          if (state.aborted || closed) return;
          buffer += sseDecoder.decode(chunk, { stream: true });
          if (buffer.length > MAX_SSE_EVENT_BYTES) {
            buffer = '';
            return;
          }
          while (true) {
            const matchSep = buffer.match(/\r?\n\r?\n/);
            if (!matchSep) break;
            const block = buffer.slice(0, matchSep.index);
            buffer = buffer.slice(matchSep.index + matchSep[0].length);
            const event = parseSseBlock(block);
            if (event) {
              transport.sendJson(Kind.SSE_EVENT, streamId, {
                eventId: sseEventCounter++,
                ...event,
              });
            }
          }
        });
        res.on('end', () => {
          if (state.aborted || state.finished) return;
          state.finished = true;
          activeStreams.delete(streamId);
          if (!closed) transport.sendJson(Kind.STREAM_END, streamId, { ok: true });
        });
        res.on('error', () => {
          if (state.aborted || state.finished) return;
          state.finished = true;
          activeStreams.delete(streamId);
          if (!closed) {
            transport.sendJson(Kind.STREAM_END, streamId, {
              code: 'SSE_ERROR',
              message: 'Поток событий прерван.',
            });
          }
        });
        return;
      }

      const contentLength = res.headers['content-length'];
      const hasBodyHeader = contentLength !== undefined ? Number(contentLength) > 0 : res.statusCode !== 204 && res.statusCode !== 304;
      transport.sendJson(Kind.HTTP_RES, streamId, {
        status: res.statusCode ?? 502,
        headers: resHeaders,
        hasBody: hasBodyHeader,
        ...(contentLength !== undefined && Number.isFinite(Number(contentLength)) ? { bodyLength: Number(contentLength) } : {}),
      });

      const cacheChunks = dedupeEntry ? [] : null;
      let cacheSize = 0;
      let canCache = Boolean(dedupeEntry);

      res.on('data', chunk => {
        if (state.aborted || closed) return;
        const copy = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice();
        if (canCache) {
          cacheSize += copy.byteLength;
          if (cacheSize <= maxDedupeBodyBytes) cacheChunks.push(copy);
          else canCache = false;
        }
        res.pause();
        state.chain = state.chain.then(async () => {
          if (state.aborted || closed) return;
          state.partIndex = await transport.sendBodyChunk(streamId, copy, {
            partIndex: state.partIndex,
            eof: false,
          });
          if (!state.aborted && !closed) res.resume();
        }).catch(() => {
          abortStream(streamId);
        });
      });

      res.on('end', () => {
        if (state.aborted || closed) return;
        state.chain = state.chain.then(async () => {
          if (state.aborted || closed) return;
          state.finished = true;
          activeStreams.delete(streamId);
          await transport.sendBodyChunk(streamId, new Uint8Array(0), {
            partIndex: state.partIndex,
            eof: true,
          });
          transport.sendJson(Kind.STREAM_END, streamId, { ok: true });
          if (dedupeEntry) {
            storeDedupeResult(
              dedupeEntry,
              res.statusCode ?? 502,
              resHeaders,
              canCache ? concatBytes(...cacheChunks) : null,
            );
          }
        }).catch(() => {
          abortStream(streamId);
        });
      });

      res.on('error', () => {
        if (state.aborted || state.finished) return;
        state.finished = true;
        activeStreams.delete(streamId);
        if (dedupeEntry && !dedupeEntry.done) dedupeCache.delete(reqMeta.reqId);
        if (!closed) {
          transport.sendJson(Kind.STREAM_END, streamId, {
            code: 'RESPONSE_ERROR',
            message: 'Ошибка чтения ответа SameReply.',
          });
        }
      });
    });

    if (!reqMeta.hasBody || reqMeta.bodyLength === 0) {
      req.end();
    }
  }

  function checkStaticBounds(pathname) {
    if (!resolvedPublicDir) return false;
    const candidate = resolve(resolvedPublicDir, '.' + pathname);
    if (!candidate.startsWith(resolvedPublicDir + sep)) return false;
    try {
      const actual = realpathSync(candidate);
      return actual.startsWith(resolvedPublicDir + sep);
    } catch (error) {
      // Missing files pass through to server.mjs for a standard 404 response.
      return error.code === 'ENOENT';
    }
  }

  function handleHttpRequest(streamId, reqMeta) {
    if (!reqMeta || typeof reqMeta !== 'object') {
      sendJsonError(streamId, 400, 'Запрос не распознан.');
      return;
    }
    const match = matchRoute(reqMeta.method, reqMeta.path, reqMeta.headers);
    if (!match.ok) {
      onDenied?.({ method: reqMeta.method, path: reqMeta.path, status: match.status });
      sendJsonError(streamId, match.status, match.error);
      return;
    }
    if (match.isStatic && !checkStaticBounds(match.pathname)) {
      onDenied?.({ method: reqMeta.method, path: reqMeta.path, status: 403 });
      sendJsonError(streamId, 403, 'Маршрут недоступен с телефона.');
      return;
    }
    if (reqMeta.hasBody && match.maxBodyBytes === 0) {
      sendJsonError(streamId, 400, 'Тело запроса не поддерживается.');
      return;
    }
    if (Number.isInteger(reqMeta.bodyLength) && reqMeta.bodyLength > match.maxBodyBytes) {
      sendJsonError(streamId, 413, 'Запрос слишком большой.');
      return;
    }

    let dedupeEntry = null;
    if (typeof reqMeta.reqId === 'string' && reqMeta.reqId.length > 0 && reqMeta.reqId.length <= 128 && !match.isSse) {
      pruneDedupe();
      const existing = dedupeCache.get(reqMeta.reqId);
      if (existing && now() - existing.createdAt <= dedupeTtlMs) {
        if (!existing.done) {
          existing.pendingWaiters.push(streamId);
          return;
        }
        if (existing.body !== null || !existing.hasBody) {
          replayCachedResponse(streamId, existing);
          return;
        }
      }
      dedupeEntry = {
        createdAt: now(),
        done: false,
        status: null,
        headers: null,
        body: null,
        pendingWaiters: [],
      };
      dedupeCache.set(reqMeta.reqId, dedupeEntry);
    }

    forwardToLocal(streamId, match, reqMeta, dedupeEntry);
  }

  function handleBodyChunk(streamId, payload, flags) {
    const state = activeStreams.get(streamId);
    if (!state || state.aborted || state.finished || !state.httpReq) return;
    if (payload.byteLength > 0) {
      state.receivedBodyBytes += payload.byteLength;
      if (state.receivedBodyBytes > state.maxBodyBytes) {
        abortStream(streamId);
        if (state.dedupeEntry && !state.dedupeEntry.done) {
          state.dedupeEntry.done = true;
        }
        sendJsonError(streamId, 413, 'Запрос слишком большой.');
        return;
      }
      state.httpReq.write(payload);
    }
    if ((flags & Flags.EOF) !== 0) {
      state.httpReq.end();
    }
  }

  return {
    handleMessage(msg) {
      if (closed) return;
      if (msg.kind === Kind.HTTP_REQ) {
        handleHttpRequest(msg.streamId, msg.json);
      } else if (msg.kind === Kind.BODY_CHUNK) {
        handleBodyChunk(msg.streamId, msg.payload, msg.flags);
      } else if (msg.kind === Kind.STREAM_ABORT) {
        abortStream(msg.streamId);
      }
    },
    handleEpochChange() {
      for (const streamId of [...activeStreams.keys()]) {
        abortStream(streamId);
      }
      dedupeCache.clear();
    },
    notifySseChanged() {
      for (const [streamId, state] of activeStreams) {
        if (state.sse && !state.aborted && !state.finished) {
          transport.sendJson(Kind.SSE_EVENT, streamId, {
            eventId: sseEventCounter++,
            data: 'changed',
          });
        }
      }
    },
    activeCount: () => activeStreams.size,
    close() {
      if (closed) return;
      closed = true;
      for (const streamId of [...activeStreams.keys()]) {
        abortStream(streamId);
      }
      dedupeCache.clear();
    },
  };
}
