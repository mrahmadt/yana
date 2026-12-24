import { i18n } from '.';

// Dates, times and numbers. For now they keep the browser's own language, as before; when a language can be chosen,
// this is the one place that switches them to it.
const locale: string | undefined = undefined;

export function formatNumber(value: number): string {
  return new Intl.NumberFormat(locale).format(value);
}

export function formatDate(iso: string | Date, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(locale, options).format(typeof iso === 'string' ? new Date(iso) : iso);
}

// Two dates as one range, in a time zone: "Nov 19 – Dec 18, 2026".
export function formatDateRange(from: string, to: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone }).formatRange(new Date(from), new Date(to));
}

// "Nora, Omar and Sara".
export function formatList(names: string[]): string {
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(names);
}

// An amount of US dollars; one under a cent, but not none, says so rather than rounding to nothing.
export function formatUsd(amount: string | number): string {
  const value = Number(amount);
  const money = (each: number) => new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' }).format(each);
  return value > 0 && value < 0.01 ? i18n.t('usage.lessThan', { amount: money(0.01) }) : money(value);
}

// The same amount as a number wherever it stands inside a sentence: "$0.0042".
export const formatUsdPlain = (amount: string | number): string => {
  const small = Number(amount) > 0 && Number(amount) < 0.01;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    ...(small && { maximumSignificantDigits: 2 }),
  }).format(Number(amount));
};

// An amount in thousandths of a currency, such as a payment's: "SAR 84.00".
export function formatMoney(thousandths: number, currency: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(thousandths / 1000);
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
  const shown = value >= 10 || unit === 0 ? String(Math.round(value)) : value.toFixed(1);
  return i18n.t(`units.${BYTE_UNITS[unit] ?? 'bytes'}`, { value: shown });
}
