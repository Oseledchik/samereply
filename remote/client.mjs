import { concatBytes, decodeJson, decodeUtf8, encodeUtf8, randomId, toUint8Array } from './encoding.mjs';
import { Flags, Kind } from './protocol.mjs';

export function createRemoteClient(transport) {
  let nextStreamId = 1;
  const streams = new Map();

  function finishStream(streamId, error) {
    const entry = streams.get(streamId);
    if (!entry) return;
    streams.delete(streamId);
    entry.onAbort?.();
    if (error) entry.reject(error);
  }

  function handleMessage(msg) {
    const entry = streams.get(msg.streamId);
    if (!entry) return;
    if (entry.sse) {
      if (msg.kind === Kind.HTTP_RES) {
        const meta = msg.json;
        if (meta.status >= 200 && meta.status < 300) {
          entry.opened = true;
          entry.onOpen?.(meta);
        } else {
          entry.errorStatus = meta.status;
          entry.errorHeaders = meta.headers || {};
        }
        return;
      }
      if (msg.kind === Kind.BODY_CHUNK && entry.errorStatus) {
        if (msg.payload.byteLength) entry.chunks.push(msg.payload);
        return;
      }
      if (msg.kind === Kind.SSE_EVENT) {
        entry.onEvent?.(msg.json);
        return;
      }
      if (msg.kind === Kind.STREAM_END) {
        streams.delete(msg.streamId);
        if (entry.errorStatus) {
          const text = entry.chunks.length ? decodeUtf8(concatBytes(...entry.chunks)) : '';
          entry.onError?.(Object.assign(new Error(msg.json?.message || text || `HTTP_${entry.errorStatus}`), { status: entry.errorStatus }));
        } else if (msg.json?.code) {
          entry.onError?.(new Error(msg.json.message || msg.json.code));
        } else {
          entry.onClose?.();
        }
      }
      return;
    }

    if (msg.kind === Kind.HTTP_RES) {
      entry.status = msg.json.status;
      entry.headers = msg.json.headers || {};
      entry.hasBody = Boolean(msg.json.hasBody);
      return;
    }
    if (msg.kind === Kind.BODY_CHUNK) {
      if (msg.payload.byteLength) entry.chunks.push(msg.payload);
      if ((msg.flags & Flags.EOF) !== 0) {
        entry.eof = true;
      }
      return;
    }
    if (msg.kind === Kind.STREAM_END) {
      streams.delete(msg.streamId);
      entry.onAbort?.();
      if (msg.json?.code && entry.status === null) {
        entry.reject(new Error(msg.json.message || msg.json.code));
        return;
      }
      const body = entry.chunks.length ? concatBytes(...entry.chunks) : new Uint8Array(0);
      entry.resolve({
        status: entry.status ?? 502,
        headers: entry.headers ?? {},
        body,
        text() {
          return decodeUtf8(body);
        },
        json() {
          return decodeJson(body);
        },
      });
    }
  }

  function handleEpochChange() {
    for (const [streamId, entry] of [...streams.entries()]) {
      if (entry.sse) {
        entry.onError?.(new Error('EPOCH_CHANGED'));
        streams.delete(streamId);
        continue;
      }
      if (entry.method === 'GET' && entry.retriesLeft > 0) {
        entry.retriesLeft--;
        entry.status = null;
        entry.headers = null;
        entry.chunks = [];
        transport.sendJson(Kind.HTTP_REQ, streamId, {
          reqId: randomId(),
          method: entry.method,
          path: entry.path,
          headers: entry.requestHeaders,
          hasBody: false,
        });
      } else {
        finishStream(streamId, new Error('EPOCH_CHANGED'));
      }
    }
  }

  async function request(method, path, { headers = {}, body, signal } = {}) {
    await transport.waitForReady();
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    const upperMethod = method.toUpperCase();
    const bodyBytes = body == null ? null : typeof body === 'string' ? encodeUtf8(body) : toUint8Array(body);
    const hasBody = Boolean(bodyBytes && bodyBytes.byteLength > 0);
    const streamId = nextStreamId++;
    const reqId = randomId();

    const responsePromise = new Promise((resolve, reject) => {
      const onAbortSignal = () => {
        transport.sendJson(Kind.STREAM_ABORT, streamId, { reason: 'aborted' });
        finishStream(streamId, signal.reason ?? new DOMException('Aborted', 'AbortError'));
      };
      if (signal) signal.addEventListener('abort', onAbortSignal, { once: true });
      streams.set(streamId, {
        sse: false,
        method: upperMethod,
        path,
        requestHeaders: headers,
        retriesLeft: upperMethod === 'GET' ? 1 : 0,
        status: null,
        headers: null,
        chunks: [],
        resolve,
        reject,
        onAbort() {
          if (signal) signal.removeEventListener('abort', onAbortSignal);
        },
      });
    });

    transport.sendJson(Kind.HTTP_REQ, streamId, {
      reqId,
      method: upperMethod,
      path,
      headers,
      hasBody,
      bodyLength: hasBody ? bodyBytes.byteLength : 0,
    });
    if (hasBody) {
      await transport.sendBodyChunk(streamId, bodyBytes, { partIndex: 0, eof: true });
    }
    return responsePromise;
  }

  function openEvents(path = '/api/events', { onEvent, onOpen, onError, onClose, signal } = {}) {
    const streamId = nextStreamId++;
    let closed = false;
    const entry = {
      sse: true,
      chunks: [],
      onEvent,
      onOpen,
      onError,
      onClose,
    };
    streams.set(streamId, entry);

    const close = () => {
      if (closed) return;
      closed = true;
      if (signal) signal.removeEventListener('abort', close);
      if (streams.delete(streamId)) {
        try {
          transport.sendJson(Kind.STREAM_ABORT, streamId, { reason: 'closed' });
        } catch { /* Transport may already be closed. */ }
      }
    };

    if (signal) {
      if (signal.aborted) {
        close();
        return { close };
      }
      signal.addEventListener('abort', close, { once: true });
    }

    void transport.waitForReady().then(() => {
      if (closed || !streams.has(streamId)) return;
      transport.sendJson(Kind.HTTP_REQ, streamId, {
        reqId: randomId(),
        method: 'GET',
        path,
        headers: { accept: 'text/event-stream' },
        hasBody: false,
      });
    }).catch(error => {
      if (streams.delete(streamId)) onError?.(error);
    });

    return { close };
  }

  return {
    handleMessage,
    handleEpochChange,
    request,
    openEvents,
    closeAll() {
      for (const streamId of [...streams.keys()]) {
        const entry = streams.get(streamId);
        streams.delete(streamId);
        if (entry.sse) entry.onClose?.();
        else entry.reject(new Error('CLIENT_CLOSED'));
      }
    },
  };
}
