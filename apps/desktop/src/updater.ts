import { autoUpdater as system } from 'electron';
import electronUpdater from 'electron-updater';

// The updater of the packaged app: it reads the releases named under `publish` in electron-builder.yml.
const { autoUpdater } = electronUpdater;
autoUpdater.autoDownload = false;

export async function checkForUpdate(): Promise<string | null> {
  const result = await autoUpdater.checkForUpdates();
  return result?.isUpdateAvailable ? result.updateInfo.version : null;
}

export function downloadUpdate(): Promise<void> {
  // On a Mac the system checks the signature after the download, so its own word is waited for.
  const done = process.platform === 'darwin' ? system : autoUpdater;
  return new Promise<void>((resolve, reject) => {
    const end = (error?: unknown) => {
      done.removeListener('update-downloaded', ready);
      autoUpdater.removeListener('error', end);
      if (error) reject(error);
      else resolve();
    };
    const ready = () => end();
    done.on('update-downloaded', ready);
    autoUpdater.on('error', end);
    autoUpdater.downloadUpdate().catch(end);
  });
}

export const restartToUpdate = (): void => autoUpdater.quitAndInstall();

// The app is about to close its windows for the update.
export function onRestart(listener: () => void): void {
  system.on('before-quit-for-update', listener);
}
