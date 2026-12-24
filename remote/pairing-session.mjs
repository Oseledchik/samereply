import { encodeJson, randomId } from './encoding.mjs';
import { deriveVerificationCode, Flags, Kind } from './protocol.mjs';
import { createRemoteTransport } from './transport.mjs';

export const MAX_PAIRED_DEVICES = 3;
export const PAIR_CONTROL_VERSION = 1;
const MAX_DEVICE_NAME_LENGTH = 60;
const CONTROL_AND_BIDI_RE = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g;
const DEFAULT_PING_INTERVAL_MS = 25_000;
const DEFAULT_STALE_AFTER_MS = 70_000;

export function normalizeDeviceType(value) {
  if (value === 'iphone' || value === 'android' || value === 'phone') return value;
  return 'phone';
}

export function defaultDeviceName(deviceType) {
  if (deviceType === 'iphone') return 'iPhone';
  if (deviceType === 'android') return 'Android';
  return 'Телефон';
}

export function sanitizeDeviceName(value, deviceType = 'phone') {
  const type = normalizeDeviceType(deviceType);
  if (typeof value !== 'string') return defaultDeviceName(type);
  const cleaned = value.replace(CONTROL_AND_BIDI_RE, '').trim().slice(0, MAX_DEVICE_NAME_LENGTH);
  return cleaned || defaultDeviceName(type);
}

export function createPairingSession({
  relay,
  invite = null,
  scan = null,
  pairing = null,
  requireApproval = false,
  deviceName,
  deviceType = 'phone',
  WebSocketImpl,
  pingIntervalMs = DEFAULT_PING_INTERVAL_MS,
  staleAfterMs = DEFAULT_STALE_AFTER_MS,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  maxSafeSequence,
  random,
  getPass,
  onCandidate,
  onVerificationCode,
  onApproved,
  onRejected,
  onRevoked,
  onOnline,
  onOffline,
  onActivity,
  onMessage,
  onEpochChange,
  onError,
} = {}) {
  const isMobileScan = Boolean(scan);
  const isDesktopInvite = Boolean(invite);
  let phase = requireApproval && isDesktopInvite ? 'waiting' : isMobileScan ? 'pairing' : 'approved';
  let online = false;
  let lastSeenAt = null;
  let lastTranscriptB64 = null;
  let savedPairing = pairing ?? null;
  let candidate = null;
  let closed = false;
  let sentHello = false;
  let closeTimer = null;
  let pingTimer = null;
  let pendingPingId = null;
  let lastPingAt = 0;

  function stopPingLoop() {
    if (pingTimer !== null) {
      clearTimer(pingTimer);
      pingTimer = null;
    }
    pendingPingId = null;
  }

  function markOnline(timestamp = now()) {
    lastSeenAt = timestamp;
    onActivity?.(timestamp);
    if (!online) {
      online = true;
      onOnline?.({ at: timestamp });
    }
  }

  function markOffline() {
    if (online) {
      online = false;
      onOffline?.();
    }
  }

  function startPingLoop() {
    stopPingLoop();
    if (closed || pingIntervalMs <= 0) return;
    const tick = () => {
      pingTimer = null;
      if (closed || transport.state() !== 'ready') return;
      const currentTime = now();
      if (pendingPingId && currentTime - lastPingAt >= staleAfterMs) {
        markOffline();
      }
      if (!pendingPingId) {
        pendingPingId = randomId();
        lastPingAt = currentTime;
        try {
          transport.sendJson(Kind.PAIR_CONTROL, 0, { op: 'ping', v: PAIR_CONTROL_VERSION, id: pendingPingId });
        } catch {
          markOffline();
          return;
        }
      }
      pingTimer = setTimer(tick, pingIntervalMs);
    };
    pingTimer = setTimer(tick, pingIntervalMs);
  }

  function sendDenyHttp(streamId, errorMessage) {
    const body = encodeJson({ error: errorMessage });
    try {
      transport.sendJson(Kind.HTTP_RES, streamId, {
        status: 403,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        hasBody: true,
        bodyLength: body.byteLength,
      });
      void transport.sendBodyChunk(streamId, body, { partIndex: 0, eof: true }).then(() => {
        if (!closed) transport.sendJson(Kind.STREAM_END, streamId, { ok: true });
      }).catch(() => {});
    } catch { /* Transport may already be closed. */ }
  }

  async function handlePairControl(msg) {
    const data = msg.json;
    if (!data || typeof data !== 'object') return;
    if (data.op === 'ping') {
      if (!closed && typeof data.id === 'string') {
        try {
          transport.sendJson(Kind.PAIR_CONTROL, 0, { op: 'pong', v: PAIR_CONTROL_VERSION, id: data.id });
        } catch { /* Closing. */ }
      }
      return;
    }
    if (data.op === 'pong') {
      if (pendingPingId && data.id === pendingPingId) pendingPingId = null;
      markOnline();
      return;
    }
    if (data.op === 'pair_hello' && isDesktopInvite && requireApproval) {
      if (phase !== 'waiting') return;
      if (data.v !== PAIR_CONTROL_VERSION) {
        phase = 'rejected';
        try {
          transport.sendJson(Kind.PAIR_CONTROL, 0, { op: 'pair_rejected', v: PAIR_CONTROL_VERSION, reason: 'VERSION_MISMATCH' });
        } catch { /* Closing. */ }
        onRejected?.({ reason: 'VERSION_MISMATCH' });
        setTimer(() => close(), 20);
        return;
      }
      if (!savedPairing || !lastTranscriptB64) return;
      const type = normalizeDeviceType(data.deviceType);
      const name = sanitizeDeviceName(data.deviceName, type);
      const code = await deriveVerificationCode(savedPairing, lastTranscriptB64);
      if (closed || phase !== 'waiting') return;
      phase = 'candidate';
      candidate = { deviceName: name, deviceType: type, code, transcriptB64: lastTranscriptB64 };
      markOnline();
      onCandidate?.({ deviceName: name, deviceType: type, code, transcriptB64: lastTranscriptB64 });
      return;
    }
    if (data.op === 'pair_approved' && isMobileScan) {
      if (data.v !== PAIR_CONTROL_VERSION) return;
      phase = 'approved';
      markOnline();
      onApproved?.({
        pairing: savedPairing,
        deviceId: typeof data.deviceId === 'string' ? data.deviceId : null,
        deviceName: sanitizeDeviceName(data.deviceName, deviceType),
      });
      return;
    }
    if (data.op === 'pair_rejected' && isMobileScan) {
      phase = 'rejected';
      onRejected?.({ reason: typeof data.reason === 'string' ? data.reason : 'DECLINED' });
      close();
      return;
    }
    if (data.op === 'pair_revoked') {
      phase = 'revoked';
      onRevoked?.();
      close();
    }
  }

  const transport = createRemoteTransport({
    relay,
    ...(invite ? { invite } : scan ? { scan } : { pairing }),
    WebSocketImpl,
    ...(maxSafeSequence !== undefined ? { maxSafeSequence } : {}),
    ...(random ? { random } : {}),
    getPass,
    onPaired(newPairing) {
      savedPairing = newPairing;
    },
    onReady(info) {
      lastTranscriptB64 = info.transcriptB64 ?? null;
      if (closed) return;
      if (isMobileScan && requireApproval && phase === 'pairing') {
        const type = normalizeDeviceType(deviceType);
        const name = sanitizeDeviceName(deviceName, type);
        if (savedPairing && lastTranscriptB64) {
          void deriveVerificationCode(savedPairing, lastTranscriptB64)
            .then(code => {
              if (!closed) onVerificationCode?.({ code, transcriptB64: lastTranscriptB64 });
            })
            .catch(onError);
        }
        if (!sentHello) {
          sentHello = true;
          try {
            transport.sendJson(Kind.PAIR_CONTROL, 0, {
              op: 'pair_hello',
              v: PAIR_CONTROL_VERSION,
              deviceName: name,
              deviceType: type,
            });
          } catch (error) {
            onError?.(error);
          }
        }
        startPingLoop();
        return;
      }
      if (phase === 'approved') {
        // Confirm peer responsiveness with a ping before reporting "online".
        pendingPingId = randomId();
        lastPingAt = now();
        try {
          transport.sendJson(Kind.PAIR_CONTROL, 0, { op: 'ping', v: PAIR_CONTROL_VERSION, id: pendingPingId });
        } catch { /* Closing. */ }
        startPingLoop();
      }
    },
    onActivity() {
      if (phase === 'approved') markOnline();
      else lastSeenAt = now();
    },
    onStateChange(state) {
      if (state === 'reconnecting' || state === 'stopped' || state === 'closed') {
        stopPingLoop();
        markOffline();
      }
    },
    onPeerOffline() {
      stopPingLoop();
      markOffline();
    },
    onMessage(msg) {
      if (closed) return;
      if (msg.kind === Kind.PAIR_CONTROL) {
        void handlePairControl(msg).catch(onError);
        return;
      }
      if (phase !== 'approved') {
        if (isDesktopInvite && msg.kind === Kind.HTTP_REQ) {
          sendDenyHttp(msg.streamId, 'Ожидается подтверждение на ПК.');
        } else if (isMobileScan && (msg.kind === Kind.HTTP_RES || msg.kind === Kind.BODY_CHUNK || msg.kind === Kind.STREAM_END)) {
          onMessage?.(msg);
        }
        return;
      }
      onMessage?.(msg);
    },
    onEpochChange(info) {
      if (phase === 'approved') onEpochChange?.(info);
    },
    onError(error) {
      onError?.(error);
    },
  });

  function close() {
    if (closed) return;
    closed = true;
    if (closeTimer !== null) {
      clearTimer(closeTimer);
      closeTimer = null;
    }
    stopPingLoop();
    markOffline();
    transport.close();
  }

  function closeAfterControlFlush() {
    stopPingLoop();
    markOffline();
    if (transport.state() !== 'ready') {
      close();
      return;
    }
    if (closeTimer !== null) clearTimer(closeTimer);
    const deadline = now() + 1_500;
    const checkFlush = () => {
      closeTimer = null;
      if (closed) return;
      const pending = transport.pendingCount?.() ?? 0;
      if (pending === 0 || now() >= deadline || transport.state() !== 'ready') {
        closeTimer = setTimer(() => {
          closeTimer = null;
          close();
        }, 50);
        closeTimer?.unref?.();
        return;
      }
      closeTimer = setTimer(checkFlush, 30);
      closeTimer?.unref?.();
    };
    closeTimer = setTimer(checkFlush, 30);
    closeTimer?.unref?.();
  }

  return {
    transport,
    start: () => transport.start(),
    waitForReady: () => transport.waitForReady(),
    sendJson: (...args) => transport.sendJson(...args),
    sendBytes: (...args) => transport.sendBytes(...args),
    sendBodyChunk: (...args) => transport.sendBodyChunk(...args),
    phase: () => phase,
    isOnline: () => online,
    lastSeenAt: () => lastSeenAt,
    candidate: () => (candidate ? { ...candidate } : null),
    pairing: () => (savedPairing ? { ...savedPairing } : null),
    approve({ deviceId, deviceName: finalName } = {}) {
      if (closed || phase !== 'candidate' || !savedPairing) {
        throw new Error('NO_PENDING_CANDIDATE');
      }
      const cleanName = sanitizeDeviceName(finalName ?? candidate.deviceName, candidate.deviceType);
      phase = 'approved';
      transport.sendJson(Kind.PAIR_CONTROL, 0, {
        op: 'pair_approved',
        v: PAIR_CONTROL_VERSION,
        deviceId: deviceId || null,
        deviceName: cleanName,
      });
      startPingLoop();
      return {
        pairing: { ...savedPairing },
        deviceName: cleanName,
        deviceType: candidate.deviceType,
      };
    },
    reject(reason = 'DECLINED') {
      if (closed) return;
      if (phase === 'candidate' || phase === 'waiting') {
        phase = 'rejected';
        try {
          transport.sendJson(Kind.PAIR_CONTROL, 0, {
            op: 'pair_rejected',
            v: PAIR_CONTROL_VERSION,
            reason,
          });
        } catch { /* Closing. */ }
        closeAfterControlFlush();
        return;
      }
      close();
    },
    cancel() {
      if (closed) return;
      if (phase !== 'approved') {
        phase = 'cancelled';
        invite?.expire();
        try {
          transport.sendJson(Kind.PAIR_CONTROL, 0, {
            op: 'pair_rejected',
            v: PAIR_CONTROL_VERSION,
            reason: 'EXPIRED',
          });
        } catch { /* Closing. */ }
        closeAfterControlFlush();
        return;
      }
      close();
    },
    revoke() {
      if (closed) return;
      phase = 'revoked';
      try {
        transport.sendJson(Kind.PAIR_CONTROL, 0, {
          op: 'pair_revoked',
          v: PAIR_CONTROL_VERSION,
        });
      } catch { /* Best-effort notice while peer is online. */ }
      closeAfterControlFlush();
    },
    reconnectNow: () => transport.reconnectNow?.(),
    close,
  };
}
