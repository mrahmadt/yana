import { createHash, randomBytes } from 'node:crypto';

// Letters and digits that are not mistaken for each other: no I, L, O or U.
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

// The key that opens a server's backups: `YANA-` and 7 groups of 4, 140 random bits.
export function newRecoveryKey(): string {
  const letters = [...randomBytes(28)].map((byte) => LETTERS[byte & 31]).join('');
  return `YANA-${letters.match(/.{4}/g)?.join('-')}`;
}

// Tells which key a backup belongs to. The key is random, so this gives nothing away.
export const keyIdOf = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 16);

// A key as a person types it, in its one form: small letters, spaces and missing dashes are fine, and the letters that
// no key has are read as the digits they look like. Null when it cannot be a key.
export function readKey(typed: string): string | null {
  const letters = typed
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/^YANA/, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (letters.length !== 28 || [...letters].some((letter) => !LETTERS.includes(letter))) return null;
  return `YANA-${letters.match(/.{4}/g)?.join('-')}`;
}
