import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { serverOrigin } from './rules';

// What the app remembers between starts, in its own folder: the server it opens.
export type Settings = { server: string | null };

export function readSettings(file: string): Settings {
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { server?: unknown };
    return { server: typeof saved.server === 'string' ? serverOrigin(saved.server) : null };
  } catch {
    // No file yet, or one that cannot be read: the person enters the address again.
    return { server: null };
  }
}

export function writeSettings(file: string, settings: Settings): void {
  mkdirSync(dirname(file), { recursive: true });
  const next = `${file}.new`;
  writeFileSync(next, `${JSON.stringify(settings, null, 2)}\n`);
  renameSync(next, file);
}
