import { describe, expect, it } from 'vitest';
import { looksLikeSecret } from '../memory/secret-like';
import { describeSecret } from './secrets';

describe('describeSecret', () => {
  it('finds a value after a credential label, of any shape, in English and Arabic', () => {
    for (const text of [
      'Password: lavender',
      'Wi-Fi password for the guest network: Falcon-7342',
      'The passcode is sunrise',
      'PIN 4471',
      'Door code: 8842',
      'API key = sk_live_abc',
      'token: abc123',
      'كلمة السر: ياسمين',
      'كلمة المرور هي وردة',
      'الرقم السري: 4471',
      'رمز الدخول: 9921',
    ])
      expect(describeSecret(text), text).toBe(true);
  });

  it('finds account numbers: an IBAN, a labelled account number, a card-like run of digits', () => {
    for (const text of [
      'IBAN SA03 8000 0000 6080 1016 7519',
      'Account number: 0123456789',
      'رقم الحساب: 1234567890',
      'Card 4111 1111 1111 1111',
      '4111-1111-1111-1111',
      // Arabic-Indic and Persian digits.
      'رقم الحساب: ١٢٣٤٥٦٧٨٩٠',
      '٤١١١ ١١١١ ١١١١ ١١١١',
      '۴۱۱۱۱۱۱۱۱۱۱۱۱۱۱۱',
      'الرقم السري ٤٤٧١',
    ])
      expect(describeSecret(text), text).toBe(true);
  });

  it('leaves ordinary words alone', () => {
    for (const text of [
      'Lease of the flat on Olaya Street, Riyadh, from 1 March 2026',
      'Key findings: revenue grew',
      'Postal code: 12345',
      'Warranty HL-900, call 800 124 7788',
      'Riyadh Municipality letter, reference QX-5520, 2 December 2026',
      'I keep forgetting my password',
      'خطة الأسبوع: الاجتماع يوم الأحد',
    ])
      expect(describeSecret(text), text).toBe(false);
  });

  it("leaves memory's own check as it was: a plain word after a label is not a secret there", () => {
    expect(looksLikeSecret('Password: lavender')).toBe(false);
  });
});
