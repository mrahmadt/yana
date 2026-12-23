import { expect, it } from 'vitest';
import { keyIdOf, newRecoveryKey, readKey } from './recovery-key';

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

it('reads a key as people type it', () => {
  const key = 'YANA-7K3F-Q9XD-2MHB-VT8C-4WPN-J6RA-5Z01';
  for (const typed of [key, key.toLowerCase(), ` ${key.replace(/-/g, ' ')}\r\n`, key.replace(/-/g, ''), key.slice(5)])
    expect(readKey(typed)).toBe(key);
  expect(readKey('yana-7k3f-q9xd-2mhb-vt8c-4wpn-j6ra-5zoL')).toBe(key);
  for (const typed of ['', 'YANA', key.slice(0, -1), `${key}2`, key.replace('7', 'U')])
    expect(readKey(typed)).toBeNull();
});
