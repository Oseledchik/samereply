const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('dialogDesktop',{
  openWorkspace: () => ipcRenderer.invoke('workspace:open'),
  saveBackup: () => ipcRenderer.invoke('workspace:save'),
  restoreBackup: () => ipcRenderer.invoke('workspace:restore'),
  openDemo: () => ipcRenderer.invoke('workspace:demo','review'),
  openPractice: files => ipcRenderer.invoke('workspace:demo',files === true ? 'files' : 'practice'),
  onPracticeClosed(listener) {
    ipcRenderer.on('workspace:practice-closed',(_event,mode) => listener(mode));
  },
  reviewShortcut: process.argv.includes('--samereply-review-demo'),
  desktopUpdate: process.argv.includes('--samereply-updates')
    ? (operation,version) => ipcRenderer.invoke('desktop:update',operation,version) : undefined,
  onWindowHidden(listener) { ipcRenderer.on('workspace:window-hidden',() => listener()); },
  onLicenseLink(listener) {
    ipcRenderer.on('license:available',() => listener());
    void ipcRenderer.invoke('license:listen').catch(() => {});
  },
  claimLicenseLink: () => ipcRenderer.invoke('license:claim'),
  phonePairingStatus: () => ipcRenderer.invoke('phone-pairing:status'),
  phonePairingCreateInvite: () => ipcRenderer.invoke('phone-pairing:create-invite'),
  phonePairingCancelInvite: () => ipcRenderer.invoke('phone-pairing:cancel-invite'),
  phonePairingApprove: name => ipcRenderer.invoke('phone-pairing:approve',name),
  phonePairingReject: () => ipcRenderer.invoke('phone-pairing:reject'),
  phonePairingForget: id => ipcRenderer.invoke('phone-pairing:forget',id),
  phonePairingSetPreventSleep: enabled => ipcRenderer.invoke('phone-pairing:set-prevent-sleep',Boolean(enabled)),
  onPhonePairingChanged(listener) {
    ipcRenderer.on('phone-pairing:changed',(_event,status) => listener(status));
  },
  loginItemGet: () => ipcRenderer.invoke('login-item:get'),
  loginItemSet: enabled => ipcRenderer.invoke('login-item:set',Boolean(enabled)),
});
