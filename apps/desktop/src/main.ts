import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { LANGUAGES, pickLanguage } from '@app/contracts/languages';
import {
  app,
  BrowserWindow,
  dialog,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  ipcMain,
  net,
  protocol,
  screen,
  session,
  shell,
  type WebPreferences,
} from 'electron';
import { type ConnectStart, checkServer } from './connect';
import { electronFetcher } from './fetcher';
import { acceptsHome } from './home-direct';
import { startedAtLogin } from './login';
import { setMenu } from './menu';
import { closeNotes, showNote } from './notes';
import { MIN_HEIGHT, MIN_WIDTH, placeWindow } from './place';
import {
  allowPermission,
  type HomePin,
  linkTarget,
  noteOf,
  pageFile,
  readPin,
  serverIsAway,
  serverOrigin,
} from './rules';
import { readSettings, writeSettings } from './settings';
import { setLanguage, shownLanguage, text } from './text';
import { createTray } from './tray';
import { checkForUpdate, downloadUpdate, onRestart, restartToUpdate } from './updater';
import { createUpdates } from './updates';

// Yana Desktop: the web screens of the person's own Yana server in a window of their own. The app's own pages (which
// server to open, and what to do when it does not load) are served from yana-app://connect.

app.setName('Yana');
// Windows shows notifications only for the id that the installer gave the Start menu's shortcut (electron-builder.yml).
if (process.platform === 'win32') app.setAppUserModelId('app.yana.desktop');

const SCHEME = 'yana-app';
const CONNECT_PAGE = `${SCHEME}://connect/connect.html`;
const RENDERER = join(app.getAppPath(), 'dist', 'renderer');
const SETTINGS = join(app.getPath('userData'), 'settings.json');

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true } }]);

// One copy of the app runs; starting it again brings its window forward.
if (!app.requestSingleInstanceLock()) app.exit(0);

// What is remembered between starts, the server the window shows, and what the connection page shows when it opens.
const settings = readSettings(SETTINGS);
let server = settings.server;
let connectStart: ConnectStart = { mode: 'enter' };
let mainWindow: BrowserWindow | null = null;
// Closing the window hides it and Yana keeps running in the tray, until the person quits. On Linux, where some
// desktops show no tray, closing the window quits.
const KEEP_RUNNING = process.platform !== 'linux';
let quitting = false;
let tray: ReturnType<typeof createTray> | null = null;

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
  // The page has unsaved changes (its save bar). Electron shows no question of its own: it would refuse to quit, reload
  // or change the server without a word.
  contents.on('will-prevent-unload', (event) => {
    const window = BrowserWindow.fromWebContents(contents);
    if (!window) return;
    const choice = dialog.showMessageBoxSync(window, {
      type: 'question',
      message: text('saveBar.leaveTitle'),
      detail: text('saveBar.leaveText'),
      buttons: [text('saveBar.discard'), text('saveBar.keep')],
      defaultId: 1,
      cancelId: 1,
    });
    // Here preventDefault lets the page go.
    if (choice === 0) event.preventDefault();
    else quitting = false;
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

// A permission is answered by the rule; a refusal is written to the log, to find what a page needed.
function answer(permission: string, requesting: string): boolean {
  const allowed = server !== null && allowPermission(permission, requesting, server);
  if (!allowed) console.warn(`Refused ${permission} for ${requesting || 'an unknown page'}`);
  return allowed;
}

// The certificate of the person's own server at home, as the server's page told it; forgotten when Yana quits.
let homePin: HomePin | null = null;

async function pinHome(pin: HomePin | null): Promise<void> {
  const before = homePin;
  homePin = pin;
  // The certificate of an open connection is not asked about again, so what was opened under another pin is closed. It
  // cuts off every request that is under way, but a pin changes only with the server's key, address or switch.
  if (before && !isDeepStrictEqual(before, pin)) await session.defaultSession.closeAllConnections();
}

// A certificate that Chromium does not trust. The session's own hook (setCertificateVerifyProc) names no port. The same
// event of the window's contents does not do either: Electron crashes when it is answered there at once.
app.on('certificate-error', (event, contents, address, _error, { data }, callback, isMainFrame) => {
  if (!server || contents !== mainWindow?.webContents) return;
  if (!acceptsHome(homePin, server, { page: contents.getURL(), address, isMainFrame, certificate: data })) return;
  event.preventDefault();
  callback(true);
});

// A server that does not answer at all (a home address away from home) would leave a blank window until the system
// gives up, a minute or more; after this long the app says it cannot reach it.
const LOAD_LIMIT_MS = 15_000;
let loadTimer: NodeJS.Timeout | undefined;
// Set while the window goes from the app's page to the server, so the history is cleared then and not on a reload.
let leavingAppPage = false;

function stopWaiting(): void {
  clearTimeout(loadTimer);
  loadTimer = undefined;
}

// A load that fails or is stopped rejects; did-fail-load handles what matters.
function load(address: string): void {
  mainWindow?.loadURL(address).catch(() => {});
}

function showConnect(start: ConnectStart): void {
  stopWaiting();
  connectStart = start;
  load(CONNECT_PAGE);
}

function showServer(): void {
  if (!server) {
    showConnect({ mode: 'enter' });
    return;
  }
  const waiting = server;
  leavingAppPage = true;
  stopWaiting();
  loadTimer = setTimeout(() => {
    mainWindow?.webContents.stop();
    showConnect({ mode: 'unreachable', server: waiting });
  }, LOAD_LIMIT_MS);
  load(server);
}

// Only the packaged app can replace itself, and Electron does it on macOS and Windows.
const updates =
  app.isPackaged && process.platform !== 'linux'
    ? createUpdates({
        version: app.getVersion(),
        check: checkForUpdate,
        download: downloadUpdate,
        restart: restartToUpdate,
        ask: async ({ message, detail, buttons }) => {
          const last = buttons.length - 1;
          if (!mainWindow) return last;
          const options = { message, detail, buttons, defaultId: 0, cancelId: last, noLink: true };
          const { response } = await dialog.showMessageBox(mainWindow, options);
          // Quitting closes the question; that is no answer.
          return quitting ? -1 : response;
        },
        visible: () => mainWindow?.isVisible() === true && !mainWindow.isMinimized(),
        showWindow: () => showWindow(),
        openNotes: (version) => {
          shell.openExternal(`https://github.com/mrahmadt/yana/releases/tag/v${version}`).catch(() => {});
        },
        remindAt: () => settings.remindAt,
        setRemindAt: (time) => {
          settings.remindAt = time;
          remember();
        },
        changed: showMenus,
      })
    : null;
// Quitting for an update closes the windows first; they must not hide instead.
onRestart(() => {
  quitting = true;
});

function remember(): void {
  settings.server = server;
  try {
    writeSettings(SETTINGS, settings);
  } catch (error) {
    console.warn('Could not save the settings', error);
  }
}

// Brings the window forward, or opens it when there is none.
function showWindow(first?: ConnectStart): void {
  if (!mainWindow) {
    openWindow(first);
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (first) showConnect(first);
  // Hidden since the server could not be reached (a start at login before the network was up): try it again now.
  else if (connectStart.mode === 'unreachable' && mainWindow.webContents.getURL().startsWith(CONNECT_PAGE))
    showServer();
}

// Opens the app's page to enter another server, with the current one filled in.
function changeServer(): void {
  showWindow({ mode: 'enter', server: server ?? undefined });
}

// The window, with the server, or with the app's page when `first` is given. `hidden`: loaded but not shown, for a
// start at login.
function openWindow(first?: ConnectStart, hidden = false): void {
  const place = placeWindow(
    settings.window,
    screen.getAllDisplays().map((display) => display.workArea),
  );
  mainWindow = new BrowserWindow({
    ...(place ? { x: place.x, y: place.y, width: place.width, height: place.height } : { width: 1280, height: 860 }),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: 'Yana',
    show: !hidden,
    // A hidden window says it is hidden, so the page does not mark replies read that nobody saw.
    paintWhenInitiallyHidden: !hidden,
    webPreferences: SECURE,
  });
  if (place?.maximized) {
    // A hidden window is maximized when it is first shown.
    if (hidden) mainWindow.once('show', () => mainWindow?.maximize());
    else mainWindow.maximize();
  }
  // Where the window is when it closes is where it opens next time. Unless Yana is quitting, it only hides.
  mainWindow.on('close', (event) => {
    if (!mainWindow) return;
    if (mainWindow.isVisible()) {
      settings.window = { ...mainWindow.getNormalBounds(), maximized: mainWindow.isMaximized() };
      remember();
    }
    if (KEEP_RUNNING && !quitting) {
      event.preventDefault();
      if (mainWindow.isFullScreen()) {
        mainWindow.once('leave-full-screen', () => mainWindow?.hide());
        mainWindow.setFullScreen(false);
      } else mainWindow.hide();
    }
  });
  // The server did not load (off, another network, a wrong certificate): the app's page says so and offers Retry.
  mainWindow.webContents.on('did-fail-load', (_event, code, _description, address, isMainFrame) => {
    const aborted = code === -3;
    if (isMainFrame && !aborted && server && serverOrigin(address) === server) {
      showConnect({ mode: 'unreachable', server });
    }
  });
  // The server's page arrived: the app's page leaves the window's history, so Back never returns to it. Or a proxy or
  // Yana Cloud answered for a server that is off or gone: as one that did not load.
  mainWindow.webContents.on('did-navigate', (_event, address, status) => {
    if (!server || serverOrigin(address) !== server) return;
    if (serverIsAway(status)) {
      showConnect({ mode: 'unreachable', server });
      return;
    }
    stopWaiting();
    if (leavingAppPage) mainWindow?.webContents.navigationHistory.clear();
    leavingAppPage = false;
  });
  // The person is looking at Yana: its notifications leave the system's list.
  mainWindow.on('focus', closeNotes);
  mainWindow.on('show', () => updates?.seen());
  mainWindow.on('restore', () => updates?.seen());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  if (first) showConnect(first);
  else showServer();
}

// Only the app's own page may use the bridge.
function fromConnectPage(event: IpcMainInvokeEvent): boolean {
  return event.senderFrame?.url.startsWith(`${SCHEME}://connect/`) === true;
}

// Only the main window's own page of the server.
function fromServerPage(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
  const from = event.senderFrame;
  if (!mainWindow || event.sender !== mainWindow.webContents || !from || from !== event.sender.mainFrame) return false;
  return server !== null && serverOrigin(from.url) === server;
}

// A notification for the server's page (a reply finished while the person was elsewhere); a click brings the window
// forward.
ipcMain.handle('shell:notify', (event, value: unknown) => {
  if (!fromServerPage(event)) return false;
  const note = noteOf(value);
  return note ? showNote(note, () => showWindow()) : false;
});

// The certificate that the server's page connects to at home. Anything that is not one of a home network clears it, and
// is answered the same.
ipcMain.handle('shell:direct', async (event, value: unknown) => {
  if (fromServerPage(event)) await pinHome(readPin(value));
  return null;
});

// The app's own texts: in the language of the server's page, remembered for the next start; before the first one, in
// the device's.
function showLanguage(): void {
  setLanguage(pickLanguage(LANGUAGES, [settings.language ?? '', ...app.getPreferredSystemLanguages()]));
  showMenus();
}

function showMenus(): void {
  setMenu(changeServer, updates?.item());
  tray?.renew();
}

// One that this version of the app does not have changes nothing.
ipcMain.on('shell:language', (event, value: unknown) => {
  const language = LANGUAGES.find((each) => each === value);
  if (!language || language === settings.language || !fromServerPage(event)) return;
  settings.language = language;
  remember();
  showLanguage();
});

ipcMain.handle('connect:language', (event) => (fromConnectPage(event) ? shownLanguage() : null));
ipcMain.handle('connect:start', (event) => (fromConnectPage(event) ? connectStart : null));
ipcMain.handle('connect:connect', async (event, address: unknown) => {
  if (!fromConnectPage(event) || typeof address !== 'string') return { ok: false, problem: 'invalid' };
  const checked = await checkServer(address, electronFetcher);
  if (!checked.ok) return checked;
  server = checked.server;
  await pinHome(null);
  remember();
  showServer();
  return { ok: true };
});
ipcMain.handle('connect:retry', (event) => {
  if (fromConnectPage(event)) showServer();
});

// The app's own page, from the files built into the app, and nothing outside them.
function servePage(request: Request): Response | Promise<Response> {
  const url = new URL(request.url);
  const file = pageFile(url.host, url.pathname);
  if (!file) return new Response(null, { status: 404 });
  return net.fetch(pathToFileURL(join(RENDERER, file)).toString());
}

app.whenReady().then(() => {
  protocol.handle(SCHEME, servePage);
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) =>
    callback(answer(permission, details.requestingUrl)),
  );
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requesting) =>
    answer(permission, requesting),
  );
  showLanguage();
  // Kept, or the icon would go when the tray is garbage-collected.
  tray = createTray({ open: () => showWindow(), changeServer, update: () => updates?.item() });
  // For checks by hand through the inspector of a development copy.
  if (!app.isPackaged) Object.assign(globalThis, { yanaDesktop: { tray: tray.tray } });
  // Hidden at login only when there is a server to open; else the person is asked for one.
  openWindow(undefined, startedAtLogin() && server !== null);
  updates?.start();
  app.on('second-instance', () => showWindow());
  // The Dock icon, or opening Yana again from Finder, shows the window.
  // A PDF window open beside a hidden main window still counts as visible, so the main window is asked.
  app.on('activate', () => {
    if (!mainWindow?.isVisible()) showWindow();
  });
});

app.on('before-quit', () => {
  quitting = true;
});

// Only on Linux can the last window close; Yana then quits. Elsewhere the window hides (see KEEP_RUNNING).
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
