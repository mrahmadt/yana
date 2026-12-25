import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { SERVICE_SAYS, serviceSaid } from './client';

it('knows the sentences of the computer service by the words that it uses', () => {
  const folder = join(import.meta.dirname, '../../../computers/src');
  const source = readdirSync(folder)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => readFileSync(join(folder, name), 'utf8'))
    .join('\n');
  for (const { message } of SERVICE_SAYS) expect(source).toContain(message);
});

it('keeps what Docker says as it is', () => {
  expect(serviceSaid('The computer is not running').textKey).toBe('computers.notRunning');
  expect(serviceSaid('no space left on device')).toEqual({ message: 'no space left on device' });
});
