import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('takes what a look changes from its values, and never names a look', () => {
  expect(readFileSync(new URL('./styles.css', import.meta.url), 'utf8')).not.toContain('data-look');
});
