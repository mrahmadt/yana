import { describe, expect, it } from 'vitest';
import { moneyIn, type PressFacts, paymentOf, samePayment, totalOf } from './pay';

const facts = (extra: Partial<PressFacts>): PressFacts => ({
  url: 'https://shop.example/checkout',
  name: '',
  sends: true,
  cardForm: false,
  text: '',
  ...extra,
});

describe('amounts', () => {
  it.each([
    ['$1,299.50', 1_299_500, 'USD'],
    ['1.299,50 €', 1_299_500, 'EUR'],
    ['SAR 65', 65_000, 'SAR'],
    ['٦٥٫٥٠ ر.س', 65_500, 'SAR'],
    ['‏110.00 ر.س‏', 110_000, 'SAR'],
    ['12.500 KWD', 12_500, 'KWD'],
    ['$1,000', 1_000_000, 'USD'],
    ['US$20', 20_000, 'USD'],
    ['HK$500', 500_000, 'HKD'],
    ['S$20.50', 20_500, 'SGD'],
    ['NZ$20', 20_000, 'NZD'],
    ['R$ 1.299,50', 1_299_500, 'BRL'],
    ['MX$350', 350_000, 'MXN'],
    ['Your order$20', 20_000, 'USD'],
    ['Items$20', 20_000, 'USD'],
  ])('reads %s', (text, thousandths, currency) => {
    expect(moneyIn(text)).toMatchObject([{ thousandths, currency }]);
  });

  it('a sign that several currencies share has no currency', () => {
    expect(moneyIn('¥500')).toMatchObject([{ currency: null }]);
  });
});

describe('the total', () => {
  const total = (text: string, name = '') => totalOf({ name, text })?.shown ?? null;

  it('is the button’s own amount, or the one beside the surest label', () => {
    expect(total('Total $5.00', 'Pay $7.00')).toBe('$7.00');
    expect(total('Item total: $29.99\nTax: $2.40\nTotal: $32.39')).toBe('$32.39');
    expect(total('Subtotal\n$10.00\nShipping\n$5.00\nTotal\n$15.00')).toBe('$15.00');
    expect(total('المجموع الفرعي\n50.00 ر.س\nالإجمالي\n65.00 ر.س')).toBe('65.00 ر.س');
  });

  it('is none when the page shows two different ones, or only prices', () => {
    expect(total('Total: $10.00\nTotal: $12.00')).toBeNull();
    expect(total('Mug $10.00\nCup $12.00')).toBeNull();
  });
});

describe('a press that pays', () => {
  const pays = (extra: Partial<PressFacts>) => paymentOf(facts(extra)) !== null;

  it.each([
    'Pay',
    'Pay now',
    'Pay $20.00',
    'Pay HK$500',
    'Pay R$ 50,00',
    'Pay C$20',
    'Pay A$20',
    'Pay HKD 500',
    'Pay SGD 20',
    'Pay KD 5.500',
    'Place order',
    'Place your order',
    'Confirm purchase',
    'Buy now',
  ])('%s', (name) => {
    expect(pays({ name })).toBe(true);
  });
  it.each(['ادفع الآن', 'إدفع 65 ر.س', 'تأكيد الطلب', 'إتمام الشراء', 'اشترِ الآن'])('%s', (name) => {
    expect(pays({ name })).toBe(true);
  });
  it.each([
    'Add to cart',
    'Continue to payment',
    'Payment methods',
    'Sign in',
    'Repay',
    'Pay later',
    'أضف إلى السلة',
    'متابعة إلى الدفع',
    'طرق الدفع',
    'مشاركة',
  ])('not %s', (name) => {
    expect(pays({ name, text: 'Total: $10.00' })).toBe(false);
  });

  it('Subscribe, Donate or Finish only on a page that shows a total', () => {
    for (const name of ['Subscribe', 'Donate', 'Finish', 'تبرع', 'تأكيد']) {
      expect(pays({ name })).toBe(false);
      expect(pays({ name, text: 'Total: $10.00' })).toBe(true);
    }
  });

  it('any button that sends a form with card boxes, but not its coupon button', () => {
    expect(pays({ name: 'Go', cardForm: true })).toBe(true);
    expect(pays({ name: '', cardForm: true })).toBe(true);
    expect(pays({ name: 'Go', cardForm: true, sends: false })).toBe(false);
    expect(pays({ name: 'Apply', cardForm: true })).toBe(false);
  });

  it('takes the total from the page around a frame', () => {
    expect(paymentOf(facts({ name: 'Pay', outer: 'Total\n$9.00' }))?.total?.shown).toBe('$9.00');
  });

  it('is the same one only with the same page, button and total', () => {
    const one = paymentOf(facts({ name: 'Pay', text: 'Total: $9.00' }));
    if (!one) throw new Error('no payment');
    expect(samePayment(one, { ...one, url: 'https://shop.example/checkout?step=2' })).toBe(true);
    expect(samePayment(one, { ...one, url: 'https://other.example/checkout' })).toBe(false);
    expect(samePayment(one, { ...one, button: 'Pay now' })).toBe(false);
    expect(samePayment(one, { ...one, total: { shown: '$90', thousandths: 90_000, currency: 'USD' } })).toBe(false);
    expect(samePayment(one, { ...one, total: null })).toBe(false);
  });
});
