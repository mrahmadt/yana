import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { serverOrigin } from './rules';

// Where the window was, to open it there again.
export type WindowPlace = { x: number; y: number; width: number; height: number; maximized: boolean };

// What the app remembers between starts, in its own folder: the server it opens and where its window was.
export type Settings = { server: string | null; window: WindowPlace | null };

function windowPlace(value: unknown): WindowPlace | null {
  if (typeof value !== 'object' || value === null) return null;
  const { x, y, width, height, maximized } = value as Record<string, unknown>;
  const numbers = [x, y, width, height];
  if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  return {
    x: x as number,
    y: y as number,
    width: width as number,
    height: height as number,
    maximized: maximized === true,
  };
}

export function readSettings(file: string): Settings {
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { server?: unknown; window?: unknown };
    return {
      server: typeof saved.server === 'string' ? serverOrigin(saved.server) : null,
      window: windowPlace(saved.window),
    };
  } catch {
    // No file yet, or one that cannot be read: the person enters the address again.
    return { server: null, window: null };
  }
}

export function writeSettings(file: string, settings: Settings): void {
  mkdirSync(dirname(file), { recursive: true });
  const next = `${file}.new`;
  writeFileSync(next, `${JSON.stringify(settings, null, 2)}\n`);
  renameSync(next, file);
}
