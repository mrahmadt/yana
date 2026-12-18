import { looksLikeSecret } from '../memory/secret-like';

// What a file's description, and what is sent to write one, must never hold: stricter than memory's check, since a
// description is shown and searched and its sample goes to the model. Any value after a credential's label (also a
// plain word: "Password: lavender"), and account numbers (an IBAN, an account number, a card-like run of digits).

const LABEL = [
  'pass ?words?',
  'passcodes?',
  'passphrases?',
  'pins?(?: ?(?:codes?|numbers?))?',
  '(?<!(?:postal|zip|area|country|source|qr|bar|post|dress|promo|discount|colou?r|status|error|product|course|tax) )codes?',
  'keys?',
  'tokens?',
  'secrets?',
  'cvv2?',
  'cvc2?',
  'كلم[ةه] (?:ال)?(?:سر|مرور)',
  '(?:ال)?رقم (?:ال)?سري',
  '(?:ال)?رمز(?: [\\p{L}]+)?',
].join('|');
const VALUE = String.raw`["'“‘«]?[^\s"'”’»,;]{3,}`;
// The label, at most a short "for/of/on …" qualifier, a separator, then a value of any shape.
const LABELLED = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${LABEL})(?![\\p{L}\\p{N}])(?:\\s+(?:for|of|to|on|في|ل|على)\\s+[^:=：\\n]{1,30}?)?\\s*(?:[:=：]|\\bis\\b|\\bwas\\b|هو|هي)\\s*${VALUE}`,
  'iu',
);
// The label and straight after it a value with a digit, as in "PIN 1234" or "code 4471".
const BARE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${LABEL})\\s+["'“‘«]?[^\\s"'”’»,;]*\\d[^\\s"'”’»,;]*`, 'iu');
const IBAN = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/;
const ACCOUNT = /(?:account (?:number|no\.?|#)|acct\.? ?(?:no\.?|#)?|رقم (?:ال)?حساب)[^\d\n]{0,20}\d[\d -]{4,}/iu;
// Thirteen to nineteen digits in a row, spaces or dashes between them allowed: a card's number.
const CARD = /(?<![\d])(?:\d[ -]?){12,18}\d(?![\d])/;

export function describeSecret(text: string): boolean {
  // Arabic-Indic and Persian digits read as 0–9, so that every number pattern sees them.
  const plain = text
    .normalize('NFKC')
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x660))
    .replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x6f0));
  return (
    LABELLED.test(plain) ||
    BARE.test(plain) ||
    IBAN.test(plain) ||
    ACCOUNT.test(plain) ||
    CARD.test(plain) ||
    looksLikeSecret(plain)
  );
}
