import { problem } from '@app/text';
import { z } from 'zod';

// Payments that assistants made with a press the person allowed, and a space's limits on them. Amounts are in
// thousandths of the currency, so that dinars and rials with three decimals fit.

// The US dollar, then by code: the form lists them in this order.
export const PAY_CURRENCIES = [
  'USD',
  'AED',
  'AUD',
  'BHD',
  'BRL',
  'CAD',
  'CHF',
  'CNY',
  'DKK',
  'DZD',
  'EGP',
  'EUR',
  'GBP',
  'HKD',
  'IDR',
  'ILS',
  'INR',
  'JOD',
  'JPY',
  'KRW',
  'KWD',
  'MAD',
  'MXN',
  'MYR',
  'NOK',
  'NZD',
  'OMR',
  'PKR',
  'PLN',
  'QAR',
  'SAR',
  'SEK',
  'SGD',
  'THB',
  'TND',
  'TRY',
  'ZAR',
] as const;
export const PAY_PERIODS = ['day', 'week', 'month'] as const;
export type PayPeriod = (typeof PAY_PERIODS)[number];
// How many payments the list keeps.
export const PAYMENTS_SHOWN = 50;

const amount = z.number().int().positive().max(1_000_000_000_000).nullable();
export const PayLimitSchema = z
  .object({
    currency: z.enum(PAY_CURRENCIES),
    // The most for one day, week or month, all payments together.
    total: amount,
    period: z.enum(PAY_PERIODS),
    // The most for one purchase.
    each: amount,
  })
  .refine((limit) => limit.total !== null || limit.each !== null, {
    message: problem('validation.setAmount'),
    path: ['total'],
  });
export type PayLimit = z.output<typeof PayLimitSchema>;

export type VaultPayment = {
  id: string;
  site: string;
  // The assistant's name, or null when it was deleted.
  assistant: string | null;
  // The total as the page showed it, or null when Yana could not read one.
  shown: string | null;
  amount: number | null;
  currency: string | null;
  at: string;
};
export type VaultPayments = {
  // `used`: what this period's payments come to, in the limit's currency; `resets`: the day the next period starts.
  limit: (PayLimit & { used: number; resets: string }) | null;
  payments: VaultPayment[];
};

// An amount as a person types it ("1,500", "٦٥٫٥"), in thousandths; null when it is not one with at most `decimals`.
export function parseAmount(text: string, decimals: number): number | null {
  const plain = text
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x6f0))
    .replace(/٫/g, '.')
    .replace(/٬/g, ',')
    .replace(/\s/g, '')
    .replace(/,(?=\d{3}(?!\d))/g, '');
  const found = /^(\d{1,9})(?:\.(\d{1,3}))?$/.exec(plain);
  if (!found || (found[2]?.length ?? 0) > decimals) return null;
  return Number(found[1]) * 1000 + Number((found[2] ?? '').padEnd(3, '0'));
}
