// What the pages in Yana's window get from the app. Every page is checked by its address here, and the main process
// checks the sender again.
// - The app's own connection page: the bridge to choose and open a server.
// - The server's pages: one thing only, to show a system notification (title, text, a tag, silent or not, the
//   assistant's picture); the answer is whether it was clicked.
const { contextBridge, ipcRenderer } = require('electron');

const { protocol, host } = window.location;
if (protocol === 'yana-app:' && host === 'connect') {
  contextBridge.exposeInMainWorld('yanaDesktop', {
    platform: process.platform,
    start: () => ipcRenderer.invoke('connect:start'),
    connect: (address) => ipcRenderer.invoke('connect:connect', String(address)),
    retry: () => ipcRenderer.invoke('connect:retry'),
  });
} else if (protocol === 'http:' || protocol === 'https:') {
  contextBridge.exposeInMainWorld('yanaShell', {
    notify: (note) => ipcRenderer.invoke('shell:notify', note),
  });
}
