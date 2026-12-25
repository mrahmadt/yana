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

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(formatLocale(), options).format(value);
}

export function formatDate(iso: string | Date, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(formatLocale(), options).format(typeof iso === 'string' ? new Date(iso) : iso);
}

// Two dates as one range, in a time zone: "Nov 19 – Dec 18, 2026".
export function formatDateRange(from: string, to: string, timeZone: string): string {
  return new Intl.DateTimeFormat(formatLocale(), { dateStyle: 'medium', timeZone }).formatRange(
    new Date(from),
    new Date(to),
  );
}

// "Nora, Omar and Sara".
export function formatList(names: string[]): string {
  return new Intl.ListFormat(formatLocale(), { type: 'conjunction' }).format(names);
}

// An amount of US dollars; one under a cent, but not none, says so rather than rounding to nothing.
export function formatUsd(amount: string | number): string {
  const value = Number(amount);
  const money = (each: number) =>
    new Intl.NumberFormat(formatLocale(), { style: 'currency', currency: 'USD' }).format(each);
  return value > 0 && value < 0.01 ? i18n.t('usage.lessThan', { amount: money(0.01) }) : money(value);
}

// The same amount as a number wherever it stands inside a sentence: "$0.0042".
export const formatUsdPlain = (amount: string | number): string => {
  const small = Number(amount) > 0 && Number(amount) < 0.01;
  return new Intl.NumberFormat(formatLocale(), {
    style: 'currency',
    currency: 'USD',
    ...(small && { maximumSignificantDigits: 2 }),
  }).format(Number(amount));
};

// An amount in thousandths of a currency, such as a payment's: "SAR 84.00".
export function formatMoney(thousandths: number, currency: string): string {
  return new Intl.NumberFormat(formatLocale(), { style: 'currency', currency }).format(thousandths / 1000);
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
  return i18n.t(`units.${BYTE_UNITS[unit] ?? 'bytes'}`, { value: shown });
}
