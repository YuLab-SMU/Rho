const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('rhoLanguage', {
    read: previous => ipcRenderer.invoke('rho-language:read', previous),
    set: mode => ipcRenderer.send('rho-language:set', mode),
    subscribe: callback => {
      ipcRenderer.on('rho-language:changed', (_event, state) => callback(state));
    },
  });
  contextBridge.exposeInMainWorld('rhoDesktop', {
    platform: process.platform,
    ...(process.platform === 'win32' ? { showMenu: () => ipcRenderer.send('rho-desktop:menu') } : {}),
    read: () => ipcRenderer.invoke('rho-desktop:read'),
    setChromeReady: () => ipcRenderer.send('rho-desktop:chrome-ready'),
    setTheme: theme => ipcRenderer.send('rho-desktop:theme', theme),
    subscribe: callback => {
      ipcRenderer.on('rho-desktop:state', (_event, state) => callback(state));
    },
  });
}
