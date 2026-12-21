import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The texts the app's main process shows itself (menu items, the tray), from the web app's en.json like every other
// Yana text (docs/translating.md). Menu items with a system role get the system's own words. The build copies
// en.json next to the compiled code, so a packaged app has it; in the repository it is read from the web app.
const here = dirname(fileURLToPath(import.meta.url));
const copied = join(here, 'en.json');
const en = createRequire(import.meta.url)(
  existsSync(copied) ? copied : join(here, '..', '..', 'web', 'src', 'locales', 'en.json'),
) as Record<string, unknown>;

export function text(key: string, from: Record<string, unknown> = en): string {
  let value: unknown = from;
  for (const part of key.split('.')) {
    value = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[part] : undefined;
  }
  return typeof value === 'string' ? value : key;
}
