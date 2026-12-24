import {
  concatBytes,
  decodeJson,
  encodeJson,
  randomId,
  toUint8Array,
} from './encoding.mjs';
import {
  createHandshake,
  decodeEnvelope,
  encodeEnvelope,
  Flags,
  FRAME_DATA,
  FRAME_HANDSHAKE,
  FRAME_HELLO,
  Kind,
  MAX_PAYLOAD_BYTES,
  MAX_SAFE_SEQUENCE,
  pairingAuth,
  peekDataSequence,
  reconnectDelayMs,
  shouldStopReconnect,
  verifyHandshakeFrame,
} from './protocol.mjs';

const DEFAULT_MAX_IN_FLIGHT_BODY = 16;
const DEFAULT_MAX_JSON_MESSAGE = 1024 * 1024;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000;
const DEFAULT_RATE_BURST = 16;
const DEFAULT_RATE_PER_SEC = 17;
const ACK_BATCH = 6;
const ACK_DELAY_MS = 40;
const GAP_ACK_INTERVAL_MS = 150;
const RETRY_UNACKED_MS = 500;
const SEEN_NONCE_LIMIT = 64;
const HS_RATE_WINDOW_MS = 1_000;
const HS_RATE_MAX = 2;

export function createRemoteTransport(options) {
  const {
    relay,
    WebSocketImpl = globalThis.WebSocket,
    maxSafeSequence = MAX_SAFE_SEQUENCE,
    handshakeTimeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS,
    rateBurst = DEFAULT_RATE_BURST,
    ratePerSec = DEFAULT_RATE_PER_SEC,
    maxInFlightBody = DEFAULT_MAX_IN_FLIGHT_BODY,
    reconnect = true,
    random,
    getPass,
    onPaired,
    onReady,
    onEpochChange,
    onMessage,
    onStateChange,
    onPeerOffline,
    onActivity,
    onError,
  } = options;

  let invite = options.invite ?? null;
  let scan = options.scan ?? null;
  let pairing = options.pairing ?? null;
  const role = pairing ? pairing.side : invite ? 'desktop' : scan ? 'mobile' : null;
  if (!role || !relay || !WebSocketImpl) throw new Error('INVALID_TRANSPORT_OPTIONS');

  const epochId = randomId();
  let peerEpochId = null;

  let socket = null;
  let closed = false;
  let stoppedReason = null;
  let attempt = 0;
  let state = 'idle';
  let socketAuthorized = false;
  let helloRetryTimer = null;
  let hsRetryTimer = null;
  let hsTimer = null;
  let reconnectTimer = null;
  let ackTimer = null;
  let rateTimer = null;
  let retryTimer = null;
  let gapAckAt = 0;
  let lastGapRewindAt = 0;

  let active = null; // { cipher, transcriptB64, peerNonceB64 }
  let pending = null; // { hs, cipher, transcriptB64, peerNonceB64, waitPeerReady }
  const seenNonces = [];
  const hsTimestamps = [];

  // Token bucket (matches relay/core.mjs limit with small safety margin).
  let tokens = rateBurst;
  let tokenAt = Date.now();
  let pumping = false;
  let ratePausedUntil = 0;

  // Reliable ordered message state (in-memory per epoch).
  let nextMsgSeq = 1;
  let lastSentMsgSeq = 0;
  let peerAcked = 0;
  let rxLastMsgSeq = 0;
  let unackedRxCount = 0;
  const unacked = [];
  const reassembly = new Map();
  const windowWaiters = [];
  const readyWaiters = [];

  const stats = {
    sessions: 0,
    txFrames: 0,
    rxFrames: 0,
    reconnects: 0,
    retransmits: 0,
    stoppedReason: null,
  };

  function setState(next) {
    state = next;
    onStateChange?.(next);
  }

  function reportError(err) {
    onError?.(err instanceof Error ? err : new Error(String(err)));
  }

  function clearTimers() {
    clearTimeout(helloRetryTimer); helloRetryTimer = null;
    clearTimeout(hsRetryTimer); hsRetryTimer = null;
    clearTimeout(hsTimer); hsTimer = null;
    clearTimeout(reconnectTimer); reconnectTimer = null;
    clearTimeout(ackTimer); ackTimer = null;
    clearTimeout(rateTimer); rateTimer = null;
    clearTimeout(retryTimer); retryTimer = null;
  }

  function rememberNonce(nonceB64) {
    if (seenNonces.includes(nonceB64)) return false;
    seenNonces.push(nonceB64);
    if (seenNonces.length > SEEN_NONCE_LIMIT) seenNonces.shift();
    return true;
  }

  function allowIncomingHandshake() {
    const now = Date.now();
    while (hsTimestamps.length && now - hsTimestamps[0] >= HS_RATE_WINDOW_MS) {
      hsTimestamps.shift();
    }
    if (hsTimestamps.length >= HS_RATE_MAX) return false;
    hsTimestamps.push(now);
    return true;
  }

  function refillTokens() {
    const now = Date.now();
    if (now > tokenAt) {
      tokens = Math.min(rateBurst, tokens + ((now - tokenAt) * ratePerSec) / 1000);
      tokenAt = now;
    }
  }

  function consumeToken() {
    refillTokens();
    tokens = Math.max(-rateBurst, tokens - 1);
  }

  function waitForToken() {
    return new Promise(resolve => {
      const attemptSend = () => {
        rateTimer = null;
        if (closed || !active || !socketAuthorized) {
          resolve();
          return;
        }
        const now = Date.now();
        if (now < ratePausedUntil) {
          rateTimer = setTimeout(attemptSend, ratePausedUntil - now);
          return;
        }
        refillTokens();
        if (tokens >= 1) {
          tokens -= 1;
          resolve();
          return;
        }
        const ms = Math.max(5, Math.ceil(((1 - tokens) * 1000) / ratePerSec));
        rateTimer = setTimeout(attemptSend, ms);
      };
      attemptSend();
    });
  }

  function scheduleRetryTimer() {
    if (closed || !active || !unacked.length || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (closed || !active || !socketAuthorized || !unacked.length) return;
      if (lastSentMsgSeq > peerAcked) {
        lastSentMsgSeq = peerAcked;
      }
      void pump();
    }, RETRY_UNACKED_MS);
  }

  function rawSend(data) {
    if (!socket || socket.readyState !== 1) return false;
    try {
      socket.send(data);
      return true;
    } catch {
      return false;
    }
  }

  function sendRawWait() {
    return !closed && socket && socket.readyState === 1;
  }

  function dropAcked(ackSeq) {
    if (ackSeq <= peerAcked) return;
    peerAcked = ackSeq;
    let removeCount = 0;
    while (removeCount < unacked.length && unacked[removeCount].msgSeq <= peerAcked) {
      removeCount++;
    }
    if (removeCount > 0) unacked.splice(0, removeCount);
    if (!unacked.length) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    notifyWindowWaiters();
  }

  function inFlightBodyCount() {
    let count = 0;
    for (const item of unacked) {
      if (item.kind === Kind.BODY_CHUNK) count++;
    }
    return count;
  }

  function notifyWindowWaiters() {
    while (windowWaiters.length && (closed || inFlightBodyCount() < maxInFlightBody)) {
      const waiter = windowWaiters.shift();
      waiter();
    }
  }

  function waitForBodyWindow() {
    if (closed || inFlightBodyCount() < maxInFlightBody) return Promise.resolve();
    return new Promise(resolve => {
      windowWaiters.push(resolve);
    });
  }

  function resolveReadyWaiters(error) {
    while (readyWaiters.length) {
      const waiter = readyWaiters.shift();
      if (error) waiter.reject(error);
      else waiter.resolve();
    }
  }

  function forceReconnect(reason = 'ROTATE') {
    if (closed || stoppedReason) return;
    clearTimeout(hsTimer); hsTimer = null;
    clearTimeout(hsRetryTimer); hsRetryTimer = null;
    if (socket) {
      const old = socket;
      socket = null;
      socketAuthorized = false;
      active = null;
      pending = null;
      try { old.close(1000, reason); } catch { /* Already closing. */ }
    }
    scheduleReconnect();
  }

  function scheduleReconnect() {
    if (closed || !reconnect || stoppedReason || reconnectTimer) return;
    const delay = reconnectDelayMs(attempt++, random);
    stats.reconnects++;
    setState('reconnecting');
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!closed && !stoppedReason) openSocket();
    }, delay);
  }

  function reconnectNow() {
    if (closed || !reconnect || stoppedReason) return;
    if (socket && (socket.readyState === 0 || socket.readyState === 1)) return;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    attempt = 0;
    openSocket();
  }

  async function sendControlEnvelope(cipher, kind, payloadObj) {
    if (!cipher || !sendRawWait()) return false;
    if (!cipher.canSealMore()) {
      forceReconnect('SEQUENCE_EXHAUSTED');
      return false;
    }
    const env = encodeEnvelope({
      kind,
      flags: Flags.FIRST | Flags.LAST | Flags.JSON,
      streamId: 0,
      msgSeq: 0,
      partIndex: 0,
      payload: encodeJson(payloadObj),
    });
    const sealed = await cipher.seal(env);
    if (cipher !== active?.cipher && cipher !== pending?.cipher) return false;
    if (!rawSend(sealed)) return false;
    consumeToken();
    stats.txFrames++;
    return true;
  }

  function scheduleAck(immediate = false, gap = false) {
    if (!active) return;
    if (immediate || unackedRxCount >= ACK_BATCH) {
      clearTimeout(ackTimer); ackTimer = null;
      unackedRxCount = 0;
      const payload = gap ? { rxMsgSeq: rxLastMsgSeq, gap: true } : { rxMsgSeq: rxLastMsgSeq };
      void sendControlEnvelope(active.cipher, Kind.ACK, payload).catch(() => {});
      return;
    }
    if (!ackTimer) {
      ackTimer = setTimeout(() => {
        ackTimer = null;
        if (active && unackedRxCount > 0) {
          unackedRxCount = 0;
          void sendControlEnvelope(active.cipher, Kind.ACK, { rxMsgSeq: rxLastMsgSeq }).catch(() => {});
        }
      }, ACK_DELAY_MS);
    }
  }

  async function pump() {
    if (pumping || closed || !active || !socketAuthorized) return;
    pumping = true;
    try {
      while (!closed && active && socketAuthorized) {
        const nextItem = unacked.find(item => item.msgSeq > lastSentMsgSeq);
        if (!nextItem) break;
        if (!active.cipher.canSealMore()) {
          forceReconnect('SEQUENCE_EXHAUSTED');
          break;
        }
        await waitForToken();
        if (closed || !active || !socketAuthorized) break;
        const currentItem = unacked.find(item => item.msgSeq > lastSentMsgSeq);
        if (!currentItem) break;
        if (currentItem.msgSeq !== nextItem.msgSeq) {
          tokens = Math.min(rateBurst, tokens + 1);
          continue;
        }
        if (!active.cipher.canSealMore()) {
          forceReconnect('SEQUENCE_EXHAUSTED');
          break;
        }
        const env = encodeEnvelope(currentItem);
        const sealed = await active.cipher.seal(env);
        if (closed || !active || !socketAuthorized) break;
        if (!rawSend(sealed)) break;
        if (currentItem.msgSeq <= lastSentMsgSeq) continue;
        lastSentMsgSeq = currentItem.msgSeq;
        stats.txFrames++;
        if (currentItem.sentOnce) stats.retransmits++;
        else currentItem.sentOnce = true;
        scheduleRetryTimer();
      }
    } catch (error) {
      if (error?.message === 'SEQUENCE_EXHAUSTED') {
        forceReconnect('SEQUENCE_EXHAUSTED');
      } else {
        reportError(error);
      }
    } finally {
      pumping = false;
      if (!closed && active && socketAuthorized && unacked.some(item => item.msgSeq > lastSentMsgSeq)) {
        void pump();
      }
    }
  }

  function handleEpochCheck(remoteEpochId, remoteLastRxMsgSeq) {
    let resumed = false;
    if (peerEpochId === null) {
      peerEpochId = remoteEpochId;
      resumed = false;
      dropAcked(remoteLastRxMsgSeq);
      lastSentMsgSeq = Math.max(peerAcked, remoteLastRxMsgSeq);
    } else if (peerEpochId !== remoteEpochId) {
      peerEpochId = remoteEpochId;
      rxLastMsgSeq = 0;
      unackedRxCount = 0;
      nextMsgSeq = 1;
      peerAcked = 0;
      lastSentMsgSeq = 0;
      unacked.length = 0;
      reassembly.clear();
      notifyWindowWaiters();
      onEpochChange?.({ peerEpochId: remoteEpochId });
    } else {
      resumed = true;
      dropAcked(remoteLastRxMsgSeq);
      lastSentMsgSeq = remoteLastRxMsgSeq;
    }
    return resumed;
  }

  function deliverEnvelope(env) {
    if (env.kind === Kind.ACK) {
      const ack = decodeJson(env.payload);
      if (ack && Number.isInteger(ack.rxMsgSeq) && ack.rxMsgSeq >= 0) {
        dropAcked(ack.rxMsgSeq);
        if (ack.gap === true) {
          const now = Date.now();
          if (now - lastGapRewindAt >= GAP_ACK_INTERVAL_MS) {
            lastGapRewindAt = now;
            lastSentMsgSeq = peerAcked;
          }
        }
        void pump();
      }
      return;
    }
    if (env.msgSeq === 0) return;
    if (env.msgSeq <= rxLastMsgSeq) {
      // Duplicate after reconnect/retransmit: re-ACK so sender stops replaying it.
      scheduleAck(true, false);
      return;
    }
    if (env.msgSeq > rxLastMsgSeq + 1) {
      const now = Date.now();
      if (now - gapAckAt >= GAP_ACK_INTERVAL_MS) {
        gapAckAt = now;
        scheduleAck(true, true);
      }
      return;
    }
    rxLastMsgSeq = env.msgSeq;
    unackedRxCount++;

    const immediateAck = env.kind === Kind.STREAM_END || env.kind === Kind.STREAM_ABORT ||
      (env.kind === Kind.HTTP_REQ && !env.payload.byteLength);
    if (env.kind === Kind.BODY_CHUNK) {
      onMessage?.({
        kind: env.kind,
        flags: env.flags,
        streamId: env.streamId,
        msgSeq: env.msgSeq,
        partIndex: env.partIndex,
        payload: env.payload.slice(),
        json: null,
      });
      scheduleAck(immediateAck, false);
      return;
    }

    const isFirst = (env.flags & Flags.FIRST) !== 0;
    const isLast = (env.flags & Flags.LAST) !== 0;
    const isJson = (env.flags & Flags.JSON) !== 0;
    let completePayload;
    if (isFirst && isLast) {
      completePayload = env.payload.slice();
    } else {
      const key = `${env.streamId}:${env.kind}`;
      let entry = reassembly.get(key);
      if (isFirst || !entry) {
        entry = { parts: [], size: 0, partIndex: 0 };
        reassembly.set(key, entry);
      }
      if (env.partIndex !== entry.partIndex) {
        reassembly.delete(key);
        reportError(new Error('INVALID_FRAGMENT_INDEX'));
        scheduleAck(true, false);
        return;
      }
      entry.size += env.payload.byteLength;
      if (isJson && entry.size > DEFAULT_MAX_JSON_MESSAGE) {
        reassembly.delete(key);
        reportError(new Error('JSON_MESSAGE_TOO_LARGE'));
        scheduleAck(true, false);
        return;
      }
      entry.parts.push(env.payload.slice());
      entry.partIndex++;
      if (!isLast) {
        scheduleAck(false, false);
        return;
      }
      reassembly.delete(key);
      completePayload = concatBytes(...entry.parts);
    }

    let parsedJson = null;
    if (isJson && completePayload.byteLength > 0) {
      try {
        parsedJson = decodeJson(completePayload);
      } catch {
        reportError(new Error('INVALID_JSON_PAYLOAD'));
        scheduleAck(true, false);
        return;
      }
    }
    onMessage?.({
      kind: env.kind,
      flags: env.flags,
      streamId: env.streamId,
      msgSeq: env.msgSeq,
      partIndex: 0,
      payload: completePayload,
      json: parsedJson,
    });
    scheduleAck(immediateAck, false);
  }

  function startHandshakeTimer() {
    clearTimeout(hsTimer);
    hsTimer = setTimeout(() => {
      hsTimer = null;
      if (pending && !active) forceReconnect('HANDSHAKE_TIMEOUT');
      else pending = null;
    }, handshakeTimeoutMs);
  }

  function sendSessionReady(target) {
    return sendControlEnvelope(target.cipher, Kind.SESSION_READY, {
      transcript: target.transcriptB64,
      epochId,
      lastRxMsgSeq: rxLastMsgSeq,
    });
  }

  async function beginHandshake() {
    if (!pairing || !socketAuthorized || closed) return;
    setState(active ? 'ready' : 'handshaking');
    const hs = await createHandshake(pairing, { maxSafeSequence });
    pending = { hs, cipher: null, transcriptB64: null, peerNonceB64: null, sendReadyLater: false, peerMissedHello: false };
    if (!rawSend(hs.frame)) return;
    stats.txFrames++;
    startHandshakeTimer();
    if (role === 'mobile') {
      clearTimeout(hsRetryTimer);
      hsRetryTimer = setTimeout(() => {
        if (!closed && socketAuthorized && pending && !pending.cipher && pending.hs === hs) {
          rawSend(hs.frame);
          stats.txFrames++;
        }
      }, 1_000);
    }
  }

  async function handleHandshakeFrame(frame) {
    if (!pairing && invite && invite.state() === 'hello_accepted') {
      if (!allowIncomingHandshake()) return;
      const confirmed = await invite.confirmWithHandshake(frame);
      pairing = confirmed.pairing;
      invite = null;
      if (!rememberNonce(confirmed.handshake.nonceB64)) return;
      const hs = await createHandshake(pairing, { maxSafeSequence });
      const derived = await hs.complete(confirmed.handshake);
      pending = { hs, ...derived, sendReadyLater: false };
      if (!rawSend(hs.frame)) return;
      stats.txFrames++;
      await sendSessionReady(pending);
      startHandshakeTimer();
      onPaired?.({ ...pairing });
      return;
    }

    if (!pairing) return;
    if (!allowIncomingHandshake()) return;
    const peerSide = role === 'desktop' ? 'mobile' : 'desktop';
    let parsedPeer;
    try {
      parsedPeer = await verifyHandshakeFrame(pairing, peerSide, frame);
    } catch (error) {
      reportError(error);
      return;
    }
    if (!rememberNonce(parsedPeer.nonceB64)) return;

    if (pending && !pending.cipher) {
      clearTimeout(hsRetryTimer); hsRetryTimer = null;
      if (pending.peerMissedHello) {
        pending.peerMissedHello = false;
        if (!rawSend(pending.hs.frame)) return;
        stats.txFrames++;
      }
      const derived = await pending.hs.complete(parsedPeer);
      pending.cipher = derived.cipher;
      pending.transcriptB64 = derived.transcriptB64;
      pending.peerNonceB64 = derived.peerNonceB64;
      await sendSessionReady(pending);
      return;
    }

    // One-sided reconnect: keep active session alive until peer proves possession via SESSION_READY.
    const hs = await createHandshake(pairing, { maxSafeSequence });
    const derived = await hs.complete(parsedPeer);
    pending = { hs, ...derived, sendReadyLater: !!active };
    if (!rawSend(hs.frame)) return;
    stats.txFrames++;
    if (!active) await sendSessionReady(pending);
    startHandshakeTimer();
  }

  async function promotePending(sessionReadyMsg) {
    const target = pending;
    if (!target || sessionReadyMsg.transcript !== target.transcriptB64) {
      throw new Error('TRANSCRIPT_MISMATCH');
    }
    if (typeof sessionReadyMsg.epochId !== 'string' || !Number.isInteger(sessionReadyMsg.lastRxMsgSeq) || sessionReadyMsg.lastRxMsgSeq < 0) {
      throw new Error('INVALID_SESSION_READY');
    }
    const mustSendReady = target.sendReadyLater;
    pending = null;
    clearTimeout(hsTimer); hsTimer = null;
    clearTimeout(hsRetryTimer); hsRetryTimer = null;
    active = { cipher: target.cipher, transcriptB64: target.transcriptB64, peerNonceB64: target.peerNonceB64 };
    stats.sessions++;
    attempt = 0;
    const resumed = handleEpochCheck(sessionReadyMsg.epochId, sessionReadyMsg.lastRxMsgSeq);
    if (mustSendReady) await sendSessionReady(active);
    setState('ready');
    onReady?.({ epochId, peerEpochId, resumed, transcriptB64: active.transcriptB64 });
    resolveReadyWaiters();
    void pump();
  }

  async function handleDataFrame(frame) {
    const seq = peekDataSequence(frame);
    if (seq === null) return;

    if (scan) {
      try {
        pairing = await scan.openPaired(frame);
        clearTimeout(helloRetryTimer); helloRetryTimer = null;
        scan = null;
        onPaired?.({ ...pairing });
        await beginHandshake();
      } catch (error) {
        reportError(error);
      }
      return;
    }

    if (pending?.cipher && seq === 1n) {
      let plain;
      try {
        plain = await pending.cipher.open(frame);
      } catch {
        plain = null;
      }
      if (plain) {
        const env = decodeEnvelope(plain);
        if (env.kind !== Kind.SESSION_READY) throw new Error('EXPECTED_SESSION_READY');
        await promotePending(decodeJson(env.payload));
        return;
      }
    }

    if (!active) return;
    const plain = await active.cipher.open(frame);
    const env = decodeEnvelope(plain);
    onActivity?.();
    deliverEnvelope(env);
  }

  async function handleBinary(bytes) {
    stats.rxFrames++;
    if (!bytes.byteLength) return;
    const type = bytes[0];
    if (type === FRAME_HELLO) {
      if (!invite) return;
      try {
        const { pairedPacket } = await invite.acceptHello(bytes);
        rawSend(pairedPacket);
        stats.txFrames++;
      } catch (error) {
        reportError(error);
      }
      return;
    }
    if (type === FRAME_HANDSHAKE) {
      await handleHandshakeFrame(bytes);
      return;
    }
    if (type === FRAME_DATA) {
      await handleDataFrame(bytes);
    }
  }

  function handleControl(message) {
    if (!message || message.v !== 1) return;
    if (message.op === 'connected') {
      socketAuthorized = true;
      attempt = 0;
      if (scan) {
        setState('pairing');
        rawSend(scan.getHello());
        stats.txFrames++;
        return;
      }
      if (invite) {
        setState('pairing');
        return;
      }
      void beginHandshake().catch(reportError);
      return;
    }
    if (message.op === 'error') {
      const code = message.code;
      if (code === 'RATE_LIMIT') {
        ratePausedUntil = Date.now() + 120;
        tokens = 0;
        lastSentMsgSeq = peerAcked;
        if (scan && socketAuthorized) {
          clearTimeout(helloRetryTimer);
          helloRetryTimer = setTimeout(() => {
            if (!closed && scan && socketAuthorized) rawSend(scan.getHello());
          }, 150);
        } else if (active) {
          scheduleRetryTimer();
          void pump();
        }
        return;
      }
      if (code === 'PEER_OFFLINE') {
        if (pending && !pending.cipher) {
          pending.peerMissedHello = true;
        }
        onPeerOffline?.();
        if (scan && socketAuthorized) {
          clearTimeout(helloRetryTimer);
          helloRetryTimer = setTimeout(() => {
            if (!closed && scan && socketAuthorized) rawSend(scan.getHello());
          }, 250);
        }
        return;
      }
      if (shouldStopReconnect(code)) {
        stoppedReason = code;
        stats.stoppedReason = code;
        clearTimers();
        setState('stopped');
        resolveReadyWaiters(new Error(code));
        reportError(new Error(code));
      }
    }
  }

  let inboundTail = Promise.resolve();
  function openSocket() {
    if (closed || stoppedReason) return;
    setState(attempt > 0 ? 'reconnecting' : 'connecting');
    const ws = new WebSocketImpl(relay);
    ws.binaryType = 'arraybuffer';
    socket = ws;
    socketAuthorized = false;
    active = null;
    pending = null;

    ws.addEventListener('open', () => {
      if (ws !== socket || closed) return;
      const auth = pairing ? pairingAuth(pairing) : invite ? invite.auth : scan.auth;
      const pass = role === 'desktop' ? getPass?.() : undefined;
      ws.send(JSON.stringify(pass ? { ...auth, pass } : auth));
    });

    ws.addEventListener('message', event => {
      if (ws !== socket || closed) return;
      if (typeof event.data === 'string') {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        handleControl(message);
        return;
      }
      const bytes = toUint8Array(event.data).slice();
      inboundTail = inboundTail
        .then(() => {
          if (ws === socket && !closed) return handleBinary(bytes);
        })
        .catch(reportError);
    });

    ws.addEventListener('close', event => {
      if (ws !== socket) return;
      socket = null;
      socketAuthorized = false;
      active = null;
      pending = null;
      clearTimeout(hsTimer); hsTimer = null;
      clearTimeout(hsRetryTimer); hsRetryTimer = null;
      clearTimeout(helloRetryTimer); helloRetryTimer = null;
      if (shouldStopReconnect(event?.reason)) {
        stoppedReason = event.reason;
        stats.stoppedReason = event.reason;
        clearTimers();
        setState('stopped');
        resolveReadyWaiters(new Error(event.reason));
        return;
      }
      if (!closed && !stoppedReason) scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      // Close event handles reconnect consistently across Node and browsers.
    });
  }

  function enqueue(item) {
    unacked.push(item);
    void pump();
  }

  function sendBytes(kind, streamId, payloadBytes, { isJson = false, eof = false, partIndexBase = 0 } = {}) {
    if (closed) throw new Error('TRANSPORT_CLOSED');
    const bytes = toUint8Array(payloadBytes);
    if (!bytes.byteLength) {
      enqueue({
        msgSeq: nextMsgSeq++,
        kind,
        flags: Flags.FIRST | Flags.LAST | (isJson ? Flags.JSON : 0) | (eof ? Flags.EOF : 0),
        streamId,
        partIndex: partIndexBase,
        payload: new Uint8Array(0),
      });
      return;
    }
    let offset = 0;
    let index = 0;
    const totalParts = Math.ceil(bytes.byteLength / MAX_PAYLOAD_BYTES);
    while (offset < bytes.byteLength) {
      const end = Math.min(bytes.byteLength, offset + MAX_PAYLOAD_BYTES);
      const first = index === 0;
      const last = index === totalParts - 1;
      enqueue({
        msgSeq: nextMsgSeq++,
        kind,
        flags: (first ? Flags.FIRST : 0) | (last ? Flags.LAST : 0) | (isJson ? Flags.JSON : 0) | (last && eof ? Flags.EOF : 0),
        streamId,
        partIndex: partIndexBase + index,
        payload: bytes.slice(offset, end),
      });
      offset = end;
      index++;
    }
  }

  async function sendBodyChunk(streamId, chunkBytes, { partIndex = 0, eof = false } = {}) {
    if (closed) throw new Error('TRANSPORT_CLOSED');
    const bytes = toUint8Array(chunkBytes);
    if (!bytes.byteLength) {
      await waitForBodyWindow();
      if (closed) throw new Error('TRANSPORT_CLOSED');
      enqueue({
        msgSeq: nextMsgSeq++,
        kind: Kind.BODY_CHUNK,
        flags: Flags.FIRST | Flags.LAST | (eof ? Flags.EOF : 0),
        streamId,
        partIndex,
        payload: new Uint8Array(0),
      });
      return partIndex + 1;
    }
    let offset = 0;
    let nextIndex = partIndex;
    while (offset < bytes.byteLength) {
      await waitForBodyWindow();
      if (closed) throw new Error('TRANSPORT_CLOSED');
      const end = Math.min(bytes.byteLength, offset + MAX_PAYLOAD_BYTES);
      const last = end === bytes.byteLength;
      enqueue({
        msgSeq: nextMsgSeq++,
        kind: Kind.BODY_CHUNK,
        flags: Flags.FIRST | Flags.LAST | (last && eof ? Flags.EOF : 0),
        streamId,
        partIndex: nextIndex++,
        payload: bytes.slice(offset, end),
      });
      offset = end;
    }
    return nextIndex;
  }

  function sendJson(kind, streamId, value, options) {
    return sendBytes(kind, streamId, encodeJson(value), { ...options, isJson: true });
  }

  return {
    start() {
      if (closed || socket) return;
      openSocket();
    },
    waitForReady() {
      if (active) return Promise.resolve();
      if (stoppedReason) return Promise.reject(new Error(stoppedReason));
      if (closed) return Promise.reject(new Error('TRANSPORT_CLOSED'));
      return new Promise((resolve, reject) => {
        readyWaiters.push({ resolve, reject });
      });
    },
    sendJson,
    sendBytes,
    sendBodyChunk,
    forceReconnect,
    reconnectNow,
    epochId: () => epochId,
    peerEpochId: () => peerEpochId,
    pairing: () => (pairing ? { ...pairing } : null),
    pendingCount: () => unacked.length,
    state: () => state,
    stats: () => ({ ...stats, activeTxSeq: active?.cipher.txSeq ?? 0n, activeRxLast: active?.cipher.rxLast ?? 0n }),
    close() {
      if (closed) return;
      closed = true;
      clearTimers();
      notifyWindowWaiters();
      resolveReadyWaiters(new Error('TRANSPORT_CLOSED'));
      if (socket) {
        const ws = socket;
        socket = null;
        try { ws.close(1000, 'CLOSED'); } catch { /* Already closed. */ }
      }
      setState('closed');
    },
  };
}
