import { app, BrowserWindow, session, shell, type WebPreferences } from 'electron';
import { allowPermission, linkTarget, serverOrigin } from './rules';

// Yana Desktop: the web screens of the person's own Yana server in a window of their own.
// Step 0 (the feasibility check): the server's address comes from --server=… or YANA_SERVER. The connection screens
// come in step 1.

const given =
  process.argv.find((arg) => arg.startsWith('--server='))?.slice('--server='.length) ?? process.env.YANA_SERVER ?? '';
const found = serverOrigin(given);
if (!found) {
  console.error('Give the address of a Yana server: --server=http://host:port');
  process.exit(1);
}
const origin: string = found;

// The server's pages are web pages: no Node.js, no Electron, Chromium's sandbox on.
const SECURE: WebPreferences = { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true };

function openOutside(address: string): void {
  if (linkTarget(address, origin) === 'outside') void shell.openExternal(address);
}

app.on('web-contents-created', (_event, contents) => {
  // The window stays on the server; a link elsewhere opens in the person's browser.
  contents.on('will-navigate', (event, address) => {
    if (linkTarget(address, origin) === 'yana') return;
    event.preventDefault();
    openOutside(address);
  });
  // A new tab of the server's own (a PDF, for example) opens as a Yana window, which has the sign-in; any other opens
  // in the browser.
  contents.setWindowOpenHandler(({ url }) => {
    if (linkTarget(url, origin) === 'yana') {
      return { action: 'allow', overrideBrowserWindowOptions: { webPreferences: SECURE } };
    }
    openOutside(url);
    return { action: 'deny' };
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

function openWindow(): void {
  const window = new BrowserWindow({ width: 1280, height: 860, title: 'Yana', webPreferences: SECURE });
  void window.loadURL(origin);
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) =>
    callback(allowPermission(permission, details.requestingUrl, origin)),
  );
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requesting) =>
    allowPermission(permission, requesting, origin),
  );
  openWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) openWindow();
  });
});

app.on('window-all-closed', () => app.quit());
