// Sandboxed preload: CommonJS, and it exposes only these two actions.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vp', {
  restart: () => ipcRenderer.send('vp:restart'),
  showLog: () => ipcRenderer.send('vp:show-log'),
});
