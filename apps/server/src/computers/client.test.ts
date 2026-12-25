import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { COMPUTER_FAILURES } from './client';

it('knows the common failures of a computer by the words that are used', () => {
  const words = [join(import.meta.dirname, '../../../computers/src'), import.meta.dirname]
    .flatMap((folder) => readdirSync(folder).map((name) => join(folder, name)))
    .filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts'))
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n');
  for (const { message } of COMPUTER_FAILURES) expect(words).toContain(`'${message}'`);
});
