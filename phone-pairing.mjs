import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { buildInviteUrl, DEFAULT_RELAY_URL } from './remote/invite.mjs';
import {
  createPairingSession,
  MAX_PAIRED_DEVICES,
  sanitizeDeviceName,
} from './remote/pairing-session.mjs';
import { createDesktopInvite, QR_TTL_MS } from './remote/protocol.mjs';
import { createRemoteProxy } from './remote/proxy.mjs';

export const DEFAULT_APP_URL = 'https://samereply-relay.impria.app/app/';
const DEFAULT_PUBLIC_DIR = fileURLToPath(new URL('./public/', import.meta.url));

function defaultRenderQrPng(url) {
  return QRCode.toDataURL(url, {
    type: 'image/png',
    errorCorrectionLevel: 'L',
    width: 400,
    margin: 4,
    color: { dark: '#000000', light: '#ffffff' },
  });
}

export function createPhonePairing({
  store,
  relayUrl = DEFAULT_RELAY_URL,
  appUrl = DEFAULT_APP_URL,
  publicDir = DEFAULT_PUBLIC_DIR,
  renderQrPng = defaultRenderQrPng,
  createSession = createPairingSession,
  createProxy = createRemoteProxy,
  powerSaveBlocker = null,
  WebSocketImpl,
  ttlMs = QR_TTL_MS,
  pingIntervalMs,
  staleAfterMs,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  onChange,
  getPass, // Set where phones need SameReply Plus.
} = {}) {
  if (!store) throw new Error('PHONE_STORE_REQUIRED');

  let state = { v: 1, pairs: [], events: [], preventSleep: false };
  let loaded = false;
  let runtime = null; // { origin, proxySessionToken }
  let paused = false;
  const locked = () => Boolean(getPass && !getPass());
  let wasLocked = locked();
  let storageError = null;
  let pendingInvite = null; // { invite, session, expiresAt, qrPng, candidate, timer }
  let blockerId = null;
  const activePairs = new Map(); // id -> { session, proxy, online, lastSeenAt }

  function syncSleepBlocker() {
    const shouldBlock = Boolean(powerSaveBlocker && runtime && !paused && !locked() && state.preventSleep && state.pairs.length > 0);
    if (shouldBlock && blockerId === null) {
      blockerId = powerSaveBlocker.start('prevent-app-suspension');
    } else if (!shouldBlock && blockerId !== null) {
      try {
        if (powerSaveBlocker.isStarted?.(blockerId) !== false) powerSaveBlocker.stop(blockerId);
      } catch { /* Already stopped. */ }
      blockerId = null;
    }
  }

  function emitChange() {
    onChange?.(status());
  }

  function status() {
    return {
      limit: MAX_PAIRED_DEVICES,
      count: state.pairs.length,
      paused,
      locked: locked(),
      preventSleep: Boolean(state.preventSleep),
      storageError,
      devices: state.pairs.map(item => {
        const active = activePairs.get(item.id);
        return {
          id: item.id,
          name: item.name,
          deviceType: item.deviceType,
          pairedAt: item.pairedAt,
          online: Boolean(active?.online),
          lastSeenAt: active?.lastSeenAt ?? null,
        };
      }),
      invite: pendingInvite ? {
        state: pendingInvite.candidate ? 'candidate' : 'waiting',
        expiresAt: pendingInvite.expiresAt,
        qrPng: pendingInvite.qrPng,
        candidate: pendingInvite.candidate ? {
          deviceName: pendingInvite.candidate.deviceName,
          deviceType: pendingInvite.candidate.deviceType,
          code: pendingInvite.candidate.code,
        } : null,
      } : null,
      events: state.events.map(entry => ({ ...entry })),
    };
  }

  function recordEvent(device, event, { persist = true } = {}) {
    state = store.appendEvent(state, { device, event });
    if (persist) {
      try {
        store.save(state);
        storageError = null;
      } catch (error) {
        storageError = error.message || 'Не удалось сохранить состояние телефона.';
      }
    }
  }

  function clearInviteTimer(entry) {
    if (entry && entry.timer !== null) {
      clearTimer(entry.timer);
      entry.timer = null;
    }
  }

  function closePendingInvite({ reason = 'cancel', logEvent = false } = {}) {
    const entry = pendingInvite;
    if (!entry) return;
    pendingInvite = null;
    clearInviteTimer(entry);
    entry.qrPng = null;
    const deviceLabel = entry.candidate?.deviceName || 'Телефон';
    if (reason === 'expire') {
      entry.invite.expire();
      entry.session.cancel();
      if (logEvent) recordEvent(deviceLabel, 'expired');
    } else if (reason === 'reject') {
      entry.session.reject('DECLINED');
      if (logEvent) recordEvent(deviceLabel, 'rejected');
    } else {
      entry.invite.expire();
      entry.session.cancel();
    }
  }

  function stopActivePairs() {
    for (const entry of activePairs.values()) {
      try { entry.proxy?.close(); } catch { /* Already closed. */ }
      try { entry.session?.close(); } catch { /* Already closed. */ }
    }
    activePairs.clear();
  }

  function attachSavedPair(pairRecord) {
    if (!runtime || paused || locked() || activePairs.has(pairRecord.id)) return;
    let proxy;
    const session = createSession({
      relay: pairRecord.relay || relayUrl,
      pairing: pairRecord.pairing,
      requireApproval: false,
      WebSocketImpl,
      getPass,
      ...(pingIntervalMs !== undefined ? { pingIntervalMs } : {}),
      ...(staleAfterMs !== undefined ? { staleAfterMs } : {}),
      now,
      setTimer,
      clearTimer,
      onOnline({ at }) {
        const current = activePairs.get(pairRecord.id);
        if (!current) return;
        const wasOnline = current.online;
        current.online = true;
        current.lastSeenAt = at;
        if (!wasOnline) {
          recordEvent(pairRecord.name, 'connected');
          emitChange();
        }
      },
      onActivity(at) {
        const current = activePairs.get(pairRecord.id);
        if (current) current.lastSeenAt = at;
      },
      onOffline() {
        const current = activePairs.get(pairRecord.id);
        if (!current || !current.online) return;
        current.online = false;
        recordEvent(pairRecord.name, 'disconnected');
        emitChange();
      },
      onMessage(msg) {
        proxy?.handleMessage(msg);
      },
      onEpochChange() {
        proxy?.handleEpochChange();
      },
      onRevoked() {
        const current = activePairs.get(pairRecord.id);
        if (current) current.online = false;
        emitChange();
      },
      onError() {
        // Never log raw secrets or payload details; status reflects online/offline.
      },
    });
    proxy = createProxy({
      transport: session,
      targetOrigin: runtime.origin,
      sessionToken: runtime.proxySessionToken,
      publicDir,
      now,
    });
    activePairs.set(pairRecord.id, { session, proxy, online: false, lastSeenAt: null });
    session.start();
  }

  function ensureLoaded() {
    if (loaded) return;
    try {
      state = store.load();
      storageError = null;
    } catch (error) {
      state = { v: 1, pairs: [], events: [] };
      storageError = error.message || 'Хранилище ключей системы недоступно.';
    }
    loaded = true;
  }

  function start(nextRuntime) {
    stopActivePairs();
    runtime = nextRuntime || null;
    wasLocked = locked();
    ensureLoaded();
    if (runtime && !paused) {
      for (const pairRecord of state.pairs) {
        attachSavedPair(pairRecord);
      }
    }
    syncSleepBlocker();
    emitChange();
    return status();
  }

  function stop() {
    closePendingInvite({ reason: 'cancel' });
    stopActivePairs();
    runtime = null;
    syncSleepBlocker();
    emitChange();
    return status();
  }

  function pause() {
    paused = true;
    closePendingInvite({ reason: 'cancel' });
    stopActivePairs();
    syncSleepBlocker();
    emitChange();
    return status();
  }

  function resume() {
    paused = false;
    if (runtime) {
      for (const pairRecord of state.pairs) {
        attachSavedPair(pairRecord);
      }
    }
    syncSleepBlocker();
    emitChange();
    return status();
  }

  // Called when the subscription starts, renews or ends. Pairs stay saved.
  function refreshAccess() {
    if (locked() === wasLocked) return;
    wasLocked = locked();
    if (wasLocked) {
      closePendingInvite({ reason: 'cancel' });
      stopActivePairs();
    } else for (const pairRecord of state.pairs) attachSavedPair(pairRecord);
    syncSleepBlocker();
    emitChange();
  }

  function setPreventSleep(enabled) {
    ensureLoaded();
    if (typeof enabled !== 'boolean') throw new Error('INVALID_PREVENT_SLEEP');
    const nextState = { ...state, preventSleep: enabled };
    state = store.save(nextState);
    storageError = null;
    syncSleepBlocker();
    emitChange();
    return status();
  }

  async function createInvite() {
    ensureLoaded();
    if (locked()) throw new Error('Телефон доступен с подпиской SameReply Plus.');
    if (!runtime) throw new Error('RUNTIME_UNAVAILABLE');
    if (paused) throw new Error('Связь с телефонами на паузе.');
    if (state.pairs.length >= MAX_PAIRED_DEVICES) {
      throw new Error('Можно подключить до 3 устройств. Сначала отсоедините одно.');
    }
    try {
      store.checkAvailable?.();
      storageError = null;
    } catch (error) {
      storageError = error.message || 'Хранилище ключей системы недоступно.';
      emitChange();
      throw error;
    }

    // Cancel any previous invitation immediately.
    closePendingInvite({ reason: 'cancel' });

    const invite = await createDesktopInvite({ relay: relayUrl, ttlMs, now });
    const inviteUrl = buildInviteUrl(appUrl, invite.qr);
    const qrPng = await renderQrPng(inviteUrl);
    const entry = {
      invite,
      session: null,
      expiresAt: invite.expiresAt,
      qrPng,
      candidate: null,
      timer: null,
      activeId: null,
    };
    const session = createSession({
      relay: relayUrl,
      invite,
      requireApproval: true,
      WebSocketImpl,
      getPass,
      ...(pingIntervalMs !== undefined ? { pingIntervalMs } : {}),
      ...(staleAfterMs !== undefined ? { staleAfterMs } : {}),
      now,
      setTimer,
      clearTimer,
      onCandidate(info) {
        if (pendingInvite !== entry) return;
        if (paused || now() > entry.expiresAt || state.pairs.length >= MAX_PAIRED_DEVICES) {
          closePendingInvite({ reason: paused || now() > entry.expiresAt ? 'expire' : 'reject', logEvent: true });
          emitChange();
          return;
        }
        // Hide QR immediately once a phone has presented itself.
        entry.qrPng = null;
        entry.candidate = info;
        emitChange();
      },
      onOnline({ at }) {
        if (!entry.activeId) return;
        const current = activePairs.get(entry.activeId);
        const rec = state.pairs.find(item => item.id === entry.activeId);
        if (!current || !rec) return;
        const wasOnline = current.online;
        current.online = true;
        current.lastSeenAt = at;
        if (!wasOnline) {
          recordEvent(rec.name, 'connected');
          emitChange();
        }
      },
      onActivity(at) {
        if (!entry.activeId) return;
        const current = activePairs.get(entry.activeId);
        if (current) current.lastSeenAt = at;
      },
      onOffline() {
        if (!entry.activeId) return;
        const current = activePairs.get(entry.activeId);
        const rec = state.pairs.find(item => item.id === entry.activeId);
        if (!current || !current.online || !rec) return;
        current.online = false;
        recordEvent(rec.name, 'disconnected');
        emitChange();
      },
      onMessage(msg) {
        if (!entry.activeId) return;
        activePairs.get(entry.activeId)?.proxy?.handleMessage(msg);
      },
      onEpochChange() {
        if (!entry.activeId) return;
        activePairs.get(entry.activeId)?.proxy?.handleEpochChange();
      },
      onRevoked() {
        if (!entry.activeId) return;
        const current = activePairs.get(entry.activeId);
        if (current) current.online = false;
        emitChange();
      },
      onError() {
        // Keep sanitized error surface.
      },
    });
    entry.session = session;
    entry.timer = setTimer(() => {
      if (pendingInvite !== entry) return;
      closePendingInvite({ reason: 'expire', logEvent: true });
      emitChange();
    }, ttlMs);
    pendingInvite = entry;
    session.start();
    emitChange();
    return status();
  }

  function cancelInvite() {
    closePendingInvite({ reason: 'cancel' });
    emitChange();
    return status();
  }

  function approveCandidate(customName) {
    const entry = pendingInvite;
    if (!entry || !entry.candidate) throw new Error('NO_PENDING_CANDIDATE');
    if (paused) {
      closePendingInvite({ reason: 'cancel' });
      emitChange();
      throw new Error('Связь с телефонами на паузе.');
    }
    if (now() > entry.expiresAt || entry.invite.state() === 'expired') {
      closePendingInvite({ reason: 'expire', logEvent: true });
      emitChange();
      throw new Error('Срок приглашения истёк.');
    }
    if (state.pairs.length >= MAX_PAIRED_DEVICES) {
      entry.session.reject('LIMIT');
      closePendingInvite({ reason: 'cancel' });
      emitChange();
      throw new Error('Можно подключить до 3 устройств. Сначала отсоедините одно.');
    }

    const pairing = entry.session.pairing();
    if (!pairing) throw new Error('PAIRING_NOT_READY');
    const id = randomUUID();
    const finalName = sanitizeDeviceName(customName ?? entry.candidate.deviceName, entry.candidate.deviceType);
    const pairRecord = {
      id,
      name: finalName,
      deviceType: entry.candidate.deviceType,
      relay: relayUrl,
      pairedAt: new Date(now()).toISOString(),
      pairing,
    };

    // Persist encrypted pair BEFORE confirming access to the phone.
    // Auto-enable preventSleep when connecting the first phone.
    let nextState = {
      ...state,
      pairs: [...state.pairs, pairRecord],
      preventSleep: state.pairs.length === 0 ? true : Boolean(state.preventSleep),
    };
    nextState = store.appendEvent(nextState, { device: finalName, event: 'paired' });
    try {
      state = store.save(nextState);
      storageError = null;
    } catch (error) {
      storageError = error.message || 'Хранилище ключей системы недоступно.';
      entry.session.reject('DECLINED');
      pendingInvite = null;
      clearInviteTimer(entry);
      entry.qrPng = null;
      emitChange();
      throw error;
    }

    clearInviteTimer(entry);
    entry.qrPng = null;
    pendingInvite = null;

    let proxy;
    const active = {
      session: entry.session,
      proxy: null,
      online: entry.session.isOnline(),
      lastSeenAt: entry.session.lastSeenAt(),
    };
    activePairs.set(id, active);

    // Wire approved session to its own dedicated proxy instance before sending approval.
    proxy = createProxy({
      transport: entry.session,
      targetOrigin: runtime.origin,
      sessionToken: runtime.proxySessionToken,
      publicDir,
      now,
    });
    active.proxy = proxy;
    entry.activeId = id;

    const approved = entry.session.approve({ deviceId: id, deviceName: finalName });
    if (approved) {
      active.online = entry.session.isOnline();
      active.lastSeenAt = entry.session.lastSeenAt();
    }
    syncSleepBlocker();
    emitChange();
    return status();
  }

  function rejectCandidate() {
    if (!pendingInvite) return status();
    closePendingInvite({ reason: 'reject', logEvent: true });
    emitChange();
    return status();
  }

  function forgetDevice(id) {
    ensureLoaded();
    const index = state.pairs.findIndex(item => item.id === id);
    if (index === -1) return status();
    const removed = state.pairs[index];
    const active = activePairs.get(id);
    if (active) {
      activePairs.delete(id);
      try { active.proxy?.close(); } catch { /* Already closed. */ }
      try { active.session?.revoke(); } catch { /* Already closed. */ }
    }
    const nextState = store.appendEvent(
      { ...state, pairs: state.pairs.filter(item => item.id !== id) },
      { device: removed.name, event: 'revoked' },
    );
    state = store.save(nextState);
    storageError = null;
    syncSleepBlocker();
    emitChange();
    return status();
  }

  return {
    start,
    stop,
    pause,
    resume,
    refreshAccess,
    setPreventSleep,
    status,
    createInvite,
    cancelInvite,
    approveCandidate,
    rejectCandidate,
    forgetDevice,
  };
}
