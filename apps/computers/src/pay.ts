import type { Duplex } from 'node:stream';
import { connect, FOCUSED, MAX_FRAMES, type Remote } from './secret';

// Whether a press pays, and how much: the page gives facts about the control and its text, and the decision is made here,
// out of the page's reach. It guards against mistakes and misleading pages; an assistant with its own scripts can still
// pay without a press.

export type PressFacts = {
  url: string;
  // The control's words, as a person sees or hears them.
  name: string;
  // Whether the press sends the form around it, and whether that form has card boxes (outside one: whether the page has some in no form).
  sends: boolean;
  cardForm: boolean;
  // The visible text of the control's page, a line for each line; `outer`: of the page around it, when it is in a frame.
  text: string;
  outer?: string;
};
// How the control would be pressed: a key reaches the element with the focus, Enter in a form its first button.
export type PressBy = 'click' | 'enter' | 'space';
// `thousandths`: the amount in thousandths, so that dinars fit. `currency`: an ISO code, or null for a sign that Yana does not know.
export type Money = { shown: string; thousandths: number; currency: string | null };
export type Payment = { url: string; button: string; total: Money | null };

const CURRENCIES: [RegExp, string][] = [
  [/^(?:SAR|SR|S\.R\.?|ر\.?\s?س\.?|﷼|\u20c1|ريال(?: سعودي)?)$/i, 'SAR'],
  [/^(?:AED|Dhs?|د\.?\s?إ\.?|درهم(?: إماراتي)?)$/i, 'AED'],
  [/^(?:KWD|KD|د\.?\s?ك\.?|دينار كويتي)$/i, 'KWD'],
  [/^(?:BHD|BD|د\.?\s?ب\.?|دينار بحريني)$/i, 'BHD'],
  [/^(?:QAR|QR|ر\.?\s?ق\.?|ريال قطري)$/i, 'QAR'],
  [/^(?:OMR|ر\.?\s?ع\.?|ريال عماني)$/i, 'OMR'],
  [/^(?:EGP|E£|ج\.?\s?م\.?|جنيه(?: مصري)?)$/i, 'EGP'],
  [/^(?:JOD|JD|د\.?\s?أ\.?)$/i, 'JOD'],
  [/^(?:CA\$|C\$|CAD)$/i, 'CAD'],
  [/^(?:A\$|AU\$|AUD)$/i, 'AUD'],
  [/^HK\$$/i, 'HKD'],
  [/^S\$$/i, 'SGD'],
  [/^NZ\$$/i, 'NZD'],
  [/^R\$$/i, 'BRL'],
  [/^MX\$$/i, 'MXN'],
  [/^(?:\$|US\$|USD|دولار(?: أمريكي)?)$/i, 'USD'],
  [/^(?:€|EUR|يورو)$/i, 'EUR'],
  [/^(?:£|GBP)$/i, 'GBP'],
  [/^(?:₹|INR|Rs\.?)$/i, 'INR'],
  [/^(?:₺|TRY|TL)$/i, 'TRY'],
  [/^(?:JPY|JP¥)$/i, 'JPY'],
  [/^(?:CNY|CN¥|RMB)$/i, 'CNY'],
  [/^(?:CHF)$/i, 'CHF'],
  [/^(?:SEK|NOK|DKK|PLN|SGD|HKD|NZD|MYR|IDR|THB|PKR|MAD|TND|DZD|ZAR|BRL|MXN|KRW|ILS)$/i, ''],
];
const SIGN =
  '(?:US\\$|CA\\$|AU\\$|C\\$|A\\$|E£|JP¥|CN¥|[$€£¥₹₺₪₩₽﷼\\u20c1]|(?<![A-Za-z])(?:HK\\$|S\\$|NZ\\$|R\\$|MX\\$|SAR|SR|S\\.R\\.?|AED|Dhs?|KWD|KD|BHD|BD|QAR|QR|OMR|EGP|JOD|JD|USD|EUR|GBP|CAD|AUD|INR|Rs\\.?|TRY|TL|JPY|CNY|RMB|CHF|SEK|NOK|DKK|PLN|SGD|HKD|NZD|MYR|IDR|THB|PKR|MAD|TND|DZD|ZAR|BRL|MXN|KRW|ILS)(?![A-Za-z])|(?:ر|د|ج)\\.\\s?(?:س|إ|ك|ب|ق|ع|م|أ)\\.?|ريال(?: سعودي| قطري| عماني)?|درهم(?: إماراتي)?|دينار (?:كويتي|بحريني)|جنيه(?: مصري)?|دولار(?: أمريكي)?|يورو)';
const NUMBER = "\\d[\\d.,'٫٬\\u00a0\\u202f]*(?: \\d{3})*(?:[.,٫]\\d{1,3})?";
const MONEY = new RegExp(`(${SIGN})\\s?(${NUMBER})|(${NUMBER})\\s?(${SIGN})`, 'gi');

// Arabic and Persian digits as 0 to 9, and no direction marks.
const plain = (text: string) =>
  text
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x6f0))
    .replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, '');

// Arabic as people really spell it: the same letter for an alef with or without its hamza, a final ya and a ta marbuta,
// and no vowel marks. Only for words, never for a currency: د.أ and د.إ are two of them.
const fold = (text: string) =>
  text
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[\u064b-\u0652\u0640]/g, '');
const folded = (pattern: RegExp) => new RegExp(fold(pattern.source), pattern.flags);

// The number in thousandths: the last separator is a decimal point unless exactly three digits follow it and it is not
// the only kind of a three-decimal currency.
function thousandths(text: string, currency: string | null): number | null {
  const number = text
    .replace(/[\s\u00a0\u202f']/g, '')
    .replace(/٫/g, '.')
    .replace(/٬/g, ',')
    .replace(/[.,]+$/, '');
  const at = Math.max(number.lastIndexOf('.'), number.lastIndexOf(','));
  let whole = number;
  let part = '';
  if (at >= 0) {
    const after = number.slice(at + 1);
    const both = number.includes('.') && number.includes(',');
    const repeated = number.split(number[at] as string).length > 2;
    const threeDecimals = ['KWD', 'BHD', 'OMR', 'JOD', 'TND'].includes(currency ?? '') && number[at] === '.';
    if (!repeated && (after.length !== 3 || both || threeDecimals)) {
      whole = number.slice(0, at);
      part = after;
    }
  }
  const value = Number(whole.replace(/[.,]/g, '')) * 1000 + Number(part.padEnd(3, '0').slice(0, 3) || 0);
  return Number.isSafeInteger(value) ? value : null;
}

export function moneyIn(text: string): Money[] {
  const found: Money[] = [];
  for (const match of plain(text).matchAll(MONEY)) {
    const sign = (match[1] ?? match[4] ?? '').trim();
    const known = CURRENCIES.find(([pattern]) => pattern.test(sign));
    const currency = known ? known[1] || sign.toUpperCase() : null;
    const value = thousandths(match[2] ?? match[3] ?? '', currency);
    if (value !== null) found.push({ shown: match[0].trim(), thousandths: value, currency });
  }
  return found;
}

// Labels of the amount to pay, the surest first. A line such as "Subtotal" or "Total savings" is none of them.
const TOTALS = [
  /(?:total|amount|balance) due|due (?:today|now)|(?:order|grand|purchase|payment) total|total (?:to pay|payable|amount|price|cost)|amount to pay|you(?:['’]ll)? pay|المبلغ (?:المستحق|الإجمالي|المطلوب)|إجمالي (?:الطلب|المبلغ|السعر|الدفع)|الإجمالي (?:الكلي|النهائي|المستحق)|المجموع (?:الكلي|النهائي)/i,
  /^(?:total|الإجمالي|المجموع|المبلغ)(?![\p{L}])/iu,
  /(?<![\p{L}-])total(?![\p{L}])|الإجمالي|المجموع|المبلغ/iu,
].map(folded);
const NOT_TOTAL = folded(
  /sub[\s-]?total|items? total|total (?:savings?|saved|discount|tax|vat|items?|weight|before)|savings|الفرعي|قبل الضريبة|إجمالي (?:الضريبة|الخصم)|التوفير/i,
);

// The amount to pay as the page shows it: in the button's own words, else beside the surest label. Two different
// amounts under equally sure labels are no answer.
export function totalOf(facts: Pick<PressFacts, 'name' | 'text'>): Money | null {
  const own = moneyIn(facts.name);
  if (own.length === 1) return own[0] ?? null;
  const lines = plain(facts.text)
    .split(/[\n\t]+/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const label of TOTALS) {
    const found: Money[] = [];
    lines.forEach((line, index) => {
      const said = fold(line);
      if (line.length > 120 || !label.test(said) || NOT_TOTAL.test(said)) return;
      // From the label on: folding drops marks only, so the place holds or lies a little before the label.
      const after = line.slice(said.search(label));
      // On the label's line, or on the next two, up to another label.
      let here = moneyIn(after);
      for (let next = 1; !here.length && next <= 2; next++) {
        const below = lines[index + next];
        // An amount of its own, or words such as "incl. VAT" before it: a line with a label of its own is another row.
        if (!below || below.length > 40 || TOTALS.some((one) => one.test(fold(below))) || NOT_TOTAL.test(fold(below)))
          break;
        here = moneyIn(below);
      }
      const last = here.at(-1);
      if (last) found.push(last);
    });
    const different = new Set(found.map((one) => `${one.thousandths} ${one.currency}`));
    if (different.size === 1) return found[0] ?? null;
    if (different.size > 1) return null;
  }
  return null;
}

// Words of a press that pays by itself.
const PAYS = folded(
  /^pay$|\bpay(?: now| with| by| using| securely| and\b| &|\s?[^a-z\s]*\d|\s+(?:US|CA|AU)?[$€£])|\b(?:and|&) pay\b|\bpay\s*(?:SAR|AED|USD|EUR|GBP)|\bplace (?:your |my |the )?order|\b(?:complete|submit|confirm|finish|finalize) (?:your |my |the )?(?:order|purchase|payment|checkout)|\bbuy (?:it )?now|\b(?:make|send|authori[sz]e) (?:a |the )?payment|^(?:purchase|checkout and pay)$|\bone[- ]?click (?:buy|order)|ادفع|(?:تأكيد|أكد|إتمام|أتم|تنفيذ|أكمل|إكمال|إنهاء) (?:عملية )?(?:الدفع|الطلب|الشراء)|إرسال الطلب|اشتري? الآن|اطلب الآن|شراء الآن|دفع الآن|^دفع$/i,
);
// "Pay" and an amount with any sign or code that Yana reads, such as "Pay HK$500".
const PAYS_AMOUNT = new RegExp(`\\bpay\\s+${SIGN}\\s?\\d`, 'i');
// Words that pay only when an amount is shown.
const MAY_PAY = folded(
  /\b(?:subscribe|donate|book(?: now)?|reserve|start (?:my |your )?(?:subscription|membership|plan)|upgrade|renew|top ?up|tip|give)\b|اشترك|تبرع|احجز|حجز الآن|تجديد|شحن الرصيد/i,
);
// Words that end an order, on a page that shows its total.
const ENDS = folded(/^(?:finish|confirm|submit|complete|تأكيد|إتمام|إنهاء|إتمام العملية|موافق)$/i);
// The longest words of a button that pays; a longer one is a whole card of a list.
const BUTTON_MAX = 80;
// A step on the way, or a choice, that does not pay yet.
const ON_THE_WAY = folded(
  /\b(?:proceed|continue|go|back|return|next) (?:to|with)\b|\bpay(?:ment)? (?:methods?|options?|later|details|information)\b|\bhow to pay\b|\b(?:add|edit|change|remove|cancel|view|learn)\b|(?:المتابعة|متابعة|الانتقال|العودة|الرجوع) (?:إلى|ل)|(?:طرق|طريقة|وسائل|خيارات) الدفع|إلغاء|إضافة|تعديل/i,
);
// What a button beside card boxes may do without paying.
const BESIDE_CARD = folded(
  /\b(?:apply|show|hide|help|close|back|clear|scan|coupon|promo|gift)\b|تطبيق|رجوع|إغلاق|قسيمة|مساعدة/i,
);

// The payment that a press makes, or null when it makes none that Yana can tell.
export function paymentOf(facts: PressFacts): Payment | null {
  const name = plain(facts.name).replace(/\s+/g, ' ').trim();
  const total = totalOf(facts) ?? (facts.outer ? totalOf({ name: '', text: facts.outer }) : null);
  const said = fold(name);
  const onTheWay = ON_THE_WAY.test(said) && !/\b(?:and|&) pay\b/i.test(said);
  const short = name.length <= BUTTON_MAX && !onTheWay;
  const pays =
    (short && (PAYS.test(said) || PAYS_AMOUNT.test(name))) ||
    (short && (MAY_PAY.test(said) || ENDS.test(said)) && total !== null) ||
    (facts.cardForm && facts.sends && !onTheWay && !BESIDE_CARD.test(said));
  return pays ? { url: facts.url, button: name.slice(0, 120), total } : null;
}

// Whether the press on the page is the one that the person allowed: the same page, button and total.
export function samePayment(one: Payment, other: Payment): boolean {
  const at = (url: string) => {
    const parsed = URL.parse(url);
    return parsed ? parsed.origin + parsed.pathname : url;
  };
  return (
    at(one.url) === at(other.url) &&
    one.button === other.button &&
    one.total?.thousandths === other.total?.thousandths &&
    one.total?.currency === other.total?.currency
  );
}

// Runs in the page, on the control: the facts above, or null for a key that only types.
export const PRESS_FACTS = `function (by) {
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const PRESSED = ['submit', 'image', 'button', 'reset'];
  let button = this.closest('button, a, input, summary, [role=button], [role=link], [role=menuitem]') || this;
  let entered = false;
  const box = this.isContentEditable || this.tagName === 'TEXTAREA' || this.tagName === 'SELECT' ||
    (this.tagName === 'INPUT' && !PRESSED.includes(this.type));
  if (by && by !== 'click' && box) {
    if (by !== 'enter' || this.tagName !== 'INPUT' || ['checkbox', 'radio'].includes(this.type)) return null;
    entered = true;
    button = Array.from(this.form ? this.form.elements : []).find((el) => ['submit', 'image'].includes(el.type)) || this;
  }
  const labelled = (button.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean)
    .map((id) => button.getRootNode().getElementById?.(id)?.textContent || '').join(' ');
  const words = button === this && entered ? [] : [button.innerText, labelled, button.getAttribute('aria-label'),
    button.tagName === 'INPUT' && ['submit', 'button', 'image'].includes(button.type) ? button.value || button.alt || 'Submit' : '',
    button.title].map((one) => (one || '').replace(/\\s+/g, ' ').trim()).filter(Boolean);
  const name = words.filter((one, at) => !words.slice(0, at).some((other) => other.includes(one))).join(' · ');
  const CARD = 'input[autocomplete~="cc-number"], input[autocomplete~="cc-csc"], input[name*="cardnumber" i], input[id*="cardnumber" i], input[name*="card_number" i], input[id*="card-number" i]';
  const FRAMES = /(^|\\.)(js\\.stripe\\.com|assets\\.braintreegateway\\.com|checkout\\.pci\\.shopifyinc\\.com|adyen\\.com|checkout\\.com|squarecdn\\.com|tap\\.company)$/;
  const form = button.form || button.closest('form');
  // Outside a form, only the card boxes that are in none count: another form has its own button.
  const mine = (el) => Boolean(form) || !el.closest('form');
  const cardIn = (root) =>
    [...root.querySelectorAll(CARD)].some((el) => mine(el) && shown(el)) ||
    [...root.querySelectorAll('iframe')].some((frame) => {
      const box = frame.getBoundingClientRect();
      try { return mine(frame) && box.width > 40 && box.height > 10 && shown(frame) && FRAMES.test(new URL(frame.src).hostname); } catch { return false; }
    });
  const type = String(button.type || '').toLowerCase();
  const isButton = button.tagName === 'BUTTON' || button.getAttribute('role') === 'button' || (button.tagName === 'INPUT' && ['submit', 'image', 'button'].includes(type));
  return {
    url: location.href,
    name: name.slice(0, 300),
    sends: entered || (form ? isButton && (type === 'submit' || type === 'image') : isButton),
    cardForm: cardIn(form || document),
    text: (document.body?.innerText || '').slice(0, 200000),
  };
}`;

// Reads the element that has the focus in the tab `targetId`, following the focus into frames, in a script world that
// the page cannot see or change. Null when the press would only type.
export async function pressFacts(
  open: () => Promise<Duplex>,
  targetId: string,
  by: PressBy,
  timeoutMs = 10_000,
): Promise<PressFacts | null> {
  const tunnel = await open();
  let tab: Awaited<ReturnType<typeof connect>>;
  try {
    tab = await connect(tunnel, targetId, timeoutMs);
  } catch (error) {
    tunnel.destroy();
    throw error;
  }
  try {
    const { call, sessions } = tab;
    const { frameTree } = await call<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree');
    let frameId = frameTree.frame.id;
    let sessionId: string | undefined;
    let top: { url: string; text: string } | null = null;
    for (let depth = 0; depth <= MAX_FRAMES; depth++) {
      const { executionContextId: contextId } = await call<{ executionContextId: number }>(
        'Page.createIsolatedWorld',
        { frameId, worldName: 'yana-vault' },
        sessionId,
      );
      const focused = await call<Remote>('Runtime.evaluate', { expression: FOCUSED, contextId }, sessionId);
      const objectId = focused.result.objectId;
      if (!objectId) return null;
      const { node } = await call<{ node: { nodeName: string; frameId?: string } }>(
        'DOM.describeNode',
        { objectId },
        sessionId,
      );
      const inFrame = (node.nodeName === 'IFRAME' || node.nodeName === 'FRAME') && node.frameId;
      if (inFrame) {
        if (!top) {
          const page = await call<Remote>(
            'Runtime.evaluate',
            {
              expression: "({ url: location.href, text: (document.body?.innerText || '').slice(0, 200000) })",
              contextId,
              returnByValue: true,
            },
            sessionId,
          );
          top = page.result.value as { url: string; text: string };
        }
        frameId = inFrame;
        sessionId = sessions.get(frameId) ?? sessionId;
        continue;
      }
      const read = await call<Remote>(
        'Runtime.callFunctionOn',
        { objectId, functionDeclaration: PRESS_FACTS, arguments: [{ value: by }], returnByValue: true },
        sessionId,
      );
      if (read.exceptionDetails) throw new Error('The control could not be read');
      const facts = (read.result.value ?? null) as PressFacts | null;
      // The card names the page's own address, and the page around a frame may show the total.
      return facts && top ? { ...facts, url: top.url, outer: top.text } : facts;
    }
    return null;
  } finally {
    tab.close();
    tunnel.destroy();
  }
}
