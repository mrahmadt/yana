import type { Language, Me } from '@app/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n, lastLanguage, startI18n } from '../i18n';
import { formatBytes, formatDate, formatList, formatLocale, formatNumber } from '../i18n/format';
import { LANGUAGES } from '../i18n/languages';
import { showAccountLanguage, showDeviceLanguage } from './account-language';

vi.mock('../i18n/languages', async (original) => ({
  ...(await original<typeof import('../i18n/languages')>()),
  LANGUAGES: ['en'],
}));

const person = (language: Language | null) => ({ user: { language } }) as Me;
let asked: unknown[];

// A device with its languages, the languages turned on, and what the server answers to a first use.
async function device(languages: string[], enabled: Language[], answer: () => Response = () => Response.error()) {
  (LANGUAGES as Language[]).splice(0, LANGUAGES.length, ...enabled);
  vi.stubGlobal('navigator', { languages });
  vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
    asked.push([options.method, path, JSON.parse(String(options.body))]);
    return answer();
  });
  await startI18n();
  i18n.addResourceBundle('ar', 'translation', { common: { save: 'حفظ' } });
  i18n.addResourceBundle('es', 'translation', { common: { save: 'Guardar' } });
}

beforeEach(() => {
  asked = [];
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
    removeItem: (key: string) => kept.delete(key),
  });
  vi.stubGlobal('sessionStorage', { getItem: () => null });
});
afterEach(() => vi.unstubAllGlobals());

describe('the account’s language', () => {
  it('is saved from the device at the first use', async () => {
    await device(['fr-FR', 'ar-SA', 'en'], ['en', 'ar', 'es'], () => Response.json({ language: 'ar' }));
    await showAccountLanguage(person(null));
    expect(asked).toEqual([['POST', '/api/me/first-language', { language: 'ar' }]]);
    expect(i18n.t('common.save')).toBe('حفظ');
    expect(lastLanguage.get()).toBe('ar');
  });

  it('is English for a device in another language, and the other device’s when that one was first', async () => {
    await device(['fr-FR'], ['en', 'ar', 'es'], () => Response.json({ language: 'es' }));
    await showAccountLanguage(person(null));
    expect(asked).toEqual([['POST', '/api/me/first-language', { language: 'en' }]]);
    expect(i18n.language).toBe('es');
  });

  it('wins over the device, starts the next reload, and leaves with the person', async () => {
    await device(['ar-SA'], ['en', 'ar', 'es']);
    await showAccountLanguage(person('es'));
    expect(asked).toEqual([]);
    expect(i18n.language).toBe('es');
    await startI18n();
    expect(i18n.language).toBe('es');
    await showDeviceLanguage();
    expect(i18n.language).toBe('ar');
    expect(lastLanguage.get()).toBeNull();
  });

  it('is neither saved nor kept while English is the only language', async () => {
    await device(['ar-SA'], ['en']);
    await showAccountLanguage(person(null));
    expect(asked).toEqual([]);
    expect(lastLanguage.get()).toBeNull();
    expect(i18n.language).toBe('en');
  });
});

describe('dates, numbers and lists', () => {
  const day = (options: Intl.DateTimeFormatOptions = { dateStyle: 'short' }) =>
    formatDate('2026-12-25T12:00:00Z', { timeZone: 'UTC', ...options });

  it('keep the browser’s own form while there is one language', async () => {
    await device(['ar-SA'], ['en']);
    expect(formatLocale()).toBeUndefined();
  });

  it('are in Arabic with the digits 1 2 3 and the Gregorian calendar in every region', async () => {
    for (const region of ['ar-SA', 'ar-EG', 'en-US']) {
      await device([region], ['en', 'ar', 'es']);
      await showAccountLanguage(person('ar'));
      expect(day({ dateStyle: 'long' })).toBe('\u206825 ديسمبر 2026\u2069');
      expect(formatNumber(1234.5)).toBe('\u20681,234.5\u2069');
    }
  });

  it('take the browser’s regional form of the chosen language', async () => {
    await device(['en-GB', 'en', 'es-MX'], ['en', 'ar', 'es']);
    await showAccountLanguage(person('en'));
    expect(day()).toBe('25/12/2026');
    await showAccountLanguage(person('es'));
    expect(formatLocale()).toBe('es-MX');
    expect(formatList(['Nora', 'Omar'])).toBe('Nora y Omar');
    await device(['en-US'], ['en', 'ar', 'es']);
    await showAccountLanguage(person('es'));
    expect(formatLocale()).toBe('es');
    expect(formatBytes(1500)).toBe('1,5 KB');
  });
});
