import { expect, it } from 'vitest';
import { keyFor } from './server-dialog';

it('puts what a key needs before it, unless the person typed it', () => {
  const how = { kind: 'key', url: 'https://acme.example', header: 'Authorization', prefix: 'Bearer ' } as const;
  expect(keyFor(how, 'abc')).toBe('Bearer abc');
  expect(keyFor(how, 'bearer abc')).toBe('bearer abc');
  expect(keyFor(undefined, 'abc')).toBe('abc');
});
