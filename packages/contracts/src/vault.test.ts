import { describe, expect, it } from 'vitest';
import {
  ApiKeyInputSchema,
  apiKeyProblems,
  cardBrand,
  cardDigits,
  cardExpiry,
  cardExpiryDay,
  daysUntil,
  isInsideAddress,
  keyAddress,
  LoginInputSchema,
  loginProblems,
  siteAddress,
  variableNameProblem,
} from './vault';

const base = { title: 'Notion', address: 'https://api.notion.com', key: 'k', sentAs: 'bearer' as const };
const problems = (change: Record<string, unknown>, editing = false) =>
  apiKeyProblems(ApiKeyInputSchema.parse({ ...base, ...change }), editing);

describe('vault checks', () => {
  it('knows addresses inside a network', () => {
    for (const host of [
      '10.1.2.3',
      '127.0.0.1',
      '192.168.1.10',
      '172.20.0.1',
      '169.254.1.1',
      '100.64.0.1',
      '[::1]',
      'fd7a::1',
      'fe80::1',
      '::ffff:10.0.0.1',
    ])
      expect(isInsideAddress(host), host).toBe(true);
    for (const host of ['8.8.8.8', '172.32.0.1', 'api.notion.com', '2606:4700::1111'])
      expect(isInsideAddress(host), host).toBe(false);
  });

  it('keeps an address as origin and path', () => {
    expect(keyAddress('https://API.example.com:443/v1/')).toBe('https://api.example.com/v1');
    expect(keyAddress('not an address')).toBeNull();
  });

  it('names the field and the problem', () => {
    expect(problems({})).toEqual({});
    expect(problems({ key: undefined }, true)).toEqual({});
    expect(problems({ key: undefined })).toEqual({ key: 'keyMissing' });
    expect(problems({ address: 'http://api.notion.com' })).toEqual({ address: 'addressNotHttps' });
    expect(problems({ address: 'https://nas.lan' })).toEqual({ address: 'addressPrivate' });
    expect(problems({ address: 'https://api.notion.com?x=1' })).toEqual({ address: 'addressHasExtras' });
    expect(problems({ sentAs: 'header', headerName: 'X-API-Key', headers: [['x-api-key', '1']] })).toEqual({
      headers: 'headersNotValid',
    });
    expect(problems({ sentAs: 'header', headerName: 'Host' })).toEqual({ headerName: 'headerNameNotAllowed' });
  });
});

describe('login checks', () => {
  const login = { title: 'Bank', address: 'https://bank.example.com/login?x=1', password: 'p' };
  const check = (change: Record<string, unknown>, saved: string[] | null = null) =>
    loginProblems(LoginInputSchema.parse({ ...login, ...change }), saved);
  const pin = '7d3f1c0e-1a2b-4c3d-8e9f-001122334455';
  it('accepts a site with a path and query, and keeps only its origin', () => {
    expect(check({})).toEqual({});
    expect(siteAddress('https://Bank.example.com/login?x=1')).toBe('https://bank.example.com');
  });
  it('asks for a password when adding, and keeps a hidden field only when it is saved', () => {
    expect(check({ password: undefined })).toEqual({ password: 'passwordMissing' });
    expect(check({ password: undefined }, [])).toEqual({});
    const field = { id: pin, label: 'PIN', value: '', secret: true };
    expect(check({ fields: [field] }, [pin])).toEqual({});
    expect(check({ fields: [field] }, [])).toEqual({ fields: 'fieldsNotValid' });
    expect(check({ more: ['http://shop.example.com'] })).toEqual({ more: 'moreNotValid' });
  });
  it('takes a device on the person’s network, and one without https only once the person accepted that', () => {
    for (const address of [
      'https://192.168.1.1',
      'https://nas.lan',
      'https://10.0.0.1:8443/login',
      'https://[fd00::1]',
    ])
      expect(check({ address }), address).toEqual({});
    for (const address of ['http://192.168.1.1', 'http://router', 'http://nas.local:5000', 'http://100.64.0.9']) {
      expect(check({ address }), address).toEqual({ address: 'addressUnencrypted' });
      expect(check({ address, unencrypted: true }), address).toEqual({});
    }
    expect(check({ more: ['http://192.168.1.1'] })).toEqual({ address: 'addressUnencrypted' });
    // Never on the internet, and never the machine itself.
    for (const address of ['http://bank.example.com', 'http://8.8.8.8', 'http://192.168.1.1.example.com'])
      expect(check({ address, unencrypted: true }), address).toEqual({ address: 'addressNotHttps' });
    for (const host of ['127.0.0.1', '169.254.169.254', 'localhost', '[::1]', '[::ffff:127.0.0.1]', '0.0.0.0'])
      expect(check({ address: `http://${host}`, unencrypted: true }), host).toEqual({ address: 'addressNotHttps' });
  });
});

describe('card checks', () => {
  it('reads a card number with spaces or dashes and checks its last digit', () => {
    expect(cardDigits('4242 4242 4242 4242')).toBe('4242424242424242');
    expect(cardDigits('5555-5555-5555-4444')).toBe('5555555555554444');
    expect(cardDigits('4242 4242 4242 4241')).toBeNull();
    expect(cardDigits('1234')).toBeNull();
  });

  it('knows the card type from its first digits', () => {
    expect(cardBrand('4242424242424242')).toBe('visa');
    expect(cardBrand('5555555555554444')).toBe('mastercard');
    expect(cardBrand('2223003122003222')).toBe('mastercard');
    expect(cardBrand('378282246310005')).toBe('amex');
    expect(cardBrand('6011111111111117')).toBe('discover');
    expect(cardBrand('3056930009020004')).toBe('diners');
    expect(cardBrand('36227206271667')).toBe('diners');
    expect(cardBrand('3566002020360505')).toBe('jcb');
    expect(cardBrand('6200000000000005')).toBe('unionpay');
    expect(cardBrand('9792030000000000')).toBe('other');
  });

  it('knows the card type while the number is typed', () => {
    expect(cardBrand('')).toBe('other');
    expect(cardBrand('4')).toBe('visa');
    expect(cardBrand('3')).toBe('other');
    expect(cardBrand('37')).toBe('amex');
    expect(cardBrand('2223')).toBe('mastercard');
  });

  it('writes the expiry as MM/YY', () => {
    expect(cardExpiry('8/2028')).toBe('08/28');
    expect(cardExpiry('0828')).toBe('08/28');
    expect(cardExpiry('12 / 30')).toBe('12/30');
    expect(cardExpiry('13/28')).toBeNull();
    expect(cardExpiry('soon')).toBeNull();
  });
});

describe('command variable names', () => {
  it('takes capital letters, digits and _, and keeps the computer’s own names', () => {
    expect(variableNameProblem('GITHUB_TOKEN')).toBeNull();
    expect(variableNameProblem('A1')).toBeNull();
    expect(variableNameProblem('')).toBe('variableMissing');
    expect(variableNameProblem('github-token')).toBe('variableNotValid');
    expect(variableNameProblem('1TOKEN')).toBe('variableNotValid');
    expect(variableNameProblem('PATH')).toBe('variableReserved');
    expect(variableNameProblem('LD_PRELOAD')).toBe('variableReserved');
  });
});

describe('expiry', () => {
  it('ends a card on the last day of its month', () => {
    expect(cardExpiryDay('02/28')).toBe('2028-02-29');
    expect(cardExpiryDay('12/30')).toBe('2030-12-31');
    expect(cardExpiryDay('soon')).toBeNull();
  });

  it('counts whole days', () => {
    expect(daysUntil('2026-12-20', '2026-12-20')).toBe(0);
    expect(daysUntil('2027-01-03', '2026-12-20')).toBe(14);
    expect(daysUntil('2026-12-19', '2026-12-20')).toBe(-1);
  });
});
