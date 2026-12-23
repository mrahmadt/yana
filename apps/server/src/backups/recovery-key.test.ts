import { expect, it } from 'vitest';
import { keyIdOf, newRecoveryKey } from './recovery-key';

it('makes keys that differ, in letters that are hard to mistake', () => {
  const keys = Array.from({ length: 1000 }, newRecoveryKey);
  expect(new Set(keys).size).toBe(1000);
  for (const key of keys) expect(key).toMatch(/^YANA(-[0-9A-HJKMNP-TV-Z]{4}){7}$/);
});

it('names a key without showing it', () => {
  const key = newRecoveryKey();
  expect(keyIdOf(key)).toMatch(/^[0-9a-f]{16}$/);
  expect(keyIdOf(key)).toBe(keyIdOf(key));
  expect(keyIdOf(newRecoveryKey())).not.toBe(keyIdOf(key));
});
