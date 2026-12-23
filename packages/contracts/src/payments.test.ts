import { expect, it } from 'vitest';
import { PayLimitSchema, parseAmount } from './payments';

it.each([
  ['500', 2, 500_000],
  ['1,500', 2, 1_500_000],
  ['1,234,567.5', 2, 1_234_567_500],
  ['٦٥٫٥', 2, 65_500],
  ['12.345', 3, 12_345],
  ['12.345', 2, null],
  ['12,5', 2, null],
  ['-5', 2, null],
  ['', 2, null],
])('reads the amount %s with %i decimals', (text, decimals, wanted) => {
  expect(parseAmount(text, decimals)).toBe(wanted);
});

it('a limit needs an amount', () => {
  const limit = { currency: 'SAR', period: 'week', total: null, each: null };
  expect(PayLimitSchema.safeParse(limit).success).toBe(false);
  expect(PayLimitSchema.safeParse({ ...limit, each: 1000 }).success).toBe(true);
  expect(PayLimitSchema.safeParse({ ...limit, each: 0 }).success).toBe(false);
});
