import { createRemoteClient } from './client.mjs';
import { InviteParseError, parseInviteInput } from './invite.mjs';
import { createPairingSession } from './pairing-session.mjs';
import { scanDesktopInvite } from './protocol.mjs';
import { createQrScanner } from './qr-scanner.mjs';
import { detectDeviceInfo, formatVerificationCode, needsHomeScreenHint } from './sw-core.mjs';

const DB_NAME = 'samereply-remote';
const STORE_NAME = 'state';
const PAIRING_KEY = 'pairing';
const SW_URL = '/app/sw.js';
const SW_SCOPE = '/';
const SW_CONTROLLER_TIMEOUT_MS = 5_000;

export function createPhoneActions({
  parseInvite = parseInviteInput,
  scanInvite = scanDesktopInvite,
  startTransport,
  hasActiveOrSavedPair,
  setStatus,
  showOutput,
  showPairHint = () => {},
  updateControls,
  onNewPairingStart = () => {},
}) {
  async function beginPairingFromRaw(raw, source = 'input') {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) {
      if (source === 'input') {
        showPairHint('Вставьте ссылку приглашения');
      } else {
        showOutput('Не удалось прочитать приглашение: ссылка пуста.');
      }
      return { ok: false, reason: 'empty' };
    }
    showPairHint('');

    let scan;
    try {
      const qrJson = await parseInvite(trimmed, { source });
      scan = await scanInvite(qrJson);
    } catch (error) {
      const message = error.message === 'INVITE_EXPIRED'
        ? 'Срок QR истёк. Создайте новый QR на ПК.'
        : error instanceof InviteParseError
          ? `Не удалось прочитать приглашение (${error.message}).`
          : `Не удалось прочитать приглашение: ${error.message}`;
      showOutput(message);
      if (!hasActiveOrSavedPair()) {
        setStatus('нет пары');
        updateControls({ paired: false, ready: false });
      }
      return { ok: false, reason: error.message };
    }

    showOutput('');
    onNewPairingStart();
    setStatus('подключаюсь');
    updateControls({ paired: true, ready: false });
    startTransport({ relay: scan.relay, scan });
    return { ok: true };
  }

  return { beginPairingFromRaw };
}

function initBrowserApp() {
  const setupScreen = document.getElementById('setup-screen');
  const statusEl = document.getElementById('status');
  const verifySection = document.getElementById('verify-section');
  const verifyCodeEl = document.getElementById('verify-code');
  const verifyDeviceEl = document.getElementById('verify-device');
  const cancelPairButton = document.getElementById('cancel-pair');
  const scannerPanel = document.getElementById('scanner-panel');
  const scannerVideo = document.getElementById('scanner-video');
  const scannerCloseButton = document.getElementById('scanner-close');
  const scanQrButton = document.getElementById('scan-qr');
  const pairSection = document.getElementById('pair-section');
  const qrInput = document.getElementById('qr');
  const pairHintEl = document.getElementById('pair-hint');
  const pairButton = document.getElementById('pair');
  const connectedControls = document.getElementById('connected-controls');
  const swNoteEl = document.getElementById('sw-note');
  const openUiButton = document.getElementById('open-ui');
  const checkButton = document.getElementById('check');
  const unlinkButton = document.getElementById('unlink');
  const outputEl = document.getElementById('output');
  const appShell = document.getElementById('app-shell');
  const appDot = document.getElementById('app-dot');
  const appStatus = document.getElementById('app-status');
  const appReloadButton = document.getElementById('app-reload');
  const appUnlinkButton = document.getElementById('app-unlink');
  const appFrame = document.getElementById('app-frame');
  const unlinkDialog = document.getElementById('unlink-dialog');
  const unlinkCancel = document.getElementById('unlink-cancel');
  const unlinkConfirm = document.getElementById('unlink-confirm');

  const deviceInfo = detectDeviceInfo(navigator.userAgent);
  let session = null;
  let client = null;
  let savedRecord = null; // { relay, pairing, deviceId, deviceName }
  let pendingApproval = false;
  let appOpen = false;
  let openingApp = false;
  let swReady = false;
  let offlineTimer = null;
  let generation = 0;
  const ssePorts = new Set(); // { port, path, stream, closed }

  function setStatus(text) {
    statusEl.textContent = text;
  }

  function showOutput(text) {
    outputEl.hidden = !text;
    outputEl.textContent = text || '';
  }

  function showPairHint(text) {
    pairHintEl.hidden = !text;
    pairHintEl.textContent = text || '';
  }

  function showSwNote(text) {
    swNoteEl.hidden = !text;
    swNoteEl.textContent = text || '';
  }

  function setBarStatus(online, text) {
    appDot.dataset.online = String(Boolean(online));
    appStatus.textContent = text;
  }

  function setMode(mode) {
    const showApp = mode === 'app';
    document.body.dataset.mode = showApp ? 'app' : 'setup';
    setupScreen.hidden = showApp;
    appShell.hidden = !showApp;
    appOpen = showApp;
  }

  function clearOfflineTimer() {
    clearTimeout(offlineTimer);
    offlineTimer = null;
  }

  function scheduleOfflineLabel() {
    clearOfflineTimer();
    offlineTimer = setTimeout(() => {
      offlineTimer = null;
      if (session && !session.isOnline() && !pendingApproval) {
        if (appOpen) setBarStatus(false, 'Нет связи с ПК · переподключаюсь');
        else setStatus('нет связи с ПК');
      }
    }, 5_000);
  }

  function updateControls({ paired, ready, awaitingApproval = false }) {
    const canPair = !paired && !awaitingApproval;
    pairSection.hidden = !canPair;
    pairButton.disabled = !canPair;
    qrInput.disabled = !canPair;
    scanQrButton.disabled = !canPair;
    if (!canPair) {
      showPairHint('');
      scanner.stop();
      scannerPanel.hidden = true;
    }
    verifySection.hidden = !awaitingApproval;
    connectedControls.hidden = !paired || awaitingApproval;
    checkButton.disabled = !ready;
    openUiButton.hidden = !ready || appOpen || swReady;
  }

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE_NAME)) {
          req.result.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGet(key) {
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  }

  async function idbSet(key, value) {
    const db = await openDb();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(value, key);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }

  async function idbDelete(key) {
    const db = await openDb();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(key);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }

  function takeHashInvite() {
    const rawHash = location.hash.startsWith('#') ? location.hash.slice(1) : location.hash;
    if (!rawHash) return null;
    history.replaceState(null, '', location.pathname + location.search);
    return rawHash;
  }

  function closeAllSsePorts() {
    for (const entry of [...ssePorts]) {
      entry.closed = true;
      ssePorts.delete(entry);
      try { entry.stream?.close(); } catch { /* Already closed. */ }
      entry.stream = null;
      try { entry.port.postMessage({ type: 'end' }); } catch { /* Closed. */ }
      try { entry.port.close(); } catch { /* Closed. */ }
    }
  }

  function attachUpstreamSse(entry) {
    if (entry.closed || !client || !session || session.phase() !== 'approved') return;
    try { entry.stream?.close(); } catch { /* Already closed. */ }
    entry.stream = client.openEvents(entry.path, {
      onEvent(payload) {
        if (entry.closed) return;
        try { entry.port.postMessage({ type: 'event', payload }); } catch { entry.closed = true; }
      },
      onError() {
        entry.stream = null;
      },
      onClose() {
        entry.stream = null;
      },
    });
  }

  function notifySseReconnect() {
    for (const entry of [...ssePorts]) {
      if (entry.closed) {
        ssePorts.delete(entry);
        continue;
      }
      if (!entry.stream) attachUpstreamSse(entry);
      try {
        entry.port.postMessage({ type: 'event', payload: { data: 'changed' } });
      } catch {
        entry.closed = true;
        ssePorts.delete(entry);
      }
    }
  }

  function handleSwMessage(event) {
    const data = event.data;
    const port = event.ports?.[0];
    if (!data || typeof data !== 'object' || !port) return;

    if (data.type === 'sr-sse-open') {
      const entry = { port, path: data.path || '/api/events', stream: null, closed: false };
      ssePorts.add(entry);
      port.onmessage = msgEvent => {
        if (msgEvent.data?.type === 'close') {
          entry.closed = true;
          ssePorts.delete(entry);
          try { entry.stream?.close(); } catch { /* Closed. */ }
          entry.stream = null;
          try { port.close(); } catch { /* Closed. */ }
        }
      };
      try { port.postMessage({ type: 'open' }); } catch {
        entry.closed = true;
        ssePorts.delete(entry);
        return;
      }
      attachUpstreamSse(entry);
      return;
    }

    if (data.type === 'sr-http-req') {
      const activeClient = client;
      const activeSession = session;
      if (!activeClient || !activeSession || activeSession.phase() !== 'approved') {
        try { port.postMessage({ type: 'error', status: 503, message: 'Нет активного подключения к ПК.' }); } catch { /* Closed. */ }
        try { port.close(); } catch { /* Closed. */ }
        return;
      }

      const controller = new AbortController();
      port.onmessage = msgEvent => {
        if (msgEvent.data?.type === 'abort') controller.abort();
      };

      const body = data.body instanceof Uint8Array
        ? data.body
        : data.body instanceof ArrayBuffer
          ? new Uint8Array(data.body)
          : undefined;

      void activeClient.request(data.method, data.path, {
        headers: data.headers || {},
        body,
        signal: controller.signal,
      }).then(response => {
        const resBytes = response.body instanceof Uint8Array
          ? response.body
          : new Uint8Array(response.body || 0);
        const exact = resBytes.byteOffset === 0 && resBytes.byteLength === resBytes.buffer.byteLength
          ? resBytes
          : resBytes.slice();
        const transferables = exact.byteLength > 0 ? [exact.buffer] : [];
        try {
          port.postMessage({
            type: 'res',
            status: response.status,
            headers: response.headers || {},
            body: exact.byteLength > 0 ? exact : null,
          }, transferables);
        } catch { /* Port closed. */ }
        try { port.close(); } catch { /* Closed. */ }
      }).catch(error => {
        if (controller.signal.aborted) {
          try { port.close(); } catch { /* Closed. */ }
          return;
        }
        try {
          port.postMessage({
            type: 'error',
            status: 503,
            message: error?.message || 'Нет связи с ПК.',
          });
        } catch { /* Port closed. */ }
        try { port.close(); } catch { /* Closed. */ }
      });
    }
  }

  function waitForSwController() {
    if (navigator.serviceWorker.controller) return Promise.resolve(true);
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        navigator.serviceWorker.removeEventListener('controllerchange', onChange);
        resolve(Boolean(navigator.serviceWorker.controller));
      }, SW_CONTROLLER_TIMEOUT_MS);
      const onChange = () => {
        clearTimeout(timer);
        navigator.serviceWorker.removeEventListener('controllerchange', onChange);
        resolve(true);
      };
      navigator.serviceWorker.addEventListener('controllerchange', onChange);
    });
  }

  async function waitForActiveWorker(registration) {
    const worker = registration.active || registration.installing || registration.waiting;
    if (!worker || worker.state === 'activated') return;
    await new Promise(resolve => {
      const onState = () => {
        if (worker.state === 'activated' || worker.state === 'redundant') {
          worker.removeEventListener('statechange', onState);
          resolve();
        }
      };
      worker.addEventListener('statechange', onState);
    });
  }

  async function ensureAppLoaded(myGen) {
    if (appOpen || openingApp || !session || session.phase() !== 'approved') return;
    if (!('serviceWorker' in navigator)) {
      swReady = false;
      showSwNote('Этот браузер не поддерживает Service Worker. Доступна проверка связи.');
      updateControls({ paired: true, ready: true });
      return;
    }
    openingApp = true;
    openUiButton.disabled = true;
    showSwNote('Открываю интерфейс…');
    try {
      const registration = await navigator.serviceWorker.register(SW_URL, {
        scope: SW_SCOPE,
        updateViaCache: 'none',
      });
      await waitForActiveWorker(registration);
      const controlled = await waitForSwController();
      if (myGen !== generation || !session || session.phase() !== 'approved') return;
      if (!controlled) {
        swReady = false;
        showSwNote('Service Worker ещё не взял управление страницей. Нажмите «Открыть интерфейс».');
        updateControls({ paired: true, ready: true });
        return;
      }
      const probe = await fetch('/api/status', { cache: 'no-store' });
      if (myGen !== generation || !session || session.phase() !== 'approved') return;
      if (!probe.ok) {
        swReady = false;
        showSwNote(`Не удалось загрузить интерфейс через канал (HTTP ${probe.status}).`);
        updateControls({ paired: true, ready: true });
        return;
      }
      swReady = true;
      showOutput('');
      if (appFrame.getAttribute('src') !== '/') appFrame.src = '/';
      setBarStatus(session.isOnline(), session.isOnline() ? 'На связи' : 'Нет связи с ПК · переподключаюсь');
      setMode('app');
    } catch (error) {
      if (myGen !== generation) return;
      swReady = false;
      const detail = [error?.name, error?.message].filter(Boolean).join(': ');
      showSwNote(`Не удалось запустить Service Worker${detail ? ` (${detail})` : ''}.`);
      updateControls({ paired: true, ready: true });
    } finally {
      openingApp = false;
      openUiButton.disabled = false;
    }
  }

  function stopCurrent({ resetFrame = true } = {}) {
    generation++;
    clearOfflineTimer();
    pendingApproval = false;
    openingApp = false;
    closeAllSsePorts();
    if (resetFrame) {
      swReady = false;
      appFrame.removeAttribute('src');
      setMode('setup');
    }
    client?.closeAll();
    client = null;
    session?.close();
    session = null;
  }

  function startSavedFallback() {
    if (!savedRecord?.relay || !savedRecord?.pairing) {
      setStatus('нет пары');
      updateControls({ paired: false, ready: false });
      return;
    }
    setStatus('подключаюсь');
    updateControls({ paired: true, ready: false });
    startTransport({ relay: savedRecord.relay, pairing: savedRecord.pairing });
  }

  function startTransport({ relay, scan, pairing }) {
    stopCurrent({ resetFrame: true });
    const myGen = generation;
    const isNewScan = Boolean(scan);
    pendingApproval = isNewScan;
    verifyCodeEl.textContent = '';
    verifyDeviceEl.textContent = '';
    showSwNote('');

    const activeClient = createRemoteClient({
      waitForReady: () => activeSession.waitForReady(),
      sendJson: (...args) => activeSession.sendJson(...args),
      sendBodyChunk: (...args) => activeSession.sendBodyChunk(...args),
    });

    const activeSession = createPairingSession({
      relay,
      ...(scan ? { scan, requireApproval: true, deviceName: deviceInfo.deviceName, deviceType: deviceInfo.deviceType } : { pairing, requireApproval: false }),
      onVerificationCode({ code }) {
        if (myGen !== generation) return;
        clearOfflineTimer();
        pendingApproval = true;
        verifyCodeEl.textContent = formatVerificationCode(code);
        verifyDeviceEl.textContent = deviceInfo.deviceName;
        setStatus('ожидается подтверждение на ПК');
        updateControls({ paired: false, ready: false, awaitingApproval: true });
      },
      onApproved({ pairing: newPairing, deviceId, deviceName }) {
        if (myGen !== generation) return;
        pendingApproval = false;
        const record = { relay, pairing: newPairing, deviceId, deviceName };
        savedRecord = record;
        void idbSet(PAIRING_KEY, record).catch(() => {
          showOutput('Не удалось сохранить пару в браузере.');
        });
        setStatus('канал установлен');
        setBarStatus(true, 'На связи');
        updateControls({ paired: true, ready: true });
        void ensureAppLoaded(myGen);
      },
      onRejected({ reason }) {
        if (myGen !== generation) return;
        stopCurrent({ resetFrame: true });
        const message = reason === 'LIMIT'
          ? 'На ПК уже подключены 3 устройства. Отсоедините одно на компьютере и попробуйте снова.'
          : reason === 'EXPIRED'
            ? 'Срок приглашения истёк. Создайте новый QR на ПК.'
            : 'Подключение отклонено на компьютере.';
        showOutput(message);
        if (savedRecord?.relay && savedRecord?.pairing) {
          startSavedFallback();
        } else {
          setStatus('нет пары');
          updateControls({ paired: false, ready: false });
        }
      },
      onRevoked() {
        if (myGen !== generation) return;
        stopCurrent({ resetFrame: true });
        savedRecord = null;
        void idbDelete(PAIRING_KEY).catch(() => {});
        setStatus('нет пары');
        showOutput('Этот телефон был отсоединён на компьютере. Отсканируйте новый QR, чтобы подключиться снова.');
        updateControls({ paired: false, ready: false });
      },
      onOnline() {
        if (myGen !== generation || pendingApproval) return;
        clearOfflineTimer();
        setStatus('канал установлен');
        setBarStatus(true, 'На связи');
        updateControls({ paired: true, ready: true });
        notifySseReconnect();
        void ensureAppLoaded(myGen);
      },
      onOffline() {
        if (myGen !== generation || pendingApproval) return;
        clearOfflineTimer();
        if (appOpen) {
          setBarStatus(false, 'Нет связи с ПК · переподключаюсь');
        } else {
          setStatus('нет связи с ПК');
          updateControls({ paired: Boolean(savedRecord), ready: false });
        }
      },
      onMessage(msg) {
        if (myGen !== generation) return;
        activeClient.handleMessage(msg);
      },
      onEpochChange() {
        if (myGen !== generation) return;
        activeClient.handleEpochChange();
        for (const entry of ssePorts) {
          try { entry.stream?.close(); } catch { /* Already closed. */ }
          entry.stream = null;
        }
      },
      onError(error) {
        if (myGen !== generation) return;
        if (error?.message === 'INVITE_EXPIRED') {
          stopCurrent({ resetFrame: true });
          showOutput('Срок QR истёк. Создайте новый QR на ПК.');
          if (savedRecord?.relay && savedRecord?.pairing) {
            startSavedFallback();
          } else {
            setStatus('нет пары');
            updateControls({ paired: false, ready: false });
          }
        }
      },
    });

    client = activeClient;
    session = activeSession;
    if (!isNewScan) scheduleOfflineLabel();
    activeSession.start();
  }

  const actions = createPhoneActions({
    startTransport,
    hasActiveOrSavedPair: () => Boolean(savedRecord) || Boolean(session),
    setStatus,
    showOutput,
    showPairHint,
    updateControls,
  });

  const scanner = createQrScanner({
    video: scannerVideo,
    onDecode(text) {
      scannerPanel.hidden = true;
      void actions.beginPairingFromRaw(text, 'camera');
    },
    onError(error) {
      scannerPanel.hidden = true;
      const msg = error?.message === 'CAMERA_UNAVAILABLE'
        ? 'Камера недоступна в этом браузере. Вставьте ссылку приглашения ниже.'
        : error?.message === 'QR_DECODER_UNAVAILABLE'
          ? 'Модуль чтения QR не загрузился. Вставьте ссылку приглашения ниже.'
          : 'Не удалось открыть камеру. Разрешите доступ к камере или вставьте ссылку ниже.';
      showOutput(msg);
    },
  });

  scanQrButton.addEventListener('click', () => {
    showOutput('');
    showPairHint('');
    scannerPanel.hidden = false;
    void scanner.start().catch(() => {});
  });

  scannerCloseButton.addEventListener('click', () => {
    scanner.stop();
    scannerPanel.hidden = true;
  });

  cancelPairButton.addEventListener('click', () => {
    stopCurrent({ resetFrame: true });
    showOutput('');
    if (savedRecord?.relay && savedRecord?.pairing) startSavedFallback();
    else {
      setStatus('нет пары');
      updateControls({ paired: false, ready: false });
    }
  });

  qrInput.addEventListener('input', () => {
    if (!pairHintEl.hidden) showPairHint('');
  });

  pairButton.addEventListener('click', () => {
    if (savedRecord || session) return;
    void actions.beginPairingFromRaw(qrInput.value, 'input');
  });

  openUiButton.addEventListener('click', () => {
    void ensureAppLoaded(generation);
  });

  checkButton.addEventListener('click', async () => {
    if (!client || !session) return;
    checkButton.disabled = true;
    showOutput('Проверяю…');
    try {
      const response = await client.request('GET', '/api/status');
      const time = new Date().toLocaleTimeString('ru-RU');
      if (response.status >= 200 && response.status < 300) {
        const data = response.json();
        const mode = data.demo ? 'демо' : 'обычный';
        const version = data.version ? `v${data.version}` : 'без версии';
        showOutput(`Ответ получен (${time})\nHTTP ${response.status} · режим: ${mode} · ${version}`);
      } else {
        showOutput(`HTTP ${response.status} (${time})\n${response.text()}`);
      }
    } catch (error) {
      showOutput(`Ошибка: ${error.message}`);
    } finally {
      checkButton.disabled = !session?.isOnline();
    }
  });

  async function performUnlink() {
    scanner.stop();
    scannerPanel.hidden = true;
    stopCurrent({ resetFrame: true });
    savedRecord = null;
    qrInput.value = '';
    showPairHint('');
    showSwNote('');
    showOutput('');
    try {
      await idbDelete(PAIRING_KEY);
    } catch {
      showOutput('Не удалось очистить хранилище браузера.');
    }
    setStatus('нет пары');
    updateControls({ paired: false, ready: false });
  }

  function requestUnlink() {
    if (typeof unlinkDialog.showModal === 'function') unlinkDialog.showModal();
    else void performUnlink();
  }

  unlinkButton.addEventListener('click', requestUnlink);
  appUnlinkButton.addEventListener('click', requestUnlink);
  appReloadButton.addEventListener('click', () => {
    if (!session || session.phase() !== 'approved') return;
    appFrame.removeAttribute('src');
    setTimeout(() => {
      if (appOpen && session && session.phase() === 'approved') appFrame.src = '/';
    }, 30);
  });
  unlinkCancel.addEventListener('click', () => unlinkDialog.close());
  unlinkConfirm.addEventListener('click', () => {
    unlinkDialog.close();
    void performUnlink();
  });

  function handleResume() {
    if (document.hidden) {
      if (scanner.isRunning()) {
        scanner.stop();
        scannerPanel.hidden = true;
      }
      return;
    }
    if (session && !pendingApproval) {
      session.reconnectNow?.();
    }
  }

  document.addEventListener('visibilitychange', handleResume);
  window.addEventListener('pageshow', () => {
    if (session && !pendingApproval) session.reconnectNow?.();
  });
  window.addEventListener('online', () => {
    if (session && !pendingApproval) session.reconnectNow?.();
  });

  // Subscribe before any async startup work so SW messages are never missed.
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', handleSwMessage);
  }

  // Android: offer the Home Screen app. Browsers without their own prompt get the menu path.
  function offerInstall() {
    if (!/Android/i.test(navigator.userAgent) || window.matchMedia?.('(display-mode: standalone)').matches) return;
    const buttons = document.querySelectorAll('[data-install]');
    const show = visible => buttons.forEach(button => { button.hidden = !visible; });
    let prompt;
    window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); prompt = event; show(true); });
    window.addEventListener('appinstalled', () => show(false));
    buttons.forEach(button => button.addEventListener('click', () => {
      if (!prompt) {
        window.alert('Откройте меню браузера (⋮ или ≡) и выберите «Добавить на главный экран» или «Установить приложение».');
        return;
      }
      prompt.prompt();
      prompt = null;
    }));
    show(true);
  }

  async function init() {
    offerInstall();
    try {
      const saved = await idbGet(PAIRING_KEY);
      if (saved?.relay && saved?.pairing) {
        savedRecord = saved;
      }
    } catch {
      showOutput('IndexedDB недоступна в этом браузере.');
    }
    const hashInvite = takeHashInvite();
    const hint = needsHomeScreenHint({
      userAgent: navigator.userAgent,
      maxTouchPoints: navigator.maxTouchPoints,
      standalone: Boolean(navigator.standalone) || Boolean(window.matchMedia?.('(display-mode: standalone)').matches),
      hasPairing: Boolean(savedRecord),
    });
    if (!hint) return connect(hashInvite);
    const hintEl = document.getElementById('ios-hint');
    hintEl.hidden = false;
    setStatus('нет пары');
    document.getElementById('ios-continue').addEventListener('click', () => {
      hintEl.hidden = true;
      void connect(hashInvite);
    }, { once: true });
  }

  async function connect(hashInvite) {
    if (hashInvite) {
      const result = await actions.beginPairingFromRaw(hashInvite, 'hash');
      if (result.ok) return;
    }
    if (savedRecord) {
      startSavedFallback();
      return;
    }
    setStatus('нет пары');
    updateControls({ paired: false, ready: false });
  }

  void init();
}

if (typeof document !== 'undefined') {
  document.addEventListener('gesturestart', event => event.preventDefault(), { passive: false });
  document.addEventListener('gesturechange', event => event.preventDefault(), { passive: false });
  document.addEventListener('touchmove', event => {
    if (event.touches.length > 1) event.preventDefault();
  }, { passive: false });
  initBrowserApp();
}
