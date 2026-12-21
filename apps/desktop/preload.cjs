// The bridge to the main process, for the app's own connection page only. A server's page loaded in the same window
// gets nothing: the page's address is checked here, and the main process checks the sender again.
const { contextBridge, ipcRenderer } = require('electron');

if (window.location.protocol === 'yana-app:' && window.location.host === 'connect') {
  contextBridge.exposeInMainWorld('yanaDesktop', {
    platform: process.platform,
    start: () => ipcRenderer.invoke('connect:start'),
    connect: (address) => ipcRenderer.invoke('connect:connect', String(address)),
    retry: () => ipcRenderer.invoke('connect:retry'),
  });
}
