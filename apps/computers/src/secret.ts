// Typing a value of the vault into the field that has the focus in the computer's Chrome. It runs here, in the
// computer service, and reaches Chrome through a tunnel to its debugging port: the assistant has sudo in its computer
// and could change a helper there. The checks and the typing are one step, in a script world of the field's own frame
// that the page cannot see or change. The value goes to Chrome only: no command line, no file, no log.
import type { Duplex } from 'node:stream';
import WebSocket from 'ws';

export type SecretFill = {
  value: string;
  // The addresses where the value may be typed: the login's site and its other addresses.
  sites: string[];
  // A hidden value goes only into a password box; a visible one into a text, email or phone box, or a dropdown.
  hidden: boolean;
  // A one-time code: goes into any text, number, phone or password box, or one character into each box of a group.
  code?: boolean;
  // A code that the person typed for this page: the page itself must be on the sites, and the box may also be in a frame
  // of any site, as a bank's check of a payment is.
  inFrames?: boolean;
  // A saved login with a site without HTTPS, a device on the person's network: it may be typed on exactly that site.
  http?: boolean;
  // A detail of a payment card: the page itself must be on the sites, and the box may also be in a frame of a payment
  // company. The expiry comes as MM/YY, the month as MM and the year as YYYY; the box gets it as it wants it.
  card?: CardDetail;
  // A detail of an identity document. With `date`, the value is a day as YYYY-MM-DD, typed in that form.
  document?: { date?: DateFormat };
};
export const DATE_FORMATS = [
  'DD/MM/YYYY',
  'MM/DD/YYYY',
  'YYYY/MM/DD',
  'DD-MM-YYYY',
  'MM-DD-YYYY',
  'YYYY-MM-DD',
  'DD.MM.YYYY',
  'DD MMM YYYY',
  'DD',
  'MM',
  'YYYY',
] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function dateText(iso: string, format: DateFormat): string {
  const [year = '', month = '', day = ''] = iso.split('-');
  return format
    .replace('YYYY', year)
    .replace('MMM', MONTHS[Number(month) - 1] ?? '')
    .replace('MM', month)
    .replace('DD', day);
}
export const CARD_DETAILS = ['number', 'expiry', 'month', 'year', 'cvc', 'name', 'postal_code'] as const;
export type CardDetail = (typeof CARD_DETAILS)[number];
// The companies whose frames hold the card boxes of other sites: a frame on one of these, or on a host under it.
const PAYMENT_FRAMES = [
  'https://js.stripe.com',
  'https://assets.braintreegateway.com',
  'https://checkout.pci.shopifyinc.com',
  'https://adyen.com',
  'https://checkout.com',
  'https://squarecdn.com',
  'https://tap.company',
];
export type SecretResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'https' | 'site' | 'focus' | 'kind' | 'locked' | 'notKept' | 'option' | 'depth' | 'short' | 'page';
      host?: string;
    };

// How deep the field's frame may be.
export const MAX_FRAMES = 4;

// What runs in the page is kept as JavaScript text, sent to Chrome as it is.

// Whether a page at `url` is on one of the sites: the same host, or a host under it (a leading "www." of the saved
// address does not count), with the same scheme and port.
const ON_SITE = `function (url, sites) {
  let page;
  try { page = new URL(url); } catch { return false; }
  for (const site of sites) {
    let saved;
    try { saved = new URL(site); } catch { continue; }
    if (saved.protocol !== page.protocol || saved.port !== page.port) continue;
    if (page.hostname === saved.hostname) return true;
    // Without HTTPS, or for a name without a dot (a device's, or a whole top-level domain), only the host itself.
    if (page.protocol === 'http:' || !saved.hostname.includes('.')) continue;
    const host = saved.hostname.replace(/^www\\./, '');
    if (page.hostname === host || page.hostname.endsWith('.' + host)) return true;
  }
  return false;
}`;
export const onSite = new Function(`return ${ON_SITE}`)() as (url: string, sites: string[]) => boolean;

// Whether the document is on HTTPS; with `http`, a page on the computer itself may go without. With `site`, any may: the
// caller also checks that it is on the login's own site.
const SECURE = `function (http, site) {
  return location.protocol === 'https:' || (site && location.protocol === 'http:') ||
    (http && location.protocol === 'http:' && (location.hostname === '127.0.0.1' || location.hostname === 'localhost'));
}`;

// The focused element of a document, through open shadow roots.
export const FOCUSED = `(() => {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  return el;
})()`;

// Types a one-time code. A site with a box for each character shows as many boxes as the code is long: each gets its
// own, with a pause between them, because a page may handle one before it can take the next. A filled box is drawn as
// dots, so that a picture of the screen does not show the code.
const FILL_CODE = `async function (value, events) {
  const takes = (el) =>
    el.tagName === 'INPUT' && ['text', 'tel', 'number', 'password'].includes(String(el.type).toLowerCase());
  if (!takes(this)) return { ok: false, reason: 'kind' };
  if (this.readOnly || this.disabled) return { ok: false, reason: 'locked' };
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const put = (el, text) => {
    el.style.setProperty('-webkit-text-security', 'disc', 'important');
    set.call(el, text);
    events(el);
  };
  const plain = (text) => text.replace(/[^\\p{L}\\p{N}]/gu, '');
  const characters = Array.from(plain(value));
  const single = (el) => el.maxLength === 1 || (el.maxLength < 1 && el.getBoundingClientRect().width <= 80);
  let boxes = null;
  for (let el = this.parentElement, up = 0; el && up < 6 && !boxes; el = el.parentElement, up++) {
    const inside = Array.from(el.querySelectorAll('input')).filter((one) => takes(one) && one.getClientRects().length);
    if (inside.length > characters.length) break;
    if (inside.length > 1 && inside.length === characters.length && inside.every(single)) boxes = inside;
  }
  if (boxes) {
    for (const [index, box] of boxes.entries()) {
      if (index) await new Promise((done) => setTimeout(done, 30));
      if (!box.isConnected || box.readOnly || box.disabled) return { ok: false, reason: 'notKept' };
      box.focus();
      put(box, characters[index]);
    }
    if (boxes.every((box, index) => box.value.toLowerCase() === characters[index].toLowerCase())) return { ok: true };
    for (const box of boxes) put(box, '');
    return { ok: false, reason: 'notKept' };
  }
  // A box too short for the code with its dashes may take it without them.
  const text = this.maxLength > 0 && value.length > this.maxLength ? characters.join('') : value;
  if (this.maxLength > 0 && text.length > this.maxLength) return { ok: false, reason: 'short' };
  put(this, text);
  if (plain(this.value).toLowerCase() === plain(text).toLowerCase()) return { ok: true };
  put(this, '');
  return { ok: false, reason: 'notKept' };
}`;

// Types a detail of a card into a box, or picks it in a dropdown, in the form the box asks for. The number and the
// security code are drawn as dots.
const FILL_CARD = `function (value, card, events) {
  const [month, year] = card === 'expiry' ? [value.slice(0, 2), '20' + value.slice(3)] : [value, value];
  if (this.disabled || this.readOnly) return { ok: false, reason: 'locked' };
  if (this.tagName === 'SELECT') {
    const at = (text) => text.trim().toLowerCase();
    const names = ['january','february','march','april','may','june','july','august','september','october','november','december'];
    const name = names[Number(month) - 1] || '';
    const fits = (text) => {
      const words = at(text).split(/[^\\p{L}\\p{N}]+/u).filter(Boolean);
      if (card === 'month') return words.some((one) => Number(one) === Number(month) || one === name || one === name.slice(0, 3) || (one === 'sept' && Number(month) === 9));
      if (card === 'year') return words.some((one) => one === year || one === year.slice(2));
      if (card === 'expiry')
        return words.length === 2 && Number(words[0]) === Number(month) && [year, year.slice(2)].includes(words[1]);
      return at(text) === at(value);
    };
    if (card === 'number' || card === 'cvc') return { ok: false, reason: 'kind' };
    const options = Array.from(this.options).filter((one) => !one.disabled);
    const option = options.find((one) => fits(one.text)) || options.find((one) => fits(one.value));
    if (!option) return { ok: false, reason: 'option' };
    this.value = option.value;
    events(this);
    return { ok: true };
  }
  const type = String(this.type).toLowerCase();
  if (this.tagName !== 'INPUT' || !['text', 'tel', 'number', 'password', 'search', 'month'].includes(type))
    return { ok: false, reason: 'kind' };
  const hint = [this.placeholder, this.getAttribute('aria-label'), ...Array.from(this.labels || []).map((one) => one.textContent)].join(' ');
  const long = /y{4}/i.test(hint);
  let text = value;
  if (card === 'expiry') text = type === 'month' ? year + '-' + month : long ? month + '/' + year : value;
  if (card === 'year' && !long && (this.maxLength === 2 || /(^|[^y])yy([^y]|$)/i.test(hint))) text = year.slice(2);
  if (this.maxLength > 0 && text.length > this.maxLength) text = text.replace(/[^\\p{L}\\p{N}]/gu, '');
  if (this.maxLength > 0 && text.length > this.maxLength) return { ok: false, reason: 'short' };
  if (card === 'number' || card === 'cvc') this.style.setProperty('-webkit-text-security', 'disc', 'important');
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const plain = (one) => one.replace(/[^\\p{L}\\p{N}]/gu, '').toLowerCase();
  // A year box that does not say its form may keep two digits only.
  for (const one of card === 'year' && text.length === 4 ? [text, text.slice(2)] : [text]) {
    set.call(this, one);
    events(this);
    if (plain(this.value) === plain(one)) return { ok: true };
  }
  set.call(this, '');
  events(this);
  return { ok: false, reason: 'notKept' };
}`;

// Types a detail of a document into a box, or picks it in a dropdown; `iso` is the whole day when it is a date. All of it
// is drawn as dots.
const FILL_DOCUMENT = `function (value, date, iso, events) {
  if (this.disabled || this.readOnly) return { ok: false, reason: 'locked' };
  const part = date.length < 5 ? date : '';
  const dots = () => this.style.setProperty('-webkit-text-security', 'disc', 'important');
  if (this.tagName === 'SELECT') {
    const at = (text) => text.trim().toLowerCase();
    const names = ['january','february','march','april','may','june','july','august','september','october','november','december'];
    const name = part === 'MM' ? names[Number(value) - 1] : '';
    const fits = (text) => {
      if (!part) return at(text) === at(value);
      const words = at(text).split(/[^\\p{L}\\p{N}]+/u).filter(Boolean);
      return words.some((one) => (/^\\d+$/.test(one) && Number(one) === Number(value)) || (name && (one === name || one === name.slice(0, 3) || (one === 'sept' && value === '09'))));
    };
    const options = Array.from(this.options).filter((one) => !one.disabled);
    const option = options.find((one) => fits(one.text)) || options.find((one) => fits(one.value));
    if (!option) return { ok: false, reason: 'option' };
    dots();
    this.value = option.value;
    events(this);
    return { ok: true };
  }
  const type = String(this.type).toLowerCase();
  // Chrome's own date box: its day, month and year are parts of one field, so any of them sets the whole day.
  const day = type === 'date';
  if (day ? !iso : this.tagName !== 'TEXTAREA' && (this.tagName !== 'INPUT' || !['text', 'tel', 'number', 'password', 'search'].includes(type)))
    return { ok: false, reason: 'kind' };
  const plain = (one) => one.replace(/[^\\p{L}\\p{N}]/gu, '').toLowerCase();
  let text = day ? iso : value;
  if (this.maxLength > 0 && text.length > this.maxLength) text = text.replace(/[^\\p{L}\\p{N}]/gu, '');
  if (this.maxLength > 0 && text.length > this.maxLength) return { ok: false, reason: 'short' };
  const proto = this.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(proto.prototype, 'value').set;
  dots();
  set.call(this, text);
  events(this);
  if (plain(this.value) === plain(text)) return { ok: true };
  set.call(this, '');
  events(this);
  return { ok: false, reason: 'notKept' };
}`;

// Runs in the field's frame, with the focused element as \`this\`. One step: the site, the field, the value.
const FILL = `async function (sites, value, hidden, http, code, card, date, iso, site) {
  const host = location.host;
  if (!(${SECURE})(http, site)) return { ok: false, reason: 'https', host };
  if (sites && !(${ON_SITE})(location.href, sites)) return { ok: false, reason: 'site', host };
  const events = (el) => {
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  if (card) return (${FILL_CARD}).call(this, value, card, events);
  if (date !== null) return (${FILL_DOCUMENT}).call(this, value, date, iso, events);
  if (code) return (${FILL_CODE}).call(this, value, events);
  if (this.tagName === 'SELECT') {
    if (hidden) return { ok: false, reason: 'kind' };
    if (this.disabled) return { ok: false, reason: 'locked' };
    const wanted = value.trim().toLowerCase();
    const option = Array.from(this.options).find(
      (one) => one.value.trim().toLowerCase() === wanted || one.text.trim().toLowerCase() === wanted,
    );
    if (!option || option.disabled) return { ok: false, reason: 'option' };
    this.value = option.value;
    events(this);
    return { ok: true };
  }
  if (this.tagName !== 'INPUT') return { ok: false, reason: 'kind' };
  const type = String(this.type).toLowerCase();
  if (hidden ? type !== 'password' : !['text', 'email', 'tel', 'search', 'url', 'number'].includes(type))
    return { ok: false, reason: 'kind' };
  if (this.readOnly || this.disabled) return { ok: false, reason: 'locked' };
  // The setter of the element's class, so that a page's framework sees the change.
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  set.call(this, value);
  events(this);
  // A visible field that formats its text (capitals, spaces, dashes) has kept it when its letters and digits are the
  // same; a hidden value must be kept as it is.
  const letters = (text) => text.replace(/[^\\p{L}\\p{N}]/gu, '').toLowerCase();
  if (hidden ? this.value !== value : letters(this.value) !== letters(value)) {
    set.call(this, '');
    events(this);
    return { ok: false, reason: 'notKept' };
  }
  return { ok: true };
}`;
const TOP = (http: boolean, site: boolean) => `({ secure: (${SECURE})(${http}, ${site}), url: location.href })`;

type Answer = {
  id?: number;
  method?: string;
  sessionId?: string;
  result?: unknown;
  error?: { message: string };
  params?: unknown;
};

// A connection to one tab of the computer's Chrome, through `tunnel` (a byte stream to its debugging port).
export async function connect(tunnel: Duplex, targetId: string, timeoutMs: number) {
  const socket = new WebSocket(`ws://127.0.0.1:9222/devtools/page/${encodeURIComponent(targetId)}`, {
    createConnection: () => tunnel as never,
    perMessageDeflate: false,
    handshakeTimeout: timeoutMs,
  });
  const waiting = new Map<number, { done: (value: unknown) => void; fail: (error: Error) => void }>();
  // Frames of another site run in a process of their own: each is a session of this connection, by its frame's id.
  const sessions = new Map<string, string>();
  let next = 0;
  const call = <T>(method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
    new Promise<T>((done, fail) => {
      const id = ++next;
      const timer = setTimeout(() => {
        waiting.delete(id);
        fail(new Error('The browser did not answer in time'));
      }, timeoutMs);
      waiting.set(id, {
        done: (value) => {
          clearTimeout(timer);
          done(value as T);
        },
        fail: (error) => {
          clearTimeout(timer);
          fail(error);
        },
      });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }));
    });
  const attach = (sessionId?: string) =>
    call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId);
  socket.on('message', (data) => {
    let message: Answer;
    try {
      message = JSON.parse(String(data));
    } catch {
      return;
    }
    if (message.id !== undefined) {
      const asked = waiting.get(message.id);
      waiting.delete(message.id);
      // Chrome's own words only: never what was sent.
      if (message.error) asked?.fail(new Error(message.error.message));
      else asked?.done(message.result);
      return;
    }
    if (message.method === 'Target.attachedToTarget') {
      const { sessionId, targetInfo } = message.params as {
        sessionId: string;
        targetInfo: { targetId: string; type: string };
      };
      if (targetInfo.type !== 'iframe') return;
      sessions.set(targetInfo.targetId, sessionId);
      attach(sessionId).catch(() => {});
    }
  });
  await new Promise<void>((done, fail) => {
    socket.once('open', () => done());
    socket.once('error', () => fail(new Error('The browser’s tab could not be reached')));
  });
  socket.on('error', () => {});
  socket.on('close', () => {
    for (const asked of waiting.values()) asked.fail(new Error('The browser closed the connection'));
    waiting.clear();
  });
  await attach();
  return { call, sessions, close: () => socket.terminate() };
}

// Stops what the tab `targetId` is loading, as Chrome's own Stop button does.
export async function stopLoading(open: () => Promise<Duplex>, targetId: string, timeoutMs = 10_000): Promise<void> {
  const tunnel = await open();
  try {
    const tab = await connect(tunnel, targetId, timeoutMs);
    try {
      await tab.call('Page.stopLoading');
    } finally {
      tab.close();
    }
  } finally {
    tunnel.destroy();
  }
}

export type Remote = { result: { objectId?: string; value?: unknown; subtype?: string }; exceptionDetails?: unknown };

// Fills the element that has the focus in the tab `targetId`, following the focus into frames. `http`: a test setting
// that lets a page on this computer itself (127.0.0.1) go without HTTPS.
export async function fillFocused(
  open: () => Promise<Duplex>,
  targetId: string,
  fill: SecretFill,
  options: { http?: boolean; timeoutMs?: number } = {},
): Promise<SecretResult> {
  const http = options.http === true;
  const site = fill.http === true && !fill.card && !fill.document && !fill.inFrames;
  const date = fill.document?.date;
  const tunnel = await open();
  let tab: Awaited<ReturnType<typeof connect>>;
  try {
    tab = await connect(tunnel, targetId, options.timeoutMs ?? 10_000);
  } catch (error) {
    tunnel.destroy();
    throw error;
  }
  try {
    const { call, sessions } = tab;
    const { frameTree } = await call<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree');
    let frameId = frameTree.frame.id;
    let sessionId: string | undefined;
    for (let depth = 0; depth <= MAX_FRAMES; depth++) {
      const world = await call<{ executionContextId: number }>(
        'Page.createIsolatedWorld',
        { frameId, worldName: 'yana-vault' },
        sessionId,
      );
      const contextId = world.executionContextId;
      if (depth === 0) {
        const top = await call<Remote>(
          'Runtime.evaluate',
          { expression: TOP(http, site), contextId, returnByValue: true },
          sessionId,
        );
        const { secure, url } = (top.result.value ?? {}) as { secure?: boolean; url?: string };
        if (secure !== true) return { ok: false, reason: 'https' };
        // A box of the login's site inside a page without HTTPS of another one.
        if (site && url?.startsWith('http:') && !onSite(url, fill.sites))
          return { ok: false, reason: 'site', host: URL.parse(url)?.host };
        if ((fill.card || fill.document || fill.inFrames) && !onSite(url ?? '', fill.sites))
          return { ok: false, reason: 'page', host: URL.parse(url ?? '')?.host };
      }
      const focused = await call<Remote>('Runtime.evaluate', { expression: FOCUSED, contextId }, sessionId);
      const objectId = focused.result.objectId;
      if (!objectId) return { ok: false, reason: 'focus' };
      const { node } = await call<{ node: { nodeName: string; frameId?: string } }>(
        'DOM.describeNode',
        { objectId },
        sessionId,
      );
      if (node.nodeName === 'IFRAME' || node.nodeName === 'FRAME') {
        if (!node.frameId) return { ok: false, reason: 'focus' };
        frameId = node.frameId;
        // A frame of another site has its own session; one of the same site stays in its parent's.
        sessionId = sessions.get(frameId) ?? sessionId;
        continue;
      }
      const done = await call<Remote>(
        'Runtime.callFunctionOn',
        {
          objectId,
          functionDeclaration: FILL,
          arguments: [
            { value: fill.inFrames ? null : fill.card ? [...fill.sites, ...PAYMENT_FRAMES] : fill.sites },
            { value: date ? dateText(fill.value, date) : fill.value },
            { value: fill.hidden },
            { value: http },
            { value: fill.code === true },
            { value: fill.card ?? null },
            { value: fill.document ? (date ?? '') : null },
            { value: date ? fill.value : null },
            { value: site },
          ],
          returnByValue: true,
          awaitPromise: true,
        },
        sessionId,
      );
      if (done.exceptionDetails || !done.result.value) throw new Error('The field could not be filled');
      return done.result.value as SecretResult;
    }
    return { ok: false, reason: 'depth' };
  } finally {
    tab.close();
    tunnel.destroy();
  }
}
