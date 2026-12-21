import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { app } from 'electron';

// Start at login. The system keeps the setting: macOS and Windows through Electron, Linux through the standard
// autostart file, which Electron does not write. A start at login opens Yana in the tray with no window.

export const HIDDEN_ARG = '--hidden';

// The autostart file of the XDG standard, which GNOME, KDE and the other Linux desktops read.
export function autostartEntry(exec: string): string {
  // The spec quotes an argument with a backslash before " ` $ and \, and then, as for any value in the file, doubles
  // each backslash; a % is written %%.
  const quoted = `"${exec.replace(/(["`$\\])/g, '\\$1')}"`.replace(/\\/g, '\\\\').replace(/%/g, '%%');
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Yana',
    `Exec=${quoted} ${HIDDEN_ARG}`,
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
}

function autostartFile(): string {
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(config, 'autostart', 'yana.desktop');
}

export function startsAtLogin(): boolean {
  if (process.platform === 'linux') return existsSync(autostartFile());
  const settings = app.getLoginItemSettings({ args: [HIDDEN_ARG] });
  // On Windows, Task Manager can turn the start off while the entry stays.
  if (process.platform === 'win32') return settings.openAtLogin && settings.executableWillLaunchAtLogin;
  return settings.openAtLogin;
}

export function setStartAtLogin(on: boolean): void {
  if (process.platform === 'linux') {
    const file = autostartFile();
    if (on) {
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, autostartEntry(process.env.APPIMAGE || process.execPath));
    } else rmSync(file, { force: true });
    return;
  }
  app.setLoginItemSettings({ openAtLogin: on, args: [HIDDEN_ARG] });
}

// Whether this start came from the login.
export function startedAtLogin(): boolean {
  if (process.argv.includes(HIDDEN_ARG)) return true;
  return process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin;
}
