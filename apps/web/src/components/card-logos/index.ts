import type { CardBrand } from '@app/contracts';
import amex from './amex.svg?inline';
import diners from './diners.svg?inline';
import discover from './discover.svg?inline';
import jcb from './jcb.svg?inline';
import mastercard from './mastercard.svg?inline';
import unionpay from './unionpay.svg?inline';
import visa from './visa.svg?inline';

// The logos of payment cards, from https://github.com/aaronfagan/svg-credit-card-payment-icons (commit 6dd023a, the
// `logo` set, Apache-2.0, LICENSE.txt), cropped to the drawing and given a title. They are the card companies'
// trademarks: only for a card of that type.
export const CARD_LOGOS: Record<Exclude<CardBrand, 'other'>, string> = {
  visa,
  mastercard,
  amex,
  discover,
  diners,
  jcb,
  unionpay,
};
