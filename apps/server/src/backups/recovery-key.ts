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
