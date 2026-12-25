import { join } from 'node:path';
import { app, Menu, nativeImage, Tray } from 'electron';
import { setStartAtLogin, startsAtLogin } from './login';
import { text } from './text';
import type { UpdateItem } from './updates';

// The tray icon, from the brand kit (brand/app-icons/desktop): in the macOS menu bar a one-colour template that macOS
// colours itself; in the Windows and Linux tray the colour kite.
function trayIcon(): Electron.NativeImage {
  const folder = app.isPackaged
    ? join(process.resourcesPath, 'tray')
    : join(app.getAppPath(), '..', '..', 'brand', 'app-icons', 'desktop');
  if (process.platform !== 'darwin') return nativeImage.createFromPath(join(folder, 'tray.png'));
  // trayTemplate@2x.png next to it is taken for sharp screens.
  const image = nativeImage.createFromPath(join(folder, 'trayTemplate.png'));
  image.setTemplateImage(true);
  return image;
}

// `renew`: to call when the language or the update changes.
export function createTray(actions: {
  open: () => void;
  changeServer: () => void;
  update: () => UpdateItem | undefined;
}): {
  tray: Tray;
  renew: () => void;
} {
  const tray = new Tray(trayIcon());
  tray.setToolTip('Yana');
  const menu = () => {
    const update = actions.update();
    return Menu.buildFromTemplate([
      { label: text('desktop.tray.open'), click: actions.open },
      { type: 'separator' },
      {
        label: text('desktop.tray.startAtLogin'),
        type: 'checkbox',
        checked: startsAtLogin(),
        click: (item) => {
          setStartAtLogin(item.checked);
          if (process.platform === 'linux') tray.setContextMenu(menu());
        },
      },
      { label: text('desktop.menu.changeServer'), click: actions.changeServer },
      ...(update ? [update] : []),
      { type: 'separator' },
      { label: text('desktop.tray.quit'), click: () => app.quit() },
    ]);
  };
  // The menu is made when it opens, so Start at login shows what the system has now (it can be changed in System
  // Settings or Task Manager). Linux takes only a menu set beforehand.
  if (process.platform === 'linux') {
    const renew = () => tray.setContextMenu(menu());
    renew();
    return { tray, renew };
  }
  // On Windows a click on the icon opens Yana, as people expect there; the menu is on the right button. On macOS a
  // click shows the menu.
  // A quick second click on macOS would come as a double click, and be lost.
  if (process.platform === 'darwin') tray.setIgnoreDoubleClickEvents(true);
  tray.on('right-click', () => tray.popUpContextMenu(menu()));
  tray.on('click', () => (process.platform === 'win32' ? actions.open() : tray.popUpContextMenu(menu())));
  return { tray, renew: () => {} };
}
