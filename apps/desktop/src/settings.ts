import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { LANGUAGES, type Language } from '@app/contracts/languages';
import { serverOrigin } from './rules';

// Where the window was, to open it there again.
export type WindowPlace = { x: number; y: number; width: number; height: number; maximized: boolean };

// What the app remembers between starts, in its own folder: the server it opens, the language its page was last in,
// where its window was, and until when a new version is not offered.
export type Settings = {
  server: string | null;
  language: Language | null;
  window: WindowPlace | null;
  remindAt: string | null;
};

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
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    return {
      server: typeof saved.server === 'string' ? serverOrigin(saved.server) : null,
      language: LANGUAGES.find((each) => each === saved.language) ?? null,
      window: windowPlace(saved.window),
      remindAt: typeof saved.remindAt === 'string' ? saved.remindAt : null,
    };
  } catch {
    // No file yet, or one that cannot be read: the person enters the address again.
    return { server: null, language: null, window: null, remindAt: null };
  }
}

export function writeSettings(file: string, settings: Settings): void {
  mkdirSync(dirname(file), { recursive: true });
  const next = `${file}.new`;
  writeFileSync(next, `${JSON.stringify(settings, null, 2)}\n`);
  renameSync(next, file);
}
