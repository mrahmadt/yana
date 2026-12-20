import { expect, it } from 'vitest';
import { looksLikeSecret } from './secret-like';

it.each([
  'Router password: Zebra!Canyon42',
  'My PIN is 4417',
  'The door code is Tamarind-88.',
  'Password for the router is hunter2',
  'api key = abcd1234efgh',
  'Uses the key sk-proj-abcdefghijklmnop1234 for OpenAI',
  'كلمة السر هي Najm#2026',
  'الرقم السري: 9921',
  'Her recovery phrase is "Lantern7-moss"',
])('refuses a named credential with its value: %s', (text) => {
  expect(looksLikeSecret(text)).toBe(true);
});

it.each([
  'Often forgets their password and wants reminders to rotate it',
  'Prefers a password manager over paper notes',
  'Keeps the router in the hallway cupboard',
  'Lives in Getxo',
  'The alarm code is changed by the landlord every month',
  'Their password is important to them',
  'Works on the access token refresh feature for the mobile app',
  'يفضل تغيير كلمة المرور كل شهر',
  'Phone number is 0555 123 456',
])('keeps an ordinary fact: %s', (text) => {
  expect(looksLikeSecret(text)).toBe(false);
});

it('finds a value written straight after its label, and leaves ordinary words alone', () => {
  expect(looksLikeSecret('Remember my PIN 1234')).toBe(true);
  expect(looksLikeSecret('My door code 7781 for the building')).toBe(true);
  expect(looksLikeSecret('Uses a password manager')).toBe(false);
  expect(looksLikeSecret('Changed the password last week')).toBe(false);
});

it('gives the secret it found, for the message box to offer saving it', async () => {
  const { secretIn } = await import('@app/contracts');
  expect(secretIn('Use ghp_abcdefghijklmnopqrstuvwxyz0123 for the repo')).toBe('ghp_abcdefghijklmnopqrstuvwxyz0123');
  expect(secretIn('My router password: Zebra!Canyon42.')).toBe('Zebra!Canyon42');
  expect(secretIn('I keep forgetting my password')).toBeNull();
});
