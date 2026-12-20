import { describe, expect, it } from 'vitest';
import { totpCode } from './totp';

// RFC 6238's test values, its secrets written in base32.
const SHA1 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const SHA256 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA';
const SHA512 =
  'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA';

describe('authenticator codes', () => {
  it('matches the standard test values', () => {
    const at = (secret: string, algorithm: 'SHA1' | 'SHA256' | 'SHA512', time: number) =>
      totpCode({ secret, algorithm, digits: 8, period: 30 }, time * 1000).code;
    expect(at(SHA1, 'SHA1', 59)).toBe('94287082');
    expect(at(SHA256, 'SHA256', 59)).toBe('46119246');
    expect(at(SHA512, 'SHA512', 59)).toBe('90693936');
    expect(at(SHA1, 'SHA1', 1111111109)).toBe('07081804');
    expect(at(SHA1, 'SHA1', 20000000000)).toBe('65353130');
  });

  it('says how long a code lasts and keeps six digits', () => {
    const shown = totpCode({ secret: SHA1, algorithm: 'SHA1', digits: 6, period: 30 }, 59_000);
    expect(shown).toEqual({ code: '287082', left: 1 });
  });
});
