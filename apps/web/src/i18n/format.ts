import { i18n } from '.';
import { LANGUAGES } from './languages';

// Dates, times, numbers and lists. They follow the language of the interface once there is more than one to choose
// from, in the browser's regional form of it (es-MX, en-GB) if it has one; until then, the browser. Arabic has the
// digits 1 2 3 and the Gregorian calendar in every region.
export function formatLocale(): string | undefined {
  if (LANGUAGES.length < 2) return undefined;
  const lng = i18n.language;
  const tag = navigator.languages.find((each) => each.toLowerCase().startsWith(`${lng}-`)) ?? lng;
  return lng === 'ar' ? new Intl.Locale(tag, { numberingSystem: 'latn', calendar: 'gregory' }).toString() : tag;
}

// A value that keeps its own order inside an Arabic sentence, whatever stands beside it: "4.2 KB · 25 ديسمبر", not
// "KB · 25 4.2". The two marks around it (U+2068, U+2069) are invisible. In the left-to-right languages, the value alone.
export const isolate = (value: string): string => (i18n.language === 'ar' ? `\u2068${value}\u2069` : value);

// The same text without the invisible marks, for where it leaves the screen: a file's name, the clipboard.
export const withoutMarks = (text: string): string => text.replace(/[\u200E\u200F\u2068\u2069]/g, '');

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return isolate(new Intl.NumberFormat(formatLocale(), options).format(value));
}

// How long something has run: "23s", "2m 5s".
export function formatElapsed(seconds: number): string {
  const part = (value: number, unit: 'minute' | 'second') =>
    new Intl.NumberFormat(formatLocale(), { style: 'unit', unit, unitDisplay: 'narrow' }).format(value);
  const minutes = Math.floor(seconds / 60);
  return isolate([...(minutes ? [part(minutes, 'minute')] : []), part(seconds % 60, 'second')].join(' '));
}

export function formatDate(iso: string | Date, options: Intl.DateTimeFormatOptions): string {
  return isolate(
    new Intl.DateTimeFormat(formatLocale(), options).format(typeof iso === 'string' ? new Date(iso) : iso),
  );
}

// Two dates as one range, in a time zone: "Nov 19 – Dec 18, 2026".
export function formatDateRange(from: string, to: string, timeZone: string): string {
  return isolate(
    new Intl.DateTimeFormat(formatLocale(), { dateStyle: 'medium', timeZone }).formatRange(
      new Date(from),
      new Date(to),
    ),
  );
}

// "Nora, Omar and Sara".
export function formatList(names: string[]): string {
  return new Intl.ListFormat(formatLocale(), { type: 'conjunction' }).format(names.map(isolate));
}

// "Mon, Wed, Fri": a list with the interface's comma and no "and".
export const commaList = (names: string[]): string => names.map(isolate).join(i18n.t('sidebar.listSeparator'));

// The language an amount is written in: Arabic writes US dollars as English does, "$19.19".
const moneyLocale = (currency: string) => (i18n.language === 'ar' && currency === 'USD' ? 'en' : formatLocale());

// An amount of US dollars; one under a cent, but not none, says so rather than rounding to nothing.
export function formatUsd(amount: string | number): string {
  const value = Number(amount);
  const money = (each: number) =>
    isolate(new Intl.NumberFormat(moneyLocale('USD'), { style: 'currency', currency: 'USD' }).format(each));
  return value > 0 && value < 0.01 ? i18n.t('usage.lessThan', { amount: money(0.01) }) : money(value);
}

// The same amount as a number wherever it stands inside a sentence: "$0.0042".
export const formatUsdPlain = (amount: string | number): string => {
  const small = Number(amount) > 0 && Number(amount) < 0.01;
  return isolate(
    new Intl.NumberFormat(moneyLocale('USD'), {
      style: 'currency',
      currency: 'USD',
      ...(small && { maximumSignificantDigits: 2 }),
    }).format(Number(amount)),
  );
};

// An amount in thousandths of a currency, such as a payment's: "SAR 84.00".
export function formatMoney(thousandths: number, currency: string): string {
  return isolate(
    new Intl.NumberFormat(moneyLocale(currency), { style: 'currency', currency }).format(thousandths / 1000),
  );
}

// How many decimals a currency has: 2 for riyals, 3 for Kuwaiti dinars, none for yen.
export const moneyDecimals = (currency: string): number =>
  new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;

const BYTE_UNITS = ['bytes', 'kilobytes', 'megabytes', 'gigabytes', 'terabytes'] as const;

// A size, in steps of 1000: "512 bytes", "1.5 MB", "12 GB".
export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < BYTE_UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const digits = value >= 10 || unit === 0 ? 0 : 1;
  const shown = new Intl.NumberFormat(formatLocale() ?? 'en', {
    useGrouping: false,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
  return isolate(i18n.t(`units.${BYTE_UNITS[unit] ?? 'bytes'}`, { value: shown }));
}
