import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import QRCode from 'qrcode';
import { startDialog } from '../server.mjs';
import { buildInviteUrl, DEFAULT_RELAY_URL } from './invite.mjs';
import { createDesktopInvite } from './protocol.mjs';
import { createRemoteProxy } from './proxy.mjs';
import { createRemoteTransport } from './transport.mjs';

export { buildInviteUrl, DEFAULT_RELAY_URL };
export const DEFAULT_APP_URL = 'https://samereply-relay.impria.app/app/';
const DEFAULT_STATE_DIR = fileURLToPath(new URL('../.remote-test/', import.meta.url));
const PAIRING_FILE = 'pairing.json';
const INVITE_PNG_FILE = 'invite.png';
const HOST = '127.0.0.1';

function loadSavedPairing(stateFile) {
  try {
    const data = JSON.parse(readFileSync(stateFile, 'utf8'));
    if (!data || typeof data !== 'object' || !data.pairing || typeof data.pairing !== 'object') {
      return null;
    }
    if (data.pairing.side !== 'desktop') return null;
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error('PAIRING_FILE_INVALID');
  }
}

function savePairing(stateDir, stateFile, record) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const tempFile = `${stateFile}.${process.pid}.tmp`;
  writeFileSync(tempFile, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  chmodSync(tempFile, 0o600);
  renameSync(tempFile, stateFile);
}

function removeFileIfExists(filePath) {
  try {
    unlinkSync(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      // Ignore cleanup errors for temporary QR images.
    }
  }
}

function matchesToken(candidate, expectedBuffer) {
  const actual = Buffer.from(candidate, 'utf8');
  return actual.length === expectedBuffer.length && timingSafeEqual(actual, expectedBuffer);
}

function defaultOpenBrowser(url) {
  return new Promise(resolve => {
    let command;
    let args;
    if (process.platform === 'darwin') {
      command = 'open';
      args = [url];
    } else if (process.platform === 'win32') {
      command = 'cmd';
      args = ['/c', 'start', '', url];
    } else {
      resolve(false);
      return;
    }
    try {
      const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}

function renderPairingHtml(pageToken) {
  const base = `/${pageToken}`;
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>SameReply — подключение телефона</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #f4f6f8;
      color: #13263a;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    main {
      width: min(480px, calc(100vw - 32px));
      padding: 28px;
      border-radius: 16px;
      background: #ffffff;
      box-shadow: 0 8px 30px rgba(19, 38, 58, 0.08);
      text-align: center;
      box-sizing: border-box;
    }
    h1 { margin: 0 0 8px; font-size: 22px; }
    .caption { margin: 0 0 18px; font-size: 16px; color: #36495c; }
    .qr-wrap {
      display: inline-flex;
      padding: 16px;
      background: #ffffff;
      border: 1px solid #d7e0e8;
      border-radius: 12px;
      margin-bottom: 14px;
    }
    .qr-wrap img { display: block; width: 400px; height: 400px; max-width: calc(100vw - 120px); height: auto; }
    #timer { margin: 6px 0 14px; font-size: 15px; color: #4a5d70; font-variant-numeric: tabular-nums; }
    #status {
      margin: 0 0 16px;
      padding: 12px 14px;
      border-radius: 10px;
      background: #eef3f7;
      font-size: 17px;
      font-weight: 600;
    }
    #done {
      margin: 12px 0 16px;
      padding: 18px 14px;
      border-radius: 12px;
      background: #e7f6ee;
      color: #0e5a36;
      font-size: 20px;
      font-weight: 700;
    }
    button {
      padding: 12px 20px;
      font-size: 16px;
      font-weight: 600;
      border-radius: 10px;
      border: 1px solid #13263a;
      background: #13263a;
      color: #ffffff;
      cursor: pointer;
    }
    button:disabled { opacity: 0.5; cursor: default; }
    [hidden] { display: none !important; }
  </style>
</head>
<body>
  <main>
    <h1>SameReply</h1>
    <p class="caption" id="caption">Наведите камеру телефона на QR</p>
    <div id="qr-wrap" class="qr-wrap">
      <img id="qr" alt="QR-код для подключения телефона" width="400" height="400" src="${base}/qr.svg?v=1">
    </div>
    <p id="timer"></p>
    <p id="done" hidden>Готово. Можно закрыть это окно</p>
    <p id="status" role="status">ждём телефон</p>
    <button id="new-qr" type="button">Показать новый QR</button>
  </main>
  <script>
    const base = ${JSON.stringify(base)};
    const qrWrap = document.getElementById('qr-wrap');
    const qrImg = document.getElementById('qr');
    const captionEl = document.getElementById('caption');
    const timerEl = document.getElementById('timer');
    const doneEl = document.getElementById('done');
    const statusEl = document.getElementById('status');
    const newBtn = document.getElementById('new-qr');

    let currentInviteId = 0;
    let expiresAt = 0;
    let clockOffset = 0;
    let paired = false;
    let inviteAvailable = false;

    function renderTimer() {
      if (paired) {
        timerEl.hidden = true;
        return;
      }
      timerEl.hidden = false;
      const leftMs = Math.max(0, expiresAt - (Date.now() + clockOffset));
      const totalSec = Math.ceil(leftMs / 1000);
      const min = Math.floor(totalSec / 60);
      const sec = String(totalSec % 60).padStart(2, '0');
      timerEl.textContent = leftMs > 0 ? 'Осталось: ' + min + ':' + sec : 'Срок приглашения истёк';
      if (leftMs <= 0 && inviteAvailable) {
        inviteAvailable = false;
        qrWrap.hidden = true;
      }
    }

    function applyState(state) {
      clockOffset = state.serverNow - Date.now();
      paired = state.paired;
      inviteAvailable = state.inviteAvailable;
      expiresAt = state.expiresAt || 0;
      statusEl.textContent = state.status;
      if (paired) {
        qrWrap.hidden = true;
        qrImg.removeAttribute('src');
        captionEl.hidden = true;
        newBtn.hidden = true;
        doneEl.hidden = false;
        timerEl.hidden = true;
        return;
      }
      doneEl.hidden = true;
      captionEl.hidden = false;
      newBtn.hidden = false;
      qrWrap.hidden = !inviteAvailable;
      if (inviteAvailable && state.inviteId !== currentInviteId) {
        currentInviteId = state.inviteId;
        qrImg.src = base + '/qr.svg?v=' + state.inviteId;
      }
      renderTimer();
    }

    async function poll() {
      try {
        const res = await fetch(base + '/state', { cache: 'no-store' });
        if (!res.ok) return;
        applyState(await res.json());
      } catch {
        statusEl.textContent = 'обрыв, переподключаюсь';
      }
    }

    newBtn.addEventListener('click', async () => {
      newBtn.disabled = true;
      try {
        const res = await fetch(base + '/new', { method: 'POST', cache: 'no-store' });
        if (res.ok) applyState(await res.json());
      } finally {
        newBtn.disabled = false;
      }
    });

    void poll();
    setInterval(poll, 700);
    setInterval(renderTimer, 250);
  </script>
</body>
</html>
`;
}

function pageSecurityHeaders(contentType) {
  return {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  };
}

export async function startPcTest({
  relayUrl = process.env.RELAY_URL || DEFAULT_RELAY_URL,
  appUrl = process.env.APP_URL || DEFAULT_APP_URL,
  stateDir = DEFAULT_STATE_DIR,
  forceNew = false,
  writePng = false,
  printTerminalQr = false,
  inviteTtlMs,
  openBrowser = defaultOpenBrowser,
  log = line => console.log(line),
  renderQrSvg = url => QRCode.toString(url, {
    type: 'svg',
    errorCorrectionLevel: 'L',
    margin: 4,
    color: { dark: '#000000', light: '#ffffff' },
  }),
  renderQr = url => QRCode.toString(url, {
    type: 'terminal',
    small: true,
    errorCorrectionLevel: 'L',
    margin: 1,
  }),
  renderQrPng = async (filePath, url) => {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    await QRCode.toFile(filePath, url, {
      type: 'png',
      errorCorrectionLevel: 'L',
      scale: 6,
      margin: 2,
    });
    chmodSync(filePath, 0o600);
  },
  WebSocketImpl,
  now = Date.now,
} = {}) {
  const stateFile = join(stateDir, PAIRING_FILE);
  const invitePngPath = join(stateDir, INVITE_PNG_FILE);
  const existing = forceNew ? null : loadSavedPairing(stateFile);
  const sessionToken = Buffer.from(randomBytes(24).toString('base64url'), 'utf8');
  const demo = await startDialog({ demoLocale: 'ru', sessionToken, port: 0 });

  let targetRelay = relayUrl;
  if (existing && !process.env.RELAY_URL && typeof existing.relay === 'string') {
    targetRelay = existing.relay;
  }

  let pairing = existing?.pairing ?? null;
  let invite = null;
  let inviteUrl = null;
  let inviteSvg = null;
  let inviteId = 0;
  let paired = Boolean(existing);
  let statusText = 'ждём телефон';
  let transport = null;
  let proxy = null;
  let pairingServer = null;
  let pairingPageUrl = null;
  let stopping;

  function clearInviteSecrets() {
    inviteUrl = null;
    inviteSvg = null;
    invite?.expire();
    invite = null;
    removeFileIfExists(invitePngPath);
  }

  function currentInviteState() {
    const expired = !paired && (!invite || invite.state() === 'expired');
    if (expired && inviteSvg) {
      clearInviteSecrets();
      if (statusText === 'ждём телефон') statusText = 'срок QR истёк';
    }
    return {
      status: expired && !paired ? 'срок QR истёк' : statusText,
      paired,
      expired,
      inviteAvailable: !paired && !expired && Boolean(inviteSvg),
      expiresAt: !paired && invite ? invite.expiresAt : 0,
      serverNow: now(),
      inviteId,
    };
  }

  async function startSession({ reusePairing }) {
    proxy?.close();
    transport?.close();
    proxy = null;
    transport = null;

    let phoneConnectedLogged = false;
    let readyOnce = false;

    if (!reusePairing) {
      clearInviteSecrets();
      invite = await createDesktopInvite({
        relay: targetRelay,
        ...(inviteTtlMs !== undefined ? { ttlMs: inviteTtlMs } : {}),
        now,
      });
      const rawAcceptHello = invite.acceptHello.bind(invite);
      const thisInvite = invite;
      invite.acceptHello = async helloInput => {
        const result = await rawAcceptHello(helloInput);
        if (invite === thisInvite && !phoneConnectedLogged) {
          phoneConnectedLogged = true;
          statusText = 'телефон подключён';
          log('телефон подключён');
        }
        return result;
      };
      inviteUrl = buildInviteUrl(appUrl, invite.qr);
      inviteSvg = await renderQrSvg(inviteUrl);
      inviteId++;
      statusText = 'ждём телефон';
    }

    const thisTransport = createRemoteTransport({
      relay: targetRelay,
      ...(reusePairing ? { pairing } : { invite }),
      WebSocketImpl,
      onPaired(newPairing) {
        if (transport !== thisTransport) return;
        pairing = newPairing;
        paired = true;
        savePairing(stateDir, stateFile, {
          v: 1,
          relay: targetRelay,
          pairedAt: new Date().toISOString(),
          pairing: newPairing,
        });
        clearInviteSecrets();
        if (!phoneConnectedLogged) {
          phoneConnectedLogged = true;
          statusText = 'телефон подключён';
          log('телефон подключён');
        }
        log('пара сохранена');
      },
      onReady() {
        if (transport !== thisTransport) return;
        readyOnce = true;
        statusText = 'канал установлен';
        log('канал установлен');
      },
      onStateChange(state) {
        if (transport !== thisTransport) return;
        if (state === 'reconnecting' && readyOnce) {
          statusText = 'обрыв, переподключаюсь';
          log('обрыв, переподключаюсь');
        } else if (state === 'stopped') {
          statusText = 'подключение остановлено';
          log('подключение остановлено (нужен новый QR с --new)');
        }
      },
      onMessage(msg) {
        if (transport === thisTransport) proxy?.handleMessage(msg);
      },
      onEpochChange() {
        if (transport === thisTransport) proxy?.handleEpochChange();
      },
      onError(error) {
        if (transport !== thisTransport) return;
        if (error.message === 'INVITE_EXPIRED') {
          clearInviteSecrets();
          statusText = 'срок QR истёк';
        }
        log(`ошибка канала: ${error.message}`);
      },
    });

    const thisProxy = createRemoteProxy({
      transport: thisTransport,
      targetOrigin: demo.origin,
      sessionToken,
      onDenied({ method, path, status }) {
        log(`отклонён запрос (${status}): ${method} ${path}`);
      },
    });

    transport = thisTransport;
    proxy = thisProxy;
    thisTransport.start();

    if (!reusePairing && inviteUrl) {
      if (printTerminalQr) {
        try {
          const qrText = await renderQr(inviteUrl);
          if (qrText) log(qrText);
        } catch {
          log('не удалось отрисовать QR в терминале');
        }
      }
      if (writePng) {
        try {
          await renderQrPng(invitePngPath, inviteUrl);
          log(`QR-файл: ${invitePngPath}`);
        } catch {
          log('не удалось сохранить PNG с QR');
        }
      }
      log('ждём телефон');
    }
  }

  async function startPairingPageServer() {
    const pageToken = randomBytes(24).toString('base64url');
    const pageTokenBuf = Buffer.from(pageToken, 'utf8');
    let expectedHost = '';
    let expectedOrigin = '';

    const server = createServer((req, res) => {
      if (req.headers.host !== expectedHost) {
        res.writeHead(403, pageSecurityHeaders('text/plain; charset=utf-8'));
        res.end('Forbidden');
        return;
      }
      const rawUrl = req.url || '/';
      const qIndex = rawUrl.indexOf('?');
      const pathname = qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex);
      const parts = pathname.split('/');
      if (parts.length < 2 || parts[0] !== '' || !matchesToken(parts[1], pageTokenBuf)) {
        res.writeHead(404, pageSecurityHeaders('text/plain; charset=utf-8'));
        res.end('Not Found');
        return;
      }
      const sub = parts.length === 2 ? '' : parts.slice(2).join('/');

      if (req.method === 'GET' && sub === '') {
        res.writeHead(200, pageSecurityHeaders('text/html; charset=utf-8'));
        res.end(renderPairingHtml(pageToken));
        return;
      }
      if (req.method === 'GET' && sub === 'state') {
        res.writeHead(200, pageSecurityHeaders('application/json; charset=utf-8'));
        res.end(JSON.stringify(currentInviteState()));
        return;
      }
      if (req.method === 'GET' && sub === 'qr.svg') {
        const st = currentInviteState();
        if (!st.inviteAvailable || !inviteSvg) {
          res.writeHead(410, pageSecurityHeaders('text/plain; charset=utf-8'));
          res.end('Gone');
          return;
        }
        res.writeHead(200, pageSecurityHeaders('image/svg+xml; charset=utf-8'));
        res.end(inviteSvg);
        return;
      }
      if (req.method === 'POST' && sub === 'new') {
        if (req.headers.origin !== expectedOrigin) {
          res.writeHead(403, pageSecurityHeaders('application/json; charset=utf-8'));
          res.end(JSON.stringify({ error: 'Forbidden' }));
          return;
        }
        if (paired) {
          res.writeHead(410, pageSecurityHeaders('application/json; charset=utf-8'));
          res.end(JSON.stringify(currentInviteState()));
          return;
        }
        void startSession({ reusePairing: false }).then(() => {
          res.writeHead(200, pageSecurityHeaders('application/json; charset=utf-8'));
          res.end(JSON.stringify(currentInviteState()));
        }).catch(() => {
          res.writeHead(500, pageSecurityHeaders('application/json; charset=utf-8'));
          res.end(JSON.stringify({ error: 'Failed' }));
        });
        return;
      }

      res.writeHead(404, pageSecurityHeaders('text/plain; charset=utf-8'));
      res.end('Not Found');
    });

    server.listen(0, HOST);
    await once(server, 'listening');
    const { port } = server.address();
    expectedHost = `${HOST}:${port}`;
    expectedOrigin = `http://${expectedHost}`;
    pairingServer = server;
    pairingPageUrl = `${expectedOrigin}/${pageToken}`;
    const opened = await openBrowser(pairingPageUrl);
    if (!opened) {
      log(`Откройте страницу спаривания в браузере: ${pairingPageUrl}`);
    } else {
      log('Страница спаривания открыта в браузере');
    }
  }

  await startSession({ reusePairing: Boolean(existing) });
  if (existing) {
    log('Использую сохранённую пару без QR');
    log('ждём телефон');
  } else {
    await startPairingPageServer();
  }

  return {
    relayUrl: targetRelay,
    stateFile,
    pairingPageUrl,
    get invitePngPath() {
      return writePng && inviteUrl ? invitePngPath : null;
    },
    get inviteUrl() {
      return inviteUrl;
    },
    usedSavedPairing: Boolean(existing),
    get transport() {
      return transport;
    },
    waitForReady: () => transport.waitForReady(),
    stop() {
      stopping ??= (async () => {
        clearInviteSecrets();
        proxy?.close();
        transport?.close();
        if (pairingServer) {
          pairingServer.closeAllConnections?.();
          await new Promise(resolve => pairingServer.close(resolve));
          pairingServer = null;
        }
        await demo.stop();
      })();
      return stopping;
    },
  };
}

async function main() {
  const forceNew = process.argv.includes('--new');
  const writePng = process.argv.includes('--png');
  const printTerminalQr = process.argv.includes('--terminal');
  const instance = await startPcTest({ forceNew, writePng, printTerminalQr });
  const shutdown = () => {
    void instance.stop().catch(() => {
      process.exitCode = 1;
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
