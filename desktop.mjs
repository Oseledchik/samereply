import { app, autoUpdater, BrowserWindow, dialog, ipcMain, Menu, powerMonitor, powerSaveBlocker, safeStorage, session, shell } from 'electron';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import tls from 'node:tls';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startDialog } from './server.mjs';
import { createWebsiteLicense } from './website-license.mjs';
import { createApplePass } from './apple-pass.mjs';
import { listenForActivation } from './desktop-activation.mjs';
import { createMacUpdates } from './mac-updates.mjs';
import { createWindowsUpdates } from './windows-updates.mjs';
import { voiceInstaller } from './voice-install.mjs';
import { exportWorkspace, prepareWorkspace, restoreWorkspace, workspaceFile } from './workspace.mjs';
import { createPhonePairing } from './phone-pairing.mjs';
import { createPhonePairingStore } from './phone-pairing-store.mjs';
import { createLoginItem } from './desktop-login-item.mjs';
import { bindPhonePairingPowerEvents, registerPhonePairingIpc } from './phone-pairing-ipc.mjs';
import { isInterfaceLanguage, translate } from './public/i18n.js';
import packageInfo from './package.json' with { type:'json' };

// Антивирусы (например, AVG) и корпоративные прокси проверяют HTTPS своим сертификатом из системного списка,
// а Node по умолчанию его не читает. Добавляем системные корни; проверка сертификатов остаётся включённой.
try { tls.setDefaultCACertificates([...tls.getCACertificates('default'),...tls.getCACertificates('system')]); }
catch (error) { console.warn('System certificates unavailable:',error.code || error.name); }

const local = path => fileURLToPath(new URL(path,import.meta.url));
const testRoot = process.env.DIALOG_DESKTOP_TEST_ROOT;
const appStore = packageInfo.distribution === 'mac-app-store';
const windows = process.platform === 'win32';
// Keep the original Mac userData path and Safe Storage identity.
app.setName(appStore || windows ? 'SameReply' : 'Dialog');
if (windows) {
  app.setAppUserModelId('app.samereply.desktop');
  app.setPath('userData',join(app.getPath('appData'),'SameReply'));
}
if (appStore) app.setPath('userData',join(app.getPath('appData'),'SameReply App Store'));
if (testRoot) {
  if (!realpathSync(testRoot).startsWith(realpathSync(tmpdir()) + sep)) throw new Error('Expected a temporary test profile.');
  app.setPath('userData',testRoot);
}
process.umask(0o077);

const profile = join(app.getPath('userData'),'Profile');
const legacy = testRoot || app.isPackaged ? null : local('./data/');
const voiceData = join(app.getPath('userData'),'Voice');
const voiceKit = packageInfo.voiceEngine === 'whisper.cpp' ? {
  whisper:join(process.resourcesPath,'../Helpers/whisper-cli'),
  decoder:join(process.resourcesPath,'../Helpers/voice-decode'),
  vad:join(process.resourcesPath,'voice/vad.bin'),
} : undefined;
const allowVoiceInstall = !!voiceKit || !!voiceInstaller();
const secret = randomBytes(32).toString('base64url');
const verifyStorage = () => {
  if (!safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
    throw new Error('Хранилище ключей системы недоступно.');
  }
};
const codec = {
  seal(value) { verifyStorage(); return safeStorage.encryptString(value); },
  open(value) { verifyStorage(); return safeStorage.decryptString(value); },
};
let runtime, proxyToken, window, partition, demoWindow, demoRuntime, websiteLicense, apple, applePass, busy = false, exiting = false, quit = false;
const loginItem = createLoginItem({ app, platform:process.platform, appStore, execPath:process.execPath });
const phonePairing = createPhonePairing({
  store:createPhonePairingStore({ file:join(profile,'Connections','phone-pairs.enc'), codec }),
  publicDir:local('./public/'),
  powerSaveBlocker,
  getPass:() => (appStore ? applePass : websiteLicense)?.pass(),
  onChange(status) {
    if (window && !window.isDestroyed()) window.webContents.send('phone-pairing:changed',status);
  },
});
const stable = !appStore && !testRoot && !packageInfo.devBuild && app.isPackaged;
const current = packageInfo.version;
const access = async () => (await websiteLicense.request('entitlement')).owned;
const updates = stable && windows && process.arch === 'x64' ? createWindowsUpdates({
  current, access, directory:join(app.getPath('userData'),'Updates'), quit:()=>app.quit(),
}) : stable && process.platform === 'darwin' && process.arch === 'arm64' ? createMacUpdates({
  current, access, native:autoUpdater,
  verifyApp:() => promisify(execFile)('/usr/bin/codesign',[
    '--verify','--strict','-R=anchor apple generic and identifier "app.samereply.desktop" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists',
    join(dirname(process.execPath),'../..'),
  ],{timeout:30000}),
}) : undefined;
const label = key => translate(runtime?.locale() || 'ru',key);
const appName = packageInfo.productName;
function applePurchases() {
  const bridge = createRequire(import.meta.url)('./SameReplyStore.node');
  const request = operation => new Promise((resolve,reject) => {
    bridge(operation,json => {
      try { resolve(JSON.parse(json)); }
      catch (error) { reject(error); }
    });
  });
  void request('listen').catch(() => {});
  return { request };
}

function showWindow() {
  if (exiting || !window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
function installAppMenu() {
  if (windows) return Menu.setApplicationMenu(null);
  if (process.platform !== 'darwin') return;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label:appName, submenu:[
      { label:label('О SameReply'), click() {
        showWindow();
        void window?.webContents.executeJavaScript("document.getElementById('about-open')?.click()").catch(() => {});
      } },
      { type:'separator' }, { role:'services' }, { type:'separator' },
      { role:'hide', label:label('Скрыть SameReply') }, { role:'hideOthers' }, { role:'unhide' },
      { type:'separator' }, { role:'quit', label:label('Выйти из SameReply') },
    ] },
    { role:'fileMenu' }, { role:'editMenu' },
    { role:'viewMenu', submenu:[
      { role:'reload' }, { role:'forceReload' }, { role:'toggleDevTools' }, { type:'separator' },
      { role:'resetZoom' }, { role:'zoomIn' }, { role:'zoomOut' },
    ] },
    { role:'windowMenu' },
    { role:'help', label:label('Помощь'), submenu:[
      { label:label('Как пользоваться SameReply'), click() {
        showWindow();
        void window?.webContents.executeJavaScript("document.getElementById('guide-settings-open')?.click()").catch(() => {});
      } },
    ] },
  ]));
}
async function start(port = testRoot || appStore ? 0 : 4318) {
  if (!appStore) websiteLicense ??= createWebsiteLicense({
    directory:join(app.getPath('userData'),'Licenses'), codec,
    version:packageInfo.version, os:(windows ? 'Windows ' : '') + process.getSystemVersion(),
    ...(testRoot && {http:async () => new Response(null,{status:404})}),
    openCheckout:url => shell.openExternal(url),
    onChange:() => phonePairing.refreshAccess(),
  });
  else if (!apple) {
    apple = applePurchases();
    applePass = createApplePass({request:apple.request,onChange:() => phonePairing.refreshAccess(),
      version:packageInfo.version, os:process.getSystemVersion(),
      ...(testRoot && {http:async () => new Response(null,{status:404})})});
    void applePass.refresh();
  }
  const useSystemLanguages = process.platform === 'darwin' || windows;
  const systemLanguages = useSystemLanguages ? app.getPreferredSystemLanguages().map(tag => tag.split('-')[0].toLowerCase()) : [];
  const initialLocale = useSystemLanguages
    ? systemLanguages.find(isInterfaceLanguage) ?? 'en'
    : undefined;
  proxyToken = Buffer.from(randomBytes(32).toString('base64url'));
  return startDialog({ profile, voiceData, legacyVoiceData:legacy, voiceKit, allowVoiceInstall, allowSystemFfmpeg:!app.isPackaged, codec, sessionToken:Buffer.from(secret), proxySessionToken:proxyToken, port, resume:!testRoot,
    storeKit:apple && {feedback:input => applePass.feedback(input), async request(operation) {
      const result = await apple.request(operation);
      if (result.owned && operation !== 'access') void applePass.refresh();
      return result;
    }}, websiteLicense,
    initialLocale, initialPrimaryLanguage:systemLanguages[0], onInterfaceChange:installAppMenu,
    prepare:() => prepareWorkspace(profile,legacy,codec) });
}
function installWindow() {
  const { origin } = runtime;
  partition = session.fromPartition('persist:dialog-window');
  const preferences = { session:partition, sandbox:true, contextIsolation:true, nodeIntegration:false };
  // The secret never reaches the renderer, the URL or any other session.
  partition.webRequest.onBeforeSendHeaders({ urls:[origin+'/*'] }, (details,callback) => {
    callback({ requestHeaders:{ ...details.requestHeaders,'X-Dialog-Session':secret } });
  });
  partition.setPermissionCheckHandler((_contents,permission,requestingOrigin,details) =>
    permission === 'media' && requestingOrigin === origin && details.mediaType === 'audio');
  partition.setPermissionRequestHandler((_contents,permission,callback,details) => callback(
    permission === 'media' && details.isMainFrame && new URL(details.requestingUrl).origin === origin &&
    details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'));
  window = new BrowserWindow({
    width:1200, height:820, minWidth:430, minHeight:475, show:false, title:appName,
    fullscreenable:false,
    webPreferences:{ ...preferences, preload:local('./desktop-preload.cjs'), additionalArguments:appStore ? ['--samereply-review-demo'] : updates ? ['--samereply-updates'] : [] },
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const target = new URL(url);
      if (target.origin === origin && /^\/api\/chats\/[^/]+\/files\/[^/]+$/.test(target.pathname)) {
        return { action:'allow', overrideBrowserWindowOptions:{ fullscreenable:false, webPreferences:preferences } };
      }
      if (target.protocol === 'https:' && target.origin !== origin) void shell.openExternal(target.href).catch(() => {});
    } catch { /* No external launch. */ }
    return { action:'deny' };
  });
  window.webContents.on('did-create-window', child => {
    child.webContents.on('will-navigate', event => event.preventDefault());
    child.webContents.setWindowOpenHandler(() => ({ action:'deny' }));
  });
  window.on('close', event => {
    if (quit) return;
    event.preventDefault();
    // No Dock on Windows: use the normal quit path, including draft saving.
    if (windows) {
      if (!exiting && !busy) app.quit();
      return;
    }
    window.webContents.send('workspace:window-hidden');
    window.hide();
  });
  window.once('ready-to-show',showWindow);
  void window.loadURL(origin).catch(() => {
    if (!exiting && !busy) dialog.showErrorBox(appName,label('Не удалось открыть рабочее окно.'));
  });
}

async function openDemo(mode) {
  if (demoWindow && !demoWindow.isDestroyed()) { demoWindow.focus(); return; }
  const practice = mode === 'practice' || mode === 'files' ? { ...runtime.practiceTranslator(),files:mode === 'files' } : undefined;
  const token = randomBytes(32).toString('base64url');
  const service = await startDialog({ demoLocale:runtime.locale(), practice, sessionToken:Buffer.from(token), port:0 });
  const browserSession = session.fromPartition('samereply-review');
  browserSession.webRequest.onBeforeSendHeaders({ urls:[service.origin+'/*'] }, (details,callback) => {
    callback({ requestHeaders:{ ...details.requestHeaders,'X-Dialog-Session':token } });
  });
  browserSession.setPermissionCheckHandler(() => false);
  browserSession.setPermissionRequestHandler((_contents,_permission,callback) => callback(false));
  const child = demoWindow = new BrowserWindow({ title:label('Демочат'), parent:window, width:1060, height:690,
    minWidth:430, minHeight:475, show:false, fullscreenable:false, autoHideMenuBar:true,
    webPreferences:{ session:browserSession, sandbox:true, contextIsolation:true, nodeIntegration:false } });
  child.webContents.on('will-navigate',event => event.preventDefault());
  child.webContents.setWindowOpenHandler(() => ({ action:'deny' }));
  demoRuntime = service;
  child.once('closed',() => {
    demoWindow = demoRuntime = undefined;
    browserSession.webRequest.onBeforeSendHeaders(null);
    void service.stop();
    if (practice && !exiting && window && !window.isDestroyed()) window.webContents.send('workspace:practice-closed',mode);
  });
  child.once('ready-to-show',() => child.show());
  try { await child.loadURL(service.origin); }
  catch (error) { if (!child.isDestroyed()) child.destroy(); throw error; }
}

function trusted(event) {
  if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame ||
      new URL(event.senderFrame.url).origin !== runtime?.origin) throw new Error('Недоступно вне окна SameReply.');
}
function actions() {
  if (updates) ipcMain.handle('desktop:update',async (event,operation,version) => {
    trusted(event);
    if (operation === 'startup') return updates.startup();
    if (operation === 'check') return updates.check();
    if (operation !== 'install' || exiting || busy) return {status:'blocked'};
    const result = await updates.prepare(version);
    if (result.status !== 'ready') return result;
    if (exiting || busy || demoWindow || !window?.isVisible()) return {status:'blocked'};
    exiting = true;
    return quitAfterDrafts(true);
  });
  const action = (name,run) => ipcMain.handle('workspace:'+name, async (event,...args) => {
    trusted(event);
    if (busy || exiting) return;
    busy = true;
    try { return await run(...args); }
    finally { busy = false; }
  });
  action('demo',openDemo);
  registerPhonePairingIpc({ ipc:ipcMain, trusted, phonePairing, loginItem });
  const filters = () => [{ name:label('Резервная копия SameReply'), extensions:['dialog-backup'] }];
  action('open', async () => {
    if (await shell.openPath(dirname(workspaceFile(profile)))) throw new Error('Не удалось открыть рабочую папку.');
  });
  action('save', async () => {
    const stamp = new Date().toISOString().replace(/[:.]/g,'-').slice(0,19);
    const choice = await dialog.showSaveDialog(window,{ filters:filters(), defaultPath:join(app.getPath('documents'),`${appName}-${stamp}.dialog-backup`) });
    if (choice.canceled) return;
    try { await exportWorkspace(profile,choice.filePath); }
    catch (error) {
      throw new Error(error.code === 'EEXIST' ? 'Файл с таким именем уже есть. Выбери новое имя.' : 'Не удалось сохранить копию.');
    }
    return 'Резервная копия сохранена. Ключи в неё не вошли.';
  });
  action('restore', async () => {
    const choice = await dialog.showOpenDialog(window,{ filters:filters(), properties:['openFile'] });
    if (choice.canceled) return;
    const confirm = await dialog.showMessageBox(window,{
      type:'warning', buttons:[label('Отмена'),label('Восстановить')], cancelId:0, defaultId:0,
      message:label('Восстановить переписки из этой копии?'),
      detail:label('Текущая история сохранится в отдельной копии. Переводчик и подключения не изменятся. Если точка приёма почты не совпадёт, нужно будет выбрать её в настройках. Несохранённый текст черновиков не переносится.'),
    });
    if (!confirm.response) return;
    const setRestoring = value => window.webContents.executeJavaScript(`window.setSameReplyRestoring(${value})`);
    // The old page must not save into the restored database, even during pagehide.
    await setRestoring(true);
    phonePairing.stop();
    const previous = runtime;
    const port = Number(new URL(previous.origin).port);
    let recovery;
    try {
      await previous.stop();
      recovery = await restoreWorkspace(profile,choice.filePaths[0]);
    } catch {
      runtime = await start(port);
      phonePairing.start({ origin:runtime.origin, proxySessionToken:proxyToken });
      await setRestoring(false);
      throw new Error('Копию не удалось восстановить. Рабочая база не заменена.');
    }
    runtime = await start(port);
    phonePairing.start({ origin:runtime.origin, proxySessionToken:proxyToken });
    await dialog.showMessageBox(window,{
      type:'info', message:label('Переписка восстановлена. Копия до восстановления сохранена здесь:'),
      detail:recovery, buttons:[label('Закрыть')],
    });
    window.webContents.reload();
  });
}

async function quitAfterDrafts(upgrading = false) {
  const cancelQuit = () => {
    runtime?.resumeSending();
    exiting = false;
    showWindow();
    return {status:'blocked'};
  };
  const sending = runtime?.pauseSending();
  let quitWithoutConfirmation = false;
  if (sending && !await Promise.race([sending.then(() => true),delay(8_000,false,{ref:false})])) {
    if (upgrading) return cancelQuit();
    window?.show();
    const { response } = await dialog.showMessageBox(window,{
      type:'warning', buttons:[label('Продолжить ждать'),label('Выйти сейчас')], cancelId:0, defaultId:0,
      message:label('Ответ об отправке пока не получен.'),
      detail:label('Если выйти сейчас, проверь статус в переписке после запуска. Повторной отправки не будет.'),
    });
    if (response !== 1) return cancelQuit();
    quitWithoutConfirmation = true;
  }
  if (window && !window.isDestroyed()) {
    window.hide();
    // Save from the live window before disconnecting it from the local server.
    const saved = await Promise.race([
      window.webContents.executeJavaScript(upgrading ? 'window.prepareSameReplyUpdate?.() ?? false' : 'window.saveSameReplyDrafts?.() ?? true').catch(() => false),
      delay(10_000, false, { ref:false }),
    ]);
    if (!saved) {
      if (upgrading) return cancelQuit();
      window.show();
      const { response } = await dialog.showMessageBox(window, {
        type:'warning', buttons:[label('Отмена'),label('Выйти без сохранения')], cancelId:0, defaultId:0,
        message:label('Можно потерять несохранённый черновик.'),
      });
      if (response !== 1) return cancelQuit();
      window.hide();
    }
  }
  // The user chose not to wait; record uncertainty before exiting a stalled transport.
  if (quitWithoutConfirmation && runtime.markUnconfirmedSends()) return app.exit(0);
  const stop = () => {
    phonePairing.stop();
    return Promise.all([runtime?.stop(),demoRuntime?.stop()]);
  };
  if (upgrading) {
    const errorMessage = label('Не удалось обновить SameReply. Повторите попытку позже.');
    try {
      await updates.install(async () => {
        await stop();
        quit = true;
      });
    } catch {
      // Some transports may already be closed. Never resume a partially stopped runtime.
      dialog.showErrorBox(appName,errorMessage);
      quit = true;
      app.relaunch();
      app.quit();
    }
    return;
  }
  try { await stop(); }
  finally { quit = true; app.quit(); }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  if (!appStore && (windows || process.platform === 'darwin')) {
    listenForActivation({app,ipc:ipcMain,windows,argv:process.argv,show:showWindow,trusted,
      redeem:ticket => websiteLicense.request('link',ticket)});
  }
  app.on('second-instance',showWindow);
  app.on('activate',showWindow);
  app.on('before-quit',event => {
    if (quit) return;
    event.preventDefault();
    if (exiting || busy) return;
    exiting = true;
    void quitAfterDrafts();
  });
  app.whenReady().then(async () => {
    if (stable && windows && !app.isDefaultProtocolClient('samereply'))
      app.setAsDefaultProtocolClient('samereply');
    runtime = await start();
    phonePairing.start({ origin:runtime.origin, proxySessionToken:proxyToken });
    // Wakes the daily check in an app left running; most calls never leave the computer.
    if (websiteLicense) setInterval(() => void websiteLicense.request('entitlement').then(phonePairing.refreshAccess),3600000).unref();
    if (applePass) setInterval(() => void applePass.refresh(),300000).unref();
    bindPhonePairingPowerEvents({ powerMonitor, phonePairing });
    actions();
    installWindow();
    installAppMenu();
  }).catch(error => {
    dialog.showErrorBox(label('Не удалось открыть SameReply'),error.code === 'EADDRINUSE'
      ? label('Локальный адрес занят. Закрой прежнее окно и снова открой SameReply.')
      : 'Рабочий профиль не запущен. Прежние данные не перезаписаны.');
    if (testRoot) console.error(error);
    app.quit();
  });
}
