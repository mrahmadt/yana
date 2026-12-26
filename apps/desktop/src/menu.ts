import { app, Menu, type MenuItemConstructorOptions } from 'electron';
import { text } from './text';
import type { UpdateItem } from './updates';

// The app's menu bar: Electron's standard items (with Electron's words), Change server and the update. On a Mac it is the menu
// at the top of the screen; on Windows and Linux, the bar of the window.
export function setMenu(changeServer: () => void, update?: UpdateItem): void {
  const mac = process.platform === 'darwin';
  const change: MenuItemConstructorOptions = { label: text('desktop.menu.changeServer'), click: changeServer };
  const view: MenuItemConstructorOptions[] = [
    { role: 'reload' },
    ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' } as const]),
    { type: 'separator' },
    { role: 'resetZoom' },
    { role: 'zoomIn' },
    { role: 'zoomOut' },
    { type: 'separator' },
    { role: 'togglefullscreen' },
  ];
  const template: MenuItemConstructorOptions[] = [
    ...(mac
      ? [
          {
            role: 'appMenu',
            submenu: [
              { role: 'about' },
              ...(update ? [update] : []),
              { type: 'separator' },
              change,
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          } satisfies MenuItemConstructorOptions,
        ]
      : [
          {
            role: 'fileMenu',
            submenu: [change, ...(update ? [update] : []), { type: 'separator' }, { role: 'quit' }],
          } satisfies MenuItemConstructorOptions,
        ]),
    { role: 'editMenu' },
    { role: 'viewMenu', submenu: view },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
