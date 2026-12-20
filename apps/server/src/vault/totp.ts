import { createHmac } from 'node:crypto';
import type { Totp } from '@app/contracts';

// An authenticator code (RFC 6238) and the seconds before it changes, made on the server: the key never leaves it.

function base32(text: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of text) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function totpCode(totp: Totp, now = Date.now()): { code: string; left: number } {
  const seconds = Math.floor(now / 1000);
  const step = Math.floor(seconds / totp.period);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac(totp.algorithm.toLowerCase(), base32(totp.secret)).update(counter).digest();
  const offset = (hash.at(-1) ?? 0) & 0x0f;
  const number = (hash.readUInt32BE(offset) & 0x7fffffff) % 10 ** totp.digits;
  return { code: String(number).padStart(totp.digits, '0'), left: totp.period - (seconds % totp.period) };
}
