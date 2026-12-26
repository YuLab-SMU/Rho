const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('rhoLanguage', {
    read: previous => ipcRenderer.invoke('rho-language:read', previous),
    set: mode => ipcRenderer.send('rho-language:set', mode),
    subscribe: callback => {
      ipcRenderer.on('rho-language:changed', (_event, state) => callback(state));
    },
  });
}
