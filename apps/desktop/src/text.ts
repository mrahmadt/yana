import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Language } from '@app/contracts/languages';

// The texts the app's main process shows itself (menu items, the tray), from the web app's files like every other
// Yana text (docs/translating.md). Menu items with a system role get the system's own words. The build copies the
// files next to the compiled code, so a packaged app has them; in the repository they are read from the web app.
type Texts = Record<string, unknown>;
const here = dirname(fileURLToPath(import.meta.url));
const folder = existsSync(join(here, 'en.json')) ? here : join(here, '..', '..', 'web', 'src', 'locales');
const read = (language: Language): Texts => createRequire(import.meta.url)(join(folder, `${language}.json`));

let shown: Language = 'en';
let texts = read(shown);

export function setLanguage(language: Language): void {
  shown = language;
  texts = read(language);
}

export const shownLanguage = (): Language => shown;

export function text(key: string, from: Texts = texts): string {
  let value: unknown = from;
  for (const part of key.split('.')) {
    value = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[part] : undefined;
  }
  return typeof value === 'string' ? value : key;
}
