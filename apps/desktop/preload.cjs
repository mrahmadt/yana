// What the pages in Yana's window get from the app. Every page is checked by its address here, and the main process
// checks the sender again.
// - The app's own connection page: the bridge to choose and open a server.
// - The server's pages: to show a system notification (title, text, a tag, silent or not, the assistant's picture),
//   whose answer is whether it was clicked; and to name the certificate of the person's own server at home, answered
//   null once the app accepts that one and no other (DirectPin in apps/web/src/phone/bridge.ts).
// The app shows its own texts in the language that a server's page is in: the page writes it on its first element
// (showLanguage in apps/web/src/i18n/index.ts). The page of an older server does not.
const { contextBridge, ipcRenderer } = require('electron');

const { protocol, host } = window.location;
if (protocol === 'yana-app:' && host === 'connect') {
  contextBridge.exposeInMainWorld('yanaDesktop', {
    platform: process.platform,
    language: () => ipcRenderer.invoke('connect:language'),
    start: () => ipcRenderer.invoke('connect:start'),
    connect: (address) => ipcRenderer.invoke('connect:connect', String(address)),
    retry: () => ipcRenderer.invoke('connect:retry'),
  });
} else if (protocol === 'http:' || protocol === 'https:') {
  contextBridge.exposeInMainWorld('yanaShell', {
    notify: (note) => ipcRenderer.invoke('shell:notify', note),
    direct: (pin) => ipcRenderer.invoke('shell:direct', pin),
  });
  window.addEventListener('DOMContentLoaded', () => {
    const page = document.documentElement;
    const tell = () => {
      const language = page.getAttribute('data-language');
      if (language) ipcRenderer.send('shell:language', language);
    };
    new MutationObserver(tell).observe(page, { attributeFilter: ['data-language'] });
    tell();
  });
}
