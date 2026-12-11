const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('dialogDesktop',{
  openWorkspace: () => ipcRenderer.invoke('workspace:open'),
  saveBackup: () => ipcRenderer.invoke('workspace:save'),
  restoreBackup: () => ipcRenderer.invoke('workspace:restore'),
  openDemo: () => ipcRenderer.invoke('workspace:demo','review'),
  openPractice: files => ipcRenderer.invoke('workspace:demo',files === true ? 'files' : 'practice'),
  onPracticeCompleted(listener) {
    ipcRenderer.on('workspace:practice-completed',(_event,mode) => listener(mode));
  },
  reviewShortcut: process.argv.includes('--samereply-review-demo'),
});
