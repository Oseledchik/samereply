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
  macUpdate: process.argv.includes('--samereply-updates')
    ? (operation,version) => ipcRenderer.invoke('mac:update',operation,version) : undefined,
  onWindowHidden(listener) { ipcRenderer.on('workspace:window-hidden',() => listener()); },
});
