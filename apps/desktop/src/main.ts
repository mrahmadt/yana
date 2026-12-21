import { join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  type IpcMainInvokeEvent,
  ipcMain,
  net,
  protocol,
  session,
  shell,
  type WebPreferences,
} from 'electron';
import { type ConnectStart, checkServer } from './connect';
import { allowPermission, linkTarget, serverOrigin } from './rules';
import { readSettings, writeSettings } from './settings';

// Yana Desktop: the web screens of the person's own Yana server in a window of their own. The app's own pages (which
// server to open, and what to do when it does not load) are served from yana-app://connect.

app.setName('Yana');

const SCHEME = 'yana-app';
const CONNECT_PAGE = `${SCHEME}://connect/connect.html`;
const RENDERER = join(app.getAppPath(), 'dist', 'renderer');
const SETTINGS = join(app.getPath('userData'), 'settings.json');

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true } }]);

// The server the window shows, and what the connection page shows when it opens.
let server = readSettings(SETTINGS).server;
let connectStart: ConnectStart = { mode: 'enter' };
let mainWindow: BrowserWindow | null = null;

// Every page is a web page: no Node.js, no Electron, Chromium's sandbox on. The preload gives the app's own page its
// bridge and nothing to any other page.
const SECURE: WebPreferences = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  preload: join(app.getAppPath(), 'preload.cjs'),
};

function openOutside(address: string): void {
  // Fails when no app takes the address (no mail app, for example); nothing more to do then.
  if (linkTarget(address, server ?? '') === 'outside') shell.openExternal(address).catch(() => {});
}

app.on('web-contents-created', (_event, contents) => {
  // The window stays on the server; a link elsewhere opens in the person's browser.
  contents.on('will-navigate', (event) => {
    if (server && linkTarget(event.url, server) === 'yana') return;
    event.preventDefault();
    openOutside(event.url);
  });
  // The same for a redirect, such as a proxy in front of the server sending a page elsewhere.
  contents.on('will-redirect', (event) => {
    if (!event.isMainFrame || (server && linkTarget(event.url, server) === 'yana')) return;
    event.preventDefault();
    openOutside(event.url);
  });
  // A new tab of the server's own (a PDF, for example) opens as a Yana window, which has the sign-in; any other opens
  // in the browser.
  contents.setWindowOpenHandler(({ url }) => {
    if (server && linkTarget(url, server) === 'yana') {
      return { action: 'allow', overrideBrowserWindowOptions: { webPreferences: SECURE } };
    }
    openOutside(url);
    return { action: 'deny' };
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

// A permission is answered by the rule; a refusal is written to the log, to find what a page needed.
function answer(permission: string, requesting: string): boolean {
  const allowed = server !== null && allowPermission(permission, requesting, server);
  if (!allowed) console.warn(`Refused ${permission} for ${requesting || 'an unknown page'}`);
  return allowed;
}

function showConnect(start: ConnectStart): void {
  connectStart = start;
  void mainWindow?.loadURL(CONNECT_PAGE);
}

function showServer(): void {
  if (server) void mainWindow?.loadURL(server);
  else showConnect({ mode: 'enter' });
}

function openWindow(): void {
  mainWindow = new BrowserWindow({ width: 1280, height: 860, title: 'Yana', webPreferences: SECURE });
  // The server did not load (off, another network, a wrong certificate): the app's page says so and offers Retry.
  mainWindow.webContents.on('did-fail-load', (_event, code, _description, address, isMainFrame) => {
    const aborted = code === -3;
    if (isMainFrame && !aborted && server && serverOrigin(address) === server) {
      showConnect({ mode: 'unreachable', server });
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  showServer();
}

// Only the app's own page may use the bridge.
function fromConnectPage(event: IpcMainInvokeEvent): boolean {
  return event.senderFrame?.url.startsWith(`${SCHEME}://connect/`) === true;
}

ipcMain.handle('connect:start', (event) => (fromConnectPage(event) ? connectStart : null));
ipcMain.handle('connect:connect', async (event, address: unknown) => {
  if (!fromConnectPage(event) || typeof address !== 'string') return { ok: false, problem: 'invalid' };
  const checked = await checkServer(address, net.fetch);
  if (!checked.ok) return checked;
  server = checked.server;
  writeSettings(SETTINGS, { server });
  showServer();
  return { ok: true };
});
ipcMain.handle('connect:retry', (event) => {
  if (fromConnectPage(event)) showServer();
});

// The app's own page, from the files built into the app, and nothing outside them.
function servePage(request: Request): Response | Promise<Response> {
  const url = new URL(request.url);
  const file = normalize(join(RENDERER, decodeURIComponent(url.pathname)));
  if (url.host !== 'connect' || !file.startsWith(RENDERER + sep)) return new Response(null, { status: 404 });
  return net.fetch(pathToFileURL(file).toString());
}

app.whenReady().then(() => {
  protocol.handle(SCHEME, servePage);
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) =>
    callback(answer(permission, details.requestingUrl)),
  );
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requesting) =>
    answer(permission, requesting),
  );
  openWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) openWindow();
  });
});

// On macOS the app stays open without a window, as Mac apps do; the Dock icon opens a new one.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
