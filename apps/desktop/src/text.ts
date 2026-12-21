import { createRequire } from 'node:module';

// The texts the app's main process shows itself (menu items, the tray), from the web app's en.json like every other
// Yana text (docs/translating.md). Menu items with a system role get the system's own words.
const require = createRequire(import.meta.url);
const en = require('../../web/src/locales/en.json') as Record<string, unknown>;

export function text(key: string, from: Record<string, unknown> = en): string {
  let value: unknown = from;
  for (const part of key.split('.')) {
    value = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[part] : undefined;
  }
  return typeof value === 'string' ? value : key;
}
