// The assistant's browser tools: the Chrome on its computer's screen, driven through agent-browser (yana-page in the
// image). The page is read as text with numbered controls; steps act on those numbers. Rules: a number must still name
// an element of the page as it is now, else the step is refused with nothing done; a step that failed in a way that may
// have done something is never done again; a read fits in a fixed size; password values are never shown.

// One answer of agent-browser's batch, in the order of the commands.
export type AbResult = { success: boolean; error: string | null; result: Record<string, unknown> | null };

import { type Payment, type PressBy, type PressFacts, paymentOf, samePayment } from './pay';
import { CARD_DETAILS, type CardDetail, DATE_FORMATS, dateText, type SecretFill, type SecretResult } from './secret';

// The tab in front of the computer's Chrome, whether Chrome had to be started, and whether a Chrome that did not answer
// was restarted.
export type Front = {
  started: boolean;
  // That start was the first since the computer woke: Chrome is not started with the computer.
  first?: boolean;
  restarted?: boolean;
  answering: boolean;
  front: { id: string; url: string; title: string } | null;
};
// The files in ~/Downloads, and the files asked about (full paths).
export type Files = {
  downloads: { name: string; size: number; mtime: number }[];
  paths: ({ path: string; size: number; missing?: undefined } | { path: string; missing: true })[];
};
// A PDF the browser showed and saved, by its address.
export type SavedPdf = { name: string; path: string; size: number };

export type Page = {
  // Types a value of the vault into the field that has the focus in the tab `targetId` (secret.ts).
  secret?(targetId: string, fill: SecretFill): Promise<SecretResult>;
  // The hidden values typed into this computer's pages, which no read shows: a box in another site's frame is not
  // among those the page's own state names.
  typed?: Map<string, number>;
  // What the page says of the element that has the focus in the tab `targetId`, for a press that may pay (pay.ts).
  press?(targetId: string, by: PressBy): Promise<PressFacts | null>;
  front(): Promise<Front>;
  // Ends Chrome and starts it again on the same profile.
  restart(): Promise<Front>;
  // Stops what the tab `targetId` is loading (secret.ts).
  stop?(targetId: string): Promise<void>;
  // The key of the certificate that a device shows, and whether it, or another one, was allowed for the device before.
  certificate?(host: string, port: string): Promise<{ key: string; known: 'same' | 'other' | null }>;
  // Keeps a key as allowed for a device, and starts Chrome again with it; not while a download is under way.
  trust?(host: string, port: string, key: string): Promise<{ trusted: boolean }>;
  // Runs agent-browser commands in order; with `bail`, stops at the first that fails.
  batch(commands: string[][], options?: { bail?: boolean }): Promise<AbResult[]>;
  files(paths?: string[]): Promise<Files>;
  // PDFs already saved on this computer, by address.
  saved?: Map<string, SavedPdf>;
  // ~/Downloads as the last call left it, so that a download that arrived after a call is named by the next one.
  downloadsSeen?: { files?: Map<string, number> };
  sleep?(ms: number): Promise<void>;
};

export type BrowserStep =
  // `pay`: the payment that the person allowed this press to make, which the main server adds.
  | { kind: 'click'; ref: string; pay?: Payment }
  | { kind: 'fill'; ref: string; text: string }
  | { kind: 'type'; ref: string; text: string }
  | { kind: 'press'; key: string; pay?: Payment }
  | { kind: 'upload'; ref?: string; paths: string[] }
  | { kind: 'answer'; choice: 'ok' | 'cancel'; text?: string }
  // A value of the vault, which the main server adds; the model never writes this step.
  | ({ kind: 'secret'; ref: string } & SecretFill);

// A file that arrived in ~/Downloads during a call; `done` false while Chrome still downloads it.
export type Download = { name: string; path: string; size: number; done: boolean };
// A question a page asks in its own dialog (confirm, prompt, or "Leave site?").
export type Question = { type: string; message: string };
export type Tab = { id: string; title: string; url: string; front: boolean };

// What a step acted on, for the chat's line: the element's role and name, and whether it is a password box.
export type StepTarget = { role: string; name: string; secret?: true };

export type BrowserAnswer = {
  ok: boolean;
  url?: string;
  title?: string;
  // The page as the model reads it: notices, the page's text, then its controls.
  page?: string;
  loading?: true;
  error?: string;
  // For act: steps done; whether the step after them may have been done; what each step acted on, in order.
  completed?: number;
  uncertain?: boolean;
  targets?: (StepTarget | null)[];
  // Chrome was not running and was started again (not said for its first start since the computer woke).
  started?: true;
  // Chrome did not answer and was restarted, its tabs opened again.
  restarted?: true;
  // What happened besides: alerts closed, tabs the page opened.
  notes?: string[];
  downloads?: Download[];
  // The step after the completed ones pays, so it was not done: the person must allow it first.
  payment?: Payment;
  // An open question of the page: nothing else can be done there until it is answered.
  question?: Question;
  // A PDF the page shows, saved for reading.
  saved?: SavedPdf;
  // Chrome does not trust the page's certificate, so it was not opened.
  untrusted?: true;
  // The certificate, when the person may allow it: the page's address, the certificate's key, and
  // whether another one was allowed for the same device before.
  certificate?: { url: string; key: string; changed?: true };
  // For browser_tabs.
  tabs?: Tab[];
  // The tab a switch or close acted on.
  tab?: Tab;
};

export const MAX_STEPS = 24;
const TREE_BUDGET = 10_000;
const CONTROLS_BUDGET = 5_500;
const MAX_CONTROLS = 80;
const MIN_TEXT = 1_500;
const MAX_OPTIONS = 100;
const OPTIONS_CHARS = 2_000;
const MAX_OPTION_TEXT = 80;
const NEARBY_CHARS = 300;
const MAX_FORM_CONTROLS = 30;
const VIEW_PROBES = 48;
const PAGE_TEXT_MAX = 200_000;
// How long a read waits for the page to settle; after an act; the pause after typing, for suggestions to start.
const SETTLE_MS = 3_000;
const ACT_SETTLE_MS = 2_000;
const TYPING_PAUSE_MS = 350;

export const STALE = 'The page changed since you read it, so this step was not done. Use a number from the page below.';
export const DISABLED = 'That control is disabled, so nothing was done. Pick another control from the page below.';
export const NOT_KEPT = 'The field did not keep the text. Check it in the page below before trying again.';
export const INTERNAL =
  'The browser is showing one of its own pages, which the browser tools cannot read. Open a site with browser_open.';
export const NO_TAB = 'No browser tab is open. Open a site with browser_open.';
export const NOT_STARTED = 'The browser on the computer did not start. Try again, or restart the computer.';
export const BAD_URL = 'Only http and https addresses without a user name or password can be opened.';
export const NOT_LOADED =
  'The page did not load: the browser shows its own error page. Check the address, or try again.';
export const NOT_TRUSTED =
  'The browser cannot confirm the identity of this site: its certificate is not valid. So the page was not opened. Do not get round this on the screen or with a command. Tell the person.';
// The title of that warning.
const WARNING = 'Privacy error';
export const STILL_LOADING =
  'A file is still being downloaded, and the browser has to restart for this. Nothing was changed. Try again when the download is done.';
export const NO_ANSWER =
  'The site did not answer, so opening it was stopped. The browser is fine: open another address, or try this one again later.';
export const ASKS_PASSWORD =
  'The site asks for a user name and password in a box of Chrome’s own, which the browser tools cannot fill. If the person gave them in this chat and you have the screen tools, type them on the screen; else call computer_needs_you.';
const STOPPED_LOADING =
  'The page was waiting for a site that did not answer, so its loading was stopped, and it shows the page from before. What you did just before may still have been done: do not repeat it, and tell the person when a payment or a sent form was not confirmed.';
export const OUT_OF_TIME = 'The steps took too long, so the rest were not done. Read the page before going on.';
export const NO_QUESTION = 'The page is not asking a question, so there is nothing to answer.';
export const NOT_FILE_FIELD =
  'That element does not take files, and the page has no single file field it could mean, so nothing was attached. Use a file field’s number if the page lists one; otherwise attach the file on the screen, or call computer_needs_you.';
// A value without the spaces and dashes a box may add to it.
const plainText = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '');
export const NO_SECRETS = 'This computer cannot fill from the vault.';
// Why a value of the vault was not typed. Never the value.
const CODE_NOT_KEPT =
  'The box did not keep the code. The site may have taken it already: read the page before trying again.';
export function secretRefusal(
  result: Extract<SecretResult, { ok: false }>,
  fill: Pick<SecretFill, 'sites' | 'hidden' | 'code' | 'card' | 'document'>,
) {
  // An http site with its http://: the same host over https is another site.
  const hosts = fill.sites
    .map((site) => (site.startsWith('http://') ? site : (URL.parse(site)?.host ?? site)))
    .join(', ');
  switch (result.reason) {
    case 'https':
      return 'This page is not on HTTPS, so nothing was typed from the vault.';
    case 'page':
      return `The page is on ${result.host || 'another site'} now, and the person allowed ${fill.document ? 'this' : fill.code ? 'the code' : 'the card'} for ${hosts}, so nothing was typed. Read the page, and ask again if it is the right one.`;
    case 'site':
      if (fill.card)
        return `This box belongs to ${result.host || 'another site'}, which is neither the page’s site nor a payment company Yana knows, so nothing was typed. Do not type it another way: call computer_needs_you.`;
      if (fill.document)
        return `This box belongs to ${result.host || 'another site'}, not to the page’s site, so nothing was typed. Do not type it another way: call computer_needs_you.`;
      if (fill.code)
        return `This box is on ${result.host || 'another site'}, and the code is for ${hosts}, so nothing was typed. Do not type it another way. Read the page again; if the box is inside a part of the page from another site, call computer_needs_you.`;
      return `This page is on ${result.host || 'another site'}, and the login is for ${hosts}, so nothing was typed. Do not type it another way. If this is the right site, tell the person to add its address to the login in the vault.`;
    case 'kind':
      if (fill.card) return 'This box or dropdown does not take that detail of a card. Nothing was typed.';
      if (fill.document)
        return 'This box or dropdown does not take that detail. A date box takes a whole date, and a box or dropdown of its own takes DD, MM or YYYY. Nothing was typed.';
      if (fill.code)
        return 'A code is typed into a text, number, phone or password box, and this is not one. Nothing was typed.';
      return fill.hidden
        ? 'A hidden value such as a password is typed only into a password box, and this is not one. Nothing was typed.'
        : 'This value is typed into a text, email or phone box or a dropdown, and this is not one. Nothing was typed.';
    case 'short':
      if (fill.card || fill.document)
        return 'This box is too short for that detail, so nothing was typed. If the site splits it over several boxes, call computer_needs_you.';
      return 'This box is shorter than the code, so nothing was typed. If the site shows a box for each digit, use the first, and check that the code has as many digits as there are boxes; else call computer_needs_you.';
    case 'locked':
      return 'The field is read-only or disabled, so nothing was typed.';
    case 'notKept':
      if (fill.card || fill.document)
        return 'The box did not keep the value, so it was cleared. Read the page. If it is the right box, do not try again: call computer_needs_you.';
      return 'The field did not keep the value, so it was cleared. Read the page before trying again.';
    case 'option':
      return 'The dropdown has no option with the saved value, so nothing was chosen.';
    default:
      return 'The field could not take the focus, so nothing was typed. Read the page and try its number again.';
  }
}
export const PAYS =
  'This press pays, so it was not done and nothing was paid. The person allows it first: call browser_pay.';
export const LAST_TAB = 'This is the last tab, so it was not closed.';
export const RESTARTED = 'The browser did not answer, so it was restarted; its tabs were opened again.';
export const questionText = (question: Question) =>
  `The page asks: ${JSON.stringify(question.message.slice(0, 500))} (${question.type === 'prompt' ? 'it wants text; ' : ''}OK or Cancel). Nothing else can be done on the page until it is answered: answer it with a browser_act step {kind: "answer", choice: "ok" or "cancel"${question.type === 'prompt' ? ', text: your answer' : ''}}.`;
const MAX_NEW_TABS = 3;
// How long a hidden value that was typed is kept out of the pages read after it.
const TYPED_KEPT_MS = 30 * 60_000;
const MAX_UPLOADS = 10;
const UPLOAD_MAX_BYTES = 100 * 1024 * 1024;
const MAX_DOWNLOADS = 10;
// How long a call waits for downloads it started, and for a PDF's copy.
const DOWNLOAD_WAIT_MS = 15_000;
// An act stops starting new steps after this long, so that its answer comes back in time.
const ACT_LIMIT_MS = 120_000;

// agent-browser's refusals made before anything reached the page: the step is certainly not done.
const SETTLED = [
  /Unknown ref/i,
  /is stale/i,
  /no longer loaded/i,
  /cannot be recovered/i,
  /Could not locate element/i,
  /covered by/i,
  /would not reach it/i,
  /No option matched/i,
  /Element not found/i,
  /\bis disabled\b/i,
  /\bis hidden\b/i,
  /not_editable/i,
  /outside the viewport/i,
];

const INTERNAL_SCHEMES = new Set(['chrome:', 'chrome-extension:', 'chrome-untrusted:', 'chrome-search:', 'devtools:']);
export const internal = (url: string) => {
  try {
    return INTERNAL_SCHEMES.has(new URL(url).protocol);
  } catch {
    return false;
  }
};

// A host as a connection takes it: an IPv6 address without its brackets.
const bareHost = (url: URL) => url.hostname.replace(/^\[|\]$/g, '');

export function checkUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return BAD_URL;
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return BAD_URL;
  return null;
}

// What is wrong with the steps, before any runs; null when they can all be done.
export function wrongSteps(steps: unknown): string | null {
  if (!Array.isArray(steps) || steps.length === 0) return 'browser_act needs at least one step.';
  if (steps.length > MAX_STEPS)
    return `browser_act takes at most ${MAX_STEPS} steps but got ${steps.length}; none ran. Send the first ${MAX_STEPS} or fewer now, then the rest.`;
  for (const [index, step] of steps.entries()) {
    const at = `Step ${index + 1}`;
    if (!step || typeof step !== 'object') return `${at} must be an object.`;
    const { kind, ref, text, key, paths, choice } = step as Record<string, unknown>;
    if (kind === 'secret') {
      const { value, sites, hidden, code, card, document } = step as Record<string, unknown>;
      const date = (document as SecretFill['document'])?.date;
      if (typeof ref !== 'string' || !/^e\d+$/.test(ref)) return `${at} needs ref, an element number as e12.`;
      if (
        typeof value !== 'string' ||
        !value ||
        value.length > 20_000 ||
        typeof hidden !== 'boolean' ||
        !['undefined', 'boolean'].includes(typeof code) ||
        (card !== undefined && !CARD_DETAILS.includes(card as CardDetail)) ||
        (document !== undefined && (document === null || typeof document !== 'object')) ||
        (date !== undefined && !(DATE_FORMATS.includes(date) && /^\d{4}-\d{2}-\d{2}$/.test(value)))
      )
        return `${at} cannot be filled from the vault.`;
      if (!Array.isArray(sites) || !sites.length || sites.some((site) => typeof site !== 'string'))
        return `${at} cannot be filled from the vault.`;
      continue;
    }
    if (!['click', 'fill', 'type', 'press', 'upload', 'answer'].includes(String(kind)))
      return `${at} needs kind: click, fill, type, press, upload or answer.`;
    if (kind === 'answer') {
      if (choice !== 'ok' && choice !== 'cancel') return `${at}: answer needs choice: ok or cancel.`;
      if (text !== undefined && (typeof text !== 'string' || text.length > 5_000))
        return `${at}: text takes at most 5,000 characters.`;
      continue;
    }
    if (kind === 'upload') {
      if (ref !== undefined && (typeof ref !== 'string' || !/^e\d+$/.test(ref)))
        return `${at}: upload's ref is an element number, as e12, or left out for the page's only file field.`;
      if (!Array.isArray(paths) || !paths.length || paths.length > MAX_UPLOADS)
        return `${at}: upload needs paths, one to ${MAX_UPLOADS} files on your computer.`;
      if (paths.some((path) => typeof path !== 'string' || !path.trim() || path.length > 1_000))
        return `${at}: each path is a file on your computer, as ~/photo.jpg.`;
      continue;
    }
    if (kind === 'press') {
      if (typeof key !== 'string' || !key.trim() || key.length > 40)
        return `${at}: press needs a key, as Enter or Control+a.`;
      continue;
    }
    if (typeof ref !== 'string' || !/^e\d+$/.test(ref)) return `${at}: ${kind} needs ref, an element number as e12.`;
    if (kind !== 'click' && typeof text !== 'string') return `${at}: ${kind} needs text.`;
    if (typeof text === 'string' && text.length > 5_000) return `${at}: text takes at most 5,000 characters.`;
  }
  return null;
}

// Letters and digits of a text, for comparing what a field kept.
const letters = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

// Chrome lists its own date or time box by its parts, which show a text and have no value. Any of them sets the whole
// box, so a part that shows more than its placeholder has kept it.
const EMPTY_PART = /^(?:[-–—\s]*|mm|dd|yyyy)$/i;

// agent-browser's words for a site that did not begin to answer, and for a tab that hangs while Chrome waits for one.
const NO_START = /waiting for the page to start navigating/i;
const HANGS = /page_wedged|did not recover after activation|response channel closed/i;
const timedOut = (message: string) => /time(d)? ?out|did not answer|timeout/i.test(message);
const sizeOf = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
const PARTIAL = /\.crdownload$/;
const didNotAnswer = (message: string) =>
  `${message.trim().replace(/([^.!?])$/, '$1.')} The page did not answer in time; read it before going on.`;

// --- The snapshot as a tree ---------------------------------------------------------------------------------------

export class Node {
  children: Node[] = [];
  parent: Node | null = null;
  constructor(
    readonly depth: number,
    readonly role: string,
    readonly name = '',
    readonly attrs = '',
    readonly extra = '',
    readonly value: string | null = null,
  ) {}
  get ref(): string | null {
    return /\bref=(e\d+)\b/.exec(this.attrs)?.[1] ?? null;
  }
  get attrList(): string[] {
    return this.attrs.split(', ');
  }
}

const LINE = /^( *)- ([^\s"[]+)(.*)$/;

export function parseLine(text: string): Node | null {
  const match = LINE.exec(text);
  if (!match) return null;
  const [, indent = '', role = '', after = ''] = match;
  let rest = after;
  let name = '';
  if (rest.startsWith(' "')) {
    const end = closingQuote(rest, 2);
    if (end > 0) {
      try {
        name = JSON.parse(rest.slice(1, end + 1)) as string;
      } catch {
        name = rest.slice(2, end);
      }
      rest = rest.slice(end + 1);
    } else {
      name = rest.slice(2);
      rest = '';
    }
  }
  let attrs = '';
  if (rest.startsWith(' [')) {
    const close = rest.indexOf(']');
    if (close > 0) {
      attrs = rest.slice(2, close);
      rest = rest.slice(close + 1);
    }
  }
  let value: string | null = null;
  const colon = rest.indexOf(': ');
  if (colon >= 0) {
    value = rest.slice(colon + 2);
    rest = rest.slice(0, colon);
  }
  return new Node(Math.floor(indent.length / 2), role, name.split(/\s+/).filter(Boolean).join(' '), attrs, rest, value);
}

// The end of a JSON string that starts at `from`, past escaped quotes.
function closingQuote(text: string, from: number): number {
  for (let at = from; at < text.length; at++) {
    if (text[at] === '\\') at++;
    else if (text[at] === '"') return at;
  }
  return -1;
}

export function parseTree(text: string): Node[] {
  const roots: Node[] = [];
  const stack: Node[] = [];
  for (const line of String(text ?? '').split('\n')) {
    const node = parseLine(line);
    if (!node) continue;
    while (stack.length && (stack.at(-1) as Node).depth >= node.depth) stack.pop();
    const parent = stack.at(-1);
    if (parent) {
      node.parent = parent;
      parent.children.push(node);
    } else roots.push(node);
    stack.push(node);
  }
  return roots;
}

function* walk(nodes: Node[]): Generator<Node> {
  for (const node of nodes) {
    yield node;
    yield* walk(node.children);
  }
}

export const findRef = (nodes: Node[], ref: string) => {
  for (const node of walk(nodes)) if (node.ref === ref) return node;
  return null;
};

// A native dropdown's options, which the snapshot lists under it.
const nativeOptions = (node: Node) =>
  node.role === 'combobox' ? [...walk(node.children)].filter((child) => child.role === 'option') : [];

// A text's length as the model receives it, inside JSON.
export const sent = (text: string) => JSON.stringify(text).length - 2;

const cutOption = (text: string) =>
  text.length > MAX_OPTION_TEXT ? `${text.slice(0, 50)}…${text.slice(-(MAX_OPTION_TEXT - 51))}` : text;

type Option = { label: string; selected?: true; disabled?: true };

function optionsOf(node: Node): { options: Option[]; total: number } {
  const every = nativeOptions(node);
  const shown = every.slice(0, MAX_OPTIONS);
  const chosen = every.find((option) => option.attrList.includes('selected'));
  if (chosen && !shown.includes(chosen)) shown.push(chosen);
  const options = shown.map((option) => ({
    label: cutOption(option.name),
    ...(option.attrList.includes('selected') && { selected: true as const }),
    ...(option.attrList.includes('disabled') && { disabled: true as const }),
  }));
  return { options, total: every.length };
}

function describeOptions(options: Option[], total: number): string {
  const describe = (option: Option) =>
    JSON.stringify(option.label) + (option.selected ? ' (selected)' : '') + (option.disabled ? ' (disabled)' : '');
  const parts: string[] = [];
  let used = 0;
  for (const option of options) {
    const part = describe(option);
    if (parts.length && used + part.length > OPTIONS_CHARS) break;
    parts.push(part);
    used += part.length + 2;
  }
  const chosen = options.find((option) => option.selected);
  if (chosen && !parts.includes(describe(chosen))) parts.push(describe(chosen));
  return parts.join(', ') + (total > parts.length ? `, and ${total - parts.length} more` : '');
}

const CONTROL_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'checkbox',
  'radio',
  'combobox',
  'listbox',
  'option',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'switch',
  'slider',
  'spinbutton',
  'treeitem',
]);
const FORM_ROLES = new Set(['form', 'group', 'search', 'dialog', 'alertdialog', 'radiogroup']);

type Control = { index: number; line: string; node: Node; own: string; nearby: string; cost: number };

export function words(text: string): string[] {
  return text
    .toLocaleLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}_]+/gu, ' ')
    .split(' ')
    .filter(Boolean);
}

// A query word is a word of the text, or the start of one once it is long enough to mean something.
const found = (word: string, among: string[]) =>
  among.some((have) => have === word || (word.length >= 3 && have.startsWith(word)));

function formOf(node: Node): Node | null {
  let nearest: Node | null = null;
  for (let at = node.parent; at; at = at.parent) {
    if (at.role === 'form') return at;
    if (!nearest && FORM_ROLES.has(at.role)) nearest = at;
  }
  return nearest;
}

// The controls a query names, best first: those with the most of its words, own text first; then the rest of their
// forms, when small.
export function matching(controls: Control[], query: string): Control[] {
  const wanted = [...new Set(words(query))];
  if (!wanted.length) return [];
  const position = new Map(controls.map((control, index) => [control.node, index]));
  const scored: { hits: number; ownHits: number; index: number }[] = [];
  controls.forEach((control, index) => {
    const own = words(control.own);
    const around = [...own, ...words(control.nearby)];
    for (let at = control.node.parent; at; at = at.parent) around.push(...words(at.name));
    const hits = wanted.filter((word) => found(word, around)).length;
    if (hits) scored.push({ hits, ownHits: wanted.filter((word) => found(word, own)).length, index });
  });
  if (!scored.length) return [];
  const best = Math.max(...scored.map((score) => score.hits));
  const ranked = scored
    .filter((score) => score.hits === best)
    .sort((a, b) => b.ownHits - a.ownHits || a.index - b.index)
    .map((score) => score.index);
  const chosen = new Set(ranked);
  for (const index of ranked) {
    const form = formOf((controls[index] as Control).node);
    if (!form) continue;
    const mates = [...walk(form.children)].flatMap((node) => {
      const at = position.get(node);
      return at === undefined ? [] : [at];
    });
    if (mates.length <= MAX_FORM_CONTROLS) for (const mate of mates) chosen.add(mate);
  }
  return [...chosen].map((index) => controls[index] as Control);
}

// The candidates that fit, taken in order until one does not, then put back in page order.
function fit(candidates: Control[], budget: number): Control[] {
  const shown: Control[] = [];
  let used = 0;
  for (const control of candidates) {
    if (shown.length >= MAX_CONTROLS || (shown.length && used + control.cost > budget)) break;
    shown.push(control);
    used += control.cost;
  }
  return shown.sort((a, b) => a.index - b.index);
}

// The page's address, title and text, the values never shown (password boxes and boxes drawn as dots), and whether
// it has loaded.
const PAGE_STATE = `(() => ({
  url: location.href,
  title: (document.title || '').slice(0, 200),
  ready: document.readyState,
  type: document.contentType,
  files: document.querySelectorAll('input[type=file]').length,
  text: (document.body?.innerText || '').slice(0, ${PAGE_TEXT_MAX}),
  masked: [...document.querySelectorAll('input, textarea')]
    .filter((el) => el.value && (el.type === 'password' || getComputedStyle(el).webkitTextSecurity !== 'none'))
    .flatMap((el) => [el.value, ...(el.type === 'date' ? el.value.split('-').flatMap((one) => [one, String(Number(one))]) : [])]),
  chosen: [...document.querySelectorAll('select')]
    .filter((el) => el.selectedOptions.length && getComputedStyle(el).webkitTextSecurity !== 'none')
    .map((el) => el.selectedOptions[0].text.replace(/\\s+/g, ' ').trim()),
}))()`;

// Waits until the page has loaded and no new resource has arrived for a moment, `ms` at most; after `pause` first.
const SETTLE = (ms: number, pause: number) => `(async () => {
  const end = Date.now() + ${ms};
  await new Promise((done) => setTimeout(done, ${pause}));
  let count = -1, since = Date.now();
  while (Date.now() < end) {
    const now = performance.getEntriesByType('resource').length;
    if (now !== count) { count = now; since = Date.now(); }
    if (document.readyState === 'complete' && Date.now() - since >= 300) return true;
    await new Promise((done) => setTimeout(done, 50));
  }
  return false;
})()`;

type PageState = {
  url?: string;
  title?: string;
  ready?: string;
  type?: string;
  files?: number;
  text?: string;
  masked?: string[];
  // The picked options of dropdowns drawn as dots.
  chosen?: string[];
};
// A CSS selector for the file field with this id, or for the page's only file field; '' when there is none.
const FILE_FIELD = (id: string) => `(() => {
  const id = ${JSON.stringify(id)};
  const named = id && document.getElementById(id);
  if (named && named.matches('input[type=file]')) return '#' + CSS.escape(id);
  const all = document.querySelectorAll('input[type=file]');
  return all.length === 1 ? 'input[type=file]' : '';
})()`;
type AbTab = { active?: boolean; tabId?: string; targetId?: string; title?: string; url?: string };

// Asks Chrome to save the page in front (a PDF it shows) to ~/Downloads, with the page's own sign-in.
const SAVE_PAGE = `(() => {
  const link = document.createElement('a');
  link.href = location.href;
  link.download = '';
  document.documentElement.appendChild(link);
  link.click();
  link.remove();
  return true;
})()`;

// A refusal or failure of a step.
class Settled extends Error {}
class NotKept extends Error {}
// A press that pays and was not allowed.
class Pays extends Error {
  constructor(readonly payment: Payment) {
    super(PAYS);
  }
}
// Controls that a click only fills or picks in.
const NOT_PRESSED = new Set([
  'textbox',
  'searchbox',
  'checkbox',
  'radio',
  'combobox',
  'listbox',
  'option',
  'tab',
  'switch',
  'slider',
  'spinbutton',
]);
// A message that already says how to go on.
class Final extends Error {}

export function pageBrowser(page: Page) {
  const sleep = page.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));

  async function batch(commands: string[][], bail = true): Promise<AbResult[]> {
    const results = await page.batch(commands, { bail });
    const failed = results.find((result) => !result.success);
    if (failed && bail) {
      const error = String(failed.error ?? 'The browser did not do it');
      if (/Element\b.*\bis disabled/i.test(error)) throw new Settled(DISABLED);
      if (SETTLED.some((pattern) => pattern.test(error))) throw new Settled(error);
      throw new Error(error);
    }
    return results;
  }

  // What a call says besides its page: a browser started or restarted, alerts closed, tabs opened.
  // `started`: Chrome was started in this call, so its tabs may still be opening; `again`: and it had run before
  // since the computer woke, which the assistant is told.
  const said: { started?: true; again?: true; restarted?: true; notes: string[] } = { notes: [] };
  const extra = () => ({
    ...(said.again && { started: true as const }),
    ...(said.restarted && { restarted: true as const }),
    ...(said.notes.length > 0 && { notes: [...said.notes] }),
  });
  const noteFront = (front: Front) => {
    if (front.started) said.started = true;
    if (front.started && !front.first) said.again = true;
    if (front.restarted) said.restarted = true;
  };

  async function tabsNow(): Promise<AbTab[]> {
    const [list] = await page.batch([['tab', 'list']], { bail: false });
    return (list?.result?.tabs ?? []) as AbTab[];
  }

  type Attached = { id: string; url: string; title: string; tabs: AbTab[]; question: Question | null };

  // The tab in front, with agent-browser moved onto it; Chrome is restarted once when agent-browser cannot reach it.
  // Alerts are closed (and noted); a question the page asks is returned.
  async function attach(): Promise<Attached | string> {
    let front = await page.front();
    noteFront(front);
    if (!front.answering) return NOT_STARTED;
    let tabs: AbTab[];
    try {
      const [list] = await batch([['tab', 'list']]);
      tabs = (list?.result?.tabs ?? []) as AbTab[];
    } catch (error) {
      if (said.restarted || !timedOut(error instanceof Error ? error.message : String(error))) throw error;
      front = await page.restart();
      said.restarted = true;
      if (!front.answering) return NOT_STARTED;
      tabs = await tabsNow();
    }
    const shown = front.front;
    if (!shown) return NO_TAB;
    const mine = tabs.find((tab) => tab.active);
    if (mine?.targetId !== shown.id) {
      const wanted = tabs.find((tab) => tab.targetId === shown.id);
      if (wanted?.tabId) await unhung(shown.id, () => batch([['tab', String(wanted.tabId)]]));
    }
    return { id: shown.id, url: shown.url, title: shown.title, tabs, question: await question() };
  }

  // Does `work` on a tab. While Chrome waits for a site that does not answer, the tab hangs: its loading is stopped
  // then, which brings back the page it showed, and the work is done again.
  async function unhung<T>(id: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!page.stop || !HANGS.test(error instanceof Error ? error.message : String(error))) throw error;
      await page.stop(id).catch(() => {
        throw error;
      });
      said.notes.push(STOPPED_LOADING);
      return work();
    }
  }

  // The page's open question, after closing any alerts (each noted).
  async function question(): Promise<Question | null> {
    for (let tries = 0; tries < 5; tries++) {
      const [status] = await page.batch([['dialog', 'status']], { bail: false });
      const open = status?.result as { hasDialog?: boolean; type?: string; message?: string } | null | undefined;
      if (!open?.hasDialog) return null;
      const asked = { type: String(open.type ?? 'confirm'), message: String(open.message ?? '') };
      if (asked.type !== 'alert') return asked;
      await page.batch([['dialog', 'accept']], { bail: false });
      said.notes.push(`The page showed an alert, now closed: ${JSON.stringify(asked.message.slice(0, 500))}`);
    }
    return null;
  }

  async function settle(ms: number, pause = 0): Promise<boolean> {
    const end = Date.now() + ms + pause;
    while (Date.now() < end) {
      try {
        const [answer] = await page.batch([['eval', SETTLE(Math.max(0, end - Date.now() - pause), pause)]]);
        if (answer?.success) return answer.result?.result === true;
      } catch {}
      // The document was replaced while it was read: read the new one.
      await sleep(200);
      pause = 0;
    }
    return false;
  }

  // Whether a box holds a hidden value typed a while ago; older ones are forgotten.
  function wasTyped(value: string): boolean {
    for (const [one, at] of page.typed ?? []) if (Date.now() - at > TYPED_KEPT_MS) page.typed?.delete(one);
    return page.typed?.has(plainText(value)) === true;
  }

  async function read(query?: string, settleMs = SETTLE_MS): Promise<BrowserAnswer & { type?: string }> {
    const settled = settleMs > 0 ? await settle(settleMs) : true;
    const [stateAnswer, snap] = await batch([['eval', PAGE_STATE], ['snapshot']]);
    const state = (stateAnswer?.result?.result ?? {}) as PageState;
    const roots = parseTree(String(snap?.result?.snapshot ?? ''));
    const masked = new Set((state.masked ?? []).filter(Boolean));
    const chosen = new Set((state.chosen ?? []).map(cutOption));
    const controls: Control[] = [];
    let recent: string[] = [];
    const render = (nodes: Node[], depth: number, inSelect: boolean) => {
      for (const node of nodes) {
        if (node.role === 'option' && inSelect) continue;
        const ref = node.ref;
        if (!ref || !(CONTROL_ROLES.has(node.role) || node.extra.includes('clickable'))) {
          if (node.name) recent.push(node.name);
          render(node.children, depth, inSelect);
          continue;
        }
        let value = node.value;
        if (value !== null && (masked.has(value) || wasTyped(value) || /^•+$/.test(value))) value = null;
        let line = `${'  '.repeat(depth)}- ${node.role}`;
        if (node.name) line += ` ${JSON.stringify(node.name.slice(0, 100))}`;
        line += ` [${node.attrs}]${node.extra}`;
        if (value) line += `: ${value.slice(0, 100)}`;
        const { options, total } = optionsOf(node);
        for (const option of options)
          if (option.selected && chosen.has(option.label)) {
            delete option.selected;
            if (value === option.label) value = null;
          }
        if (options.length) line += ` options: ${describeOptions(options, total)}`;
        const own = [node.name, value ?? '', ...options.map((option) => option.label)].join(' ');
        controls.push({
          index: controls.length,
          line,
          node,
          own,
          nearby: recent.join(' ').slice(-NEARBY_CHARS),
          cost: sent(line) + 1,
        });
        recent = [];
        render(node.children, depth + 1, options.length > 0 || inSelect);
      }
    };
    render(roots, 0, false);
    const url = String(state.url ?? snap?.result?.origin ?? '');
    const title = String(state.title ?? '');
    const head = { ok: true, url, title, type: state.type, ...(!settled && { loading: true as const }) };
    if (query) {
      const ranked = matching(controls, query);
      const shown = fit(ranked, TREE_BUDGET - 200);
      const label = JSON.stringify(query);
      const notice = !ranked.length
        ? `[no controls match ${label}]`
        : shown.length < ranked.length
          ? `[controls matching ${label}: showing ${shown.length} of ${ranked.length}]`
          : `[controls matching ${label}]`;
      return { ...head, page: [notice, ...shown.map((control) => control.line)].join('\n') };
    }
    let shown = fit(controls, CONTROLS_BUDGET);
    if (shown.length < controls.length) {
      const start = await viewStart(controls);
      // From the first control in view on, then back up the page with the room left.
      if (start) shown = fit([...controls.slice(start), ...controls.slice(0, start).reverse()], CONTROLS_BUDGET);
    }
    const listing = shown.map((control) => control.line).join('\n') || '(no controls)';
    let notices =
      shown.length < controls.length
        ? `[controls: showing ${shown.length} of ${controls.length}. Read with a query to find the rest.]\n`
        : '';
    const fields = Number(state.files ?? 0);
    if (fields > 0)
      notices += `[file fields on this page: ${fields}. Attach files with an upload step${fields === 1 ? '; its ref may be left out' : ''}.]\n`;
    const text = String(state.text ?? '');
    const room = Math.max(MIN_TEXT, TREE_BUDGET - sent(listing) - sent(notices) - 200);
    let cut = text.length;
    while (cut > 0 && sent(text.slice(0, cut)) > room) cut = Math.floor(cut * 0.9);
    if (cut < text.length) notices += `[page text: showing the first ${cut} of ${text.length} characters]\n`;
    return { ...head, page: `${notices}${text.slice(0, cut)}\n\nControls:\n${listing}` };
  }

  // Where the controls in view begin: just after the last one above the visible part of the page. Controls come in
  // page order, which is mostly top to bottom, so a sample of them is enough.
  async function viewStart(controls: Control[]): Promise<number> {
    const step = Math.max(1, Math.ceil(controls.length / VIEW_PROBES));
    const sampled: number[] = [];
    for (let at = 0; at < controls.length; at += step) sampled.push(at);
    let boxes: AbResult[];
    try {
      boxes = await page.batch(
        sampled.map((at) => ['get', 'box', `@${(controls[at] as Control).node.ref}`]),
        { bail: false },
      );
    } catch {
      return 0;
    }
    let start = 0;
    sampled.forEach((at, index) => {
      const box = boxes[index]?.result as { y?: number; height?: number } | null | undefined;
      if (box?.height && Number(box.y ?? 0) + Number(box.height) <= 0) start = at + 1;
    });
    return Math.min(start, controls.length - 1);
  }

  // The element a number names in the page as it is now; a number that names nothing now is refused.
  async function control(ref: string, checks: boolean): Promise<{ node: Node; secret: boolean; type: string }> {
    const commands = [['snapshot', '-i']];
    if (checks)
      commands.push(
        ['is', 'enabled', `@${ref}`],
        ['get', 'attr', `@${ref}`, 'aria-disabled'],
        ['get', 'attr', `@${ref}`, 'type'],
      );
    const [snap, enabled, aria, type] = await batch(commands, false);
    const refs = (snap?.result?.refs ?? {}) as Record<string, unknown>;
    const node = findRef(parseTree(String(snap?.result?.snapshot ?? '')), ref);
    if (!snap?.success || !node || !(ref in refs)) throw new Settled(STALE);
    if (checks && (enabled?.result?.enabled === false || String(aria?.result?.value).toLowerCase() === 'true'))
      throw new Settled(DISABLED);
    const kind = String(type?.result?.value ?? '').toLowerCase();
    return { node, secret: kind === 'password', type: kind };
  }

  // Stops a press that pays, unless the person allowed exactly this one. The element has the focus as it is read; a
  // control that takes none is judged by its words in the snapshot.
  async function payGate(targetId: string, by: PressBy, node: Node | null, allowed?: Payment): Promise<void> {
    const press = page.press;
    if (!press) return;
    const look = async (): Promise<Payment | null> => {
      let facts: PressFacts | null;
      try {
        facts = await press(targetId, by);
      } catch {
        // Not readable: its words alone decide.
        facts = node && { url: '', name: node.name, sends: false, cardForm: false, text: '' };
      }
      if (!facts) return null;
      const [have, want] = [letters(facts.name), letters(node?.name ?? '')];
      if (node && !(have && want && (have.includes(want) || want.includes(have))))
        facts = { ...facts, name: node.name || facts.name.slice(0, 80), sends: node.role === 'button' };
      return paymentOf(facts);
    };
    let payment = await look();
    if (!payment) return;
    // A page may still be writing its total.
    if (!allowed || !samePayment(payment, allowed)) {
      await settle(1_500, 300);
      payment = await look();
    }
    if (payment && !(allowed && samePayment(payment, allowed))) throw new Pays(payment);
  }

  // The file field a site hides behind its own button or label: the one the label names, or the page's only one.
  async function fileField(ref: string): Promise<string | null> {
    const [named] = ref ? await page.batch([['get', 'attr', `@${ref}`, 'for']], { bail: false }) : [];
    const id = typeof named?.result?.value === 'string' ? named.result.value : '';
    const [found] = await page.batch([['eval', FILE_FIELD(id)]], { bail: false });
    const selector = found?.result?.result;
    return typeof selector === 'string' && selector ? selector : null;
  }

  // The files in ~/Downloads before a call, by name, to find what it downloaded: as the last call left them.
  async function downloadsNow(fresh = false): Promise<Map<string, number>> {
    const seen = page.downloadsSeen?.files;
    if (seen && !fresh) return new Map(seen);
    try {
      return new Map((await page.files()).downloads.map((file) => [file.name, file.mtime]));
    } catch {
      return new Map();
    }
  }

  // What arrived in ~/Downloads since `before`; a download still going on is waited for, 15 seconds at most.
  // `remember`: the folder as it is now becomes the next call's "before".
  async function downloaded(
    before: Map<string, number>,
    waitMs = DOWNLOAD_WAIT_MS,
    remember = true,
  ): Promise<Download[]> {
    const end = Date.now() + waitMs;
    for (;;) {
      let files: Files['downloads'];
      try {
        files = (await page.files()).downloads;
      } catch {
        return [];
      }
      // A partial file of a download that was going before the call is not this call's: Chrome finishes it.
      const partial = (name: string) => PARTIAL.test(name) || name.startsWith('.');
      const fresh = files.filter(
        (file) => before.get(file.name) !== file.mtime && !(partial(file.name) && before.has(file.name)),
      );
      // Chrome writes a hidden file first (.com.google.Chrome.…), then names it: still going, never listed.
      const going = fresh.some((file) => partial(file.name));
      if (!going || Date.now() >= end) {
        if (remember && page.downloadsSeen)
          page.downloadsSeen.files = new Map(files.map((file) => [file.name, file.mtime]));
        return fresh
          .filter((file) => !file.name.startsWith('.'))
          .sort((a, b) => a.mtime - b.mtime)
          .slice(0, MAX_DOWNLOADS)
          .map((file) => ({
            name: file.name.replace(PARTIAL, ''),
            path: `~/Downloads/${file.name}`,
            size: file.size,
            done: !PARTIAL.test(file.name),
          }));
      }
      await sleep(500);
    }
  }

  // Notes for the tabs a call's steps opened; more than three are closed as pop-ups.
  async function openedTabs(before: AbTab[]) {
    // Tabs a started browser is still restoring are not the page's.
    if (said.started || said.restarted) return;
    const known = new Set(before.map((tab) => tab.targetId));
    const fresh = (await tabsNow()).filter((tab) => tab.targetId && !known.has(tab.targetId));
    if (!fresh.length) return;
    if (fresh.length > MAX_NEW_TABS) {
      for (const tab of fresh) if (tab.tabId) await page.batch([['tab', 'close', tab.tabId]], { bail: false });
      said.notes.push(`The page opened ${fresh.length} tabs at once; they were closed as pop-ups.`);
      return;
    }
    const front = (await page.front()).front?.id;
    for (const tab of fresh) {
      const shown = `${JSON.stringify(String(tab.title ?? '').slice(0, 100))} at ${String(tab.url ?? '').slice(0, 300)}`;
      said.notes.push(
        tab.targetId === front
          ? `The page opened a new tab, now in front: ${shown}. The tab before it is still open (browser_tabs lists the tabs).`
          : `The page opened a tab behind this one: ${shown}.`,
      );
    }
  }

  // The page in front as the model reads it; a PDF is saved for reading instead.
  async function readFront(query?: string, settleMs = SETTLE_MS): Promise<BrowserAnswer> {
    const answer = await read(query, settleMs);
    const { type, ...rest } = answer;
    if (answer.url?.startsWith('chrome-error:') && answer.title === WARNING) return untrusted();
    if (type !== 'application/pdf' || !answer.url) return rest;
    const saved = await savePdf(answer.url);
    const note = saved
      ? `This page is a PDF, shown in the browser. A copy is saved as ${saved.path} (${sizeOf(saved.size)}): read it with computer_read.`
      : 'This page is a PDF, shown in the browser, and a copy could not be saved. Use the page’s own download button, or open its address again.';
    return { ok: true, url: answer.url, title: answer.title, page: note, ...(saved && { saved }) };
  }

  // Chrome's warning about a certificate. It is never given as a page: its “Proceed” is the person's to allow.
  async function untrusted(): Promise<BrowserAnswer> {
    const refused = { ok: false, untrusted: true as const, error: NOT_TRUSTED, page: NOT_TRUSTED };
    const at = URL.parse((await page.front()).front?.url ?? '');
    if (at?.protocol !== 'https:' || !page.certificate) return refused;
    const shown = await page.certificate(bareHost(at), at.port || '443').catch(() => null);
    // One that was allowed and is still refused has another problem, which allowing it again does not solve.
    if (!shown || shown.known === 'same') return refused;
    return {
      ...refused,
      certificate: { url: at.href, key: shown.key, ...(shown.known === 'other' && { changed: true as const }) },
    };
  }

  async function savePdf(url: string): Promise<SavedPdf | null> {
    // The folder as it is now: only the copy's own file is new. Other downloads stay for the call to name.
    const before = await downloadsNow(true);
    const known = page.saved?.get(url);
    if (known && before.has(known.path.slice('~/Downloads/'.length))) return known;
    await page.batch([['eval', SAVE_PAGE]], { bail: false });
    const end = Date.now() + DOWNLOAD_WAIT_MS;
    while (Date.now() < end) {
      const done = (await downloaded(before, 0, false)).find((file) => file.done);
      if (done) {
        const saved = { name: done.name, path: done.path, size: done.size };
        page.saved?.set(url, saved);
        // The copy is not a download for the next call to name.
        const seen = page.downloadsSeen?.files;
        if (seen) {
          const file = (await page.files().catch(() => null))?.downloads.find((each) => each.name === done.name);
          if (file) seen.set(file.name, file.mtime);
        }
        return saved;
      }
      await sleep(300);
    }
    return null;
  }

  const notDone = (left: number) =>
    left === 1 ? 'The step after it was not done.' : `The ${left} steps after it were not done.`;

  async function act(steps: BrowserStep[]): Promise<BrowserAnswer> {
    const wrong = wrongSteps(steps);
    if (wrong) return { ok: false, error: wrong, completed: 0, uncertain: false };
    const attached = await attach();
    if (typeof attached === 'string') return { ok: false, error: attached, completed: 0, uncertain: false, ...extra() };
    if (internal(attached.url)) return { ok: false, error: INTERNAL, completed: 0, uncertain: false, ...extra() };
    // Chrome's warning about a certificate takes no step: its “Proceed” is the person's to allow. A site may have the
    // same title, so the page itself is asked.
    if (attached.title === WARNING && !attached.question) {
      const now = await readFront(undefined, 0);
      if (now.untrusted) return { ...now, completed: 0, uncertain: false, ...extra() };
    }
    // An open question comes first: only an answer step can go on.
    let asked = attached.question;
    if (asked && steps[0]?.kind !== 'answer')
      return {
        ok: false,
        url: attached.url,
        title: attached.title,
        error: questionText(asked),
        question: asked,
        completed: 0,
        uncertain: false,
        ...extra(),
      };
    const downloadsBefore = await downloadsNow();
    const targets: (StepTarget | null)[] = [];
    let completed = 0;
    let uncertain = false;
    let typed = false;
    // The page as it is now, with what arrived and what the call met. With a question open, the page cannot be read.
    const after = async (answer: BrowserAnswer, settleMs: number): Promise<BrowserAnswer> => {
      await openedTabs(attached.tabs).catch(() => {});
      const restartedBefore = said.restarted || said.started;
      let now: BrowserAnswer;
      try {
        const front = await attach();
        if (typeof front === 'string') now = {} as BrowserAnswer;
        else if (front.question) now = { ok: false, url: front.url, title: front.title, question: front.question };
        else {
          // A tab that hangs is left alone here: the press before may have sent a payment, still on its way.
          const calm = settleMs ? await settle(settleMs, typed ? TYPING_PAUSE_MS : 0) : true;
          now = {
            ...(await readFront(undefined, 0)),
            ...(!calm && { loading: true as const }),
          };
        }
      } catch {
        now = {} as BrowserAnswer;
      }
      if ((said.restarted || said.started) && !restartedBefore)
        said.notes.push(
          'The browser stopped after your steps and was started again, so the page may not show their result. Do not repeat them: read the page to check.',
        );
      // Listed after the read, so that a download the site prepared first is found; a PDF's copy is named once.
      const downloads = (await downloaded(downloadsBefore)).filter((file) => file.path !== now.saved?.path);
      const asking = now.question;
      return {
        ...now,
        ...answer,
        ...(asking && { question: asking }),
        completed,
        targets,
        ...(downloads.length > 0 && { downloads }),
        ...extra(),
      };
    };
    // A question the steps made the page ask stops them: the rest are not done.
    const stopped = async (now: Question): Promise<BrowserAnswer> => {
      const left = steps.length - completed;
      return after(
        {
          ok: left === 0,
          uncertain: false,
          question: now,
          ...(left > 0 && { error: `${questionText(now)} ${notDone(left)}` }),
        },
        0,
      );
    };
    try {
      const started = Date.now();
      for (const step of steps) {
        if (Date.now() - started > ACT_LIMIT_MS) throw new Settled(OUT_OF_TIME);
        if (step.kind === 'answer') {
          asked ??= await question();
          if (!asked) throw new Settled(NO_QUESTION);
          targets.push({ role: 'dialog', name: asked.message });
          uncertain = true;
          await batch([
            step.choice === 'ok'
              ? ['dialog', 'accept', ...(step.text !== undefined ? [step.text] : [])]
              : ['dialog', 'dismiss'],
          ]);
          asked = null;
        } else if (step.kind === 'press') {
          targets.push(null);
          const by = /^(numpad)?(enter|return)$/i.test(step.key.trim())
            ? 'enter'
            : /^(space| )$/i.test(step.key)
              ? 'space'
              : null;
          if (by) await payGate(attached.id, by, null, step.pay);
          uncertain = true;
          await batch([['press', step.key]]);
        } else if (step.kind === 'upload') {
          // The file field by its number, through the button or label a site shows for it, or the page's only one.
          let field: string | null;
          if (step.ref) {
            const { node, type } = await control(step.ref, true);
            targets.push({ role: node.role, name: node.name });
            field = type === 'file' ? `@${step.ref}` : await fileField(step.ref);
          } else {
            targets.push(null);
            field = await fileField('');
          }
          if (!field) throw new Settled(NOT_FILE_FIELD);
          const { paths } = await page.files(step.paths);
          const missing = paths.find((file) => file.missing);
          if (missing) throw new Settled(`There is no file ${missing.path} on your computer, so nothing was attached.`);
          const big = paths.find((file) => !file.missing && file.size > UPLOAD_MAX_BYTES);
          if (big) throw new Settled(`${big.path} is larger than 100 MB, so nothing was attached.`);
          uncertain = true;
          await batch([['upload', field, ...paths.map((file) => file.path)]]);
        } else if (step.kind === 'secret') {
          const { node, secret } = await control(step.ref, true);
          targets.push({ role: node.role, name: node.name, ...(secret && { secret: true as const }) });
          if (!page.secret) throw new Settled(NO_SECRETS);
          await batch([['focus', `@${step.ref}`]]);
          uncertain = true;
          const { value, sites, hidden, code, inFrames, http, card, document } = step;
          const date = document?.date;
          if (hidden) page.typed?.set(plainText(value), Date.now());
          // A day, month or year alone is an everyday number: only the box itself hides it.
          if (date && date.length > 4) page.typed?.set(plainText(dateText(value, date)), Date.now());
          const filled = await page.secret(attached.id, {
            value,
            sites,
            hidden,
            ...(code && { code }),
            ...(inFrames && { inFrames }),
            ...(http && { http }),
            ...(card && { card }),
            ...(document && { document }),
          });
          // A site may take a code as its last character arrives and clear the box: it may have been used.
          if (!filled.ok && code && filled.reason === 'notKept') throw new Error(CODE_NOT_KEPT);
          if (!filled.ok) throw new Settled(secretRefusal(filled, step));
          typed = true;
        } else {
          const { node, secret } = await control(step.ref, step.kind !== 'click');
          targets.push({ role: node.role, name: node.name, ...(secret && { secret: true as const }) });
          const select = nativeOptions(node).length > 0;
          // A line break typed into a box sends its form, as Enter does.
          const enters = step.kind === 'type' && /[\r\n]/.test(step.text);
          if (page.press && !select && (enters || (step.kind === 'click' && !NOT_PRESSED.has(node.role)))) {
            await page.batch([['focus', `@${step.ref}`]], { bail: false });
            await payGate(
              attached.id,
              enters ? 'enter' : 'click',
              enters ? null : node,
              'pay' in step ? step.pay : undefined,
            );
          }
          uncertain = true;
          if (step.kind === 'click') await batch([[select ? 'focus' : 'click', `@${step.ref}`]]);
          else if (step.kind === 'fill' && select) await batch([['select', `@${step.ref}`, step.text]]);
          else {
            // What the field holds: its value, or the text of a rich-text box, which has none.
            const [, value, text] = await batch(
              [
                step.kind === 'fill'
                  ? ['fill', `@${step.ref}`, step.text]
                  : ['type', `@${step.ref}`, '--clear', '--', step.text],
                ['get', 'value', `@${step.ref}`],
                ['get', 'text', `@${step.ref}`],
              ],
              true,
            );
            const held = String(value?.result?.value || text?.result?.text || '');
            const part = node.role === 'spinbutton' && !value?.result?.value;
            if (step.text.trim() && (part ? EMPTY_PART.test(held) : !held)) throw new NotKept(NOT_KEPT);
            // A field that formats its text (spaces, dashes) has kept it when its letters and digits are the same.
            if (step.kind === 'fill' && !part && step.text.trim() && letters(held) !== letters(step.text))
              throw new Error(NOT_KEPT);
          }
          typed = step.kind !== 'click' && !select;
        }
        completed++;
        uncertain = false;
        // A question stops the steps, unless the next one answers it.
        asked = await question();
        if (asked && steps[completed]?.kind !== 'answer') return await stopped(asked);
      }
      return await after({ ok: true, uncertain: false }, ACT_SETTLE_MS);
    } catch (error) {
      if (error instanceof Pays) return after({ ok: false, error: PAYS, payment: error.payment, uncertain: false }, 0);
      let message = error instanceof Error ? error.message : String(error);
      // A step whose page asked a question while it ran was done; the question stops the rest.
      const now = /dialog/i.test(message) ? await question().catch(() => null) : null;
      if (now) {
        completed++;
        return stopped(now);
      }
      const certain = error instanceof Settled || error instanceof NotKept;
      if (!certain && timedOut(message)) message = didNotAnswer(message);
      // The page as it is goes with the reason.
      return after({ ok: false, error: message, uncertain: certain ? false : uncertain }, certain ? 0 : ACT_SETTLE_MS);
    }
  }

  // `trust`: the key of the certificate that the person allowed for this address.
  async function open(url: string, trust?: string): Promise<BrowserAnswer> {
    const wrong = checkUrl(url);
    if (wrong) return { ok: false, error: wrong };
    if (trust) {
      const at = new URL(url);
      if (!(await page.trust?.(bareHost(at), at.port || '443', trust))?.trusted)
        return { ok: false, error: STILL_LOADING, ...extra() };
    }
    const front = await page.front();
    noteFront(front);
    if (!front.answering) return { ok: false, error: NOT_STARTED, ...extra() };
    const downloadsBefore = await downloadsNow();
    let failure = '';
    if (!front.front) await batch([['tab', 'new', url]], false);
    else {
      const attached = await attach();
      if (typeof attached !== 'string' && attached.question)
        return { ok: false, error: questionText(attached.question), question: attached.question, ...extra() };
      // A page that does not finish loading in time is still read, as it is.
      const [opened] = await page.batch([['open', url]], { bail: false });
      failure = String(opened?.error ?? '');
    }
    // Leaving a page can make it ask ("Leave site?").
    const asked = await question();
    if (asked) return { ok: false, error: questionText(asked), question: asked, ...extra() };
    if (failure.includes('ERR_INVALID_AUTH_CREDENTIALS')) return { ok: false, error: ASKS_PASSWORD, ...extra() };
    if (NO_START.test(failure)) {
      const waiting = (await page.front()).front;
      if (waiting) await page.stop?.(waiting.id);
      return { ok: false, error: NO_ANSWER, ...extra() };
    }
    const answer = await readFront();
    if (answer.untrusted) return { ...answer, ...extra() };
    if (answer.url?.startsWith('chrome-error:')) return { ok: false, error: NOT_LOADED, ...extra() };
    const downloads = answer.saved ? [] : await downloaded(downloadsBefore);
    return { ...answer, ...(downloads.length > 0 && { downloads }), ...extra() };
  }

  async function readPage(query?: string): Promise<BrowserAnswer> {
    const attached = await attach();
    if (typeof attached === 'string') return { ok: false, error: attached, ...extra() };
    if (attached.question)
      return {
        ok: false,
        url: attached.url,
        title: attached.title,
        error: questionText(attached.question),
        question: attached.question,
        ...extra(),
      };
    if (internal(attached.url)) return { ok: false, error: INTERNAL, ...extra() };
    try {
      return { ...(await unhung(attached.id, () => readFront(query?.trim() || undefined))), ...extra() };
    } catch (error) {
      // A page that does not answer: Chrome is restarted once and the page read again.
      const message = error instanceof Error ? error.message : String(error);
      if (said.restarted && timedOut(message))
        throw new Final(
          `${message.trim().replace(/([^.!?])$/, '$1.')} The page does not answer even after a restart: open another address with browser_open, or close its tab with browser_tabs.`,
        );
      if (said.restarted || !timedOut(message)) throw error;
      noteFront(await page.restart());
      said.restarted = true;
      return readPage(query);
    }
  }

  // The tabs: list them, bring one to the front, or close one. A tab's id is the start of Chrome's own, which stays
  // the same while the tab is open.
  async function tabs(action: 'list' | 'switch' | 'close', id?: string): Promise<BrowserAnswer> {
    const attached = await attach();
    if (typeof attached === 'string') return { ok: false, error: attached, ...extra() };
    const shown = (tab: AbTab, front?: string): Tab => ({
      id: String(tab.targetId ?? '').slice(0, 8),
      title: String(tab.title ?? '').slice(0, 200),
      url: String(tab.url ?? '').slice(0, 500),
      front: tab.targetId === front,
    });
    const listed = async () => {
      const front = (await page.front()).front?.id;
      return (await tabsNow()).map((tab) => shown(tab, front));
    };
    if (action === 'list') return { ok: true, tabs: await listed(), ...extra() };
    const wanted = String(id ?? '')
      .trim()
      .toUpperCase();
    const tab =
      wanted.length >= 8
        ? attached.tabs.find((each) =>
            String(each.targetId ?? '')
              .toUpperCase()
              .startsWith(wanted),
          )
        : undefined;
    if (!tab?.tabId)
      return {
        ok: false,
        error: `There is no tab ${JSON.stringify(id ?? '')}. The tabs are listed below.`,
        tabs: await listed(),
        ...extra(),
      };
    const which = shown(tab);
    if (action === 'close') {
      if (attached.tabs.length <= 1) return { ok: false, error: LAST_TAB, tab: which, ...extra() };
      await batch([['tab', 'close', tab.tabId]]);
      return { ok: true, tab: which, tabs: await listed(), ...extra() };
    }
    if (attached.question)
      return { ok: false, error: questionText(attached.question), question: attached.question, ...extra() };
    await batch([['tab', tab.tabId]]);
    const answer = await readPage();
    return { ...answer, tab: { ...which, front: true } };
  }

  // A failure that the page's answer did not come back from is an answer too.
  const failing =
    <A extends unknown[]>(work: (...args: A) => Promise<BrowserAnswer>) =>
    async (...args: A): Promise<BrowserAnswer> => {
      try {
        return await work(...args);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const final = error instanceof Final || !timedOut(message);
        return { ok: false, error: final ? message : didNotAnswer(message), ...extra() };
      }
    };

  return { open: failing(open), read: failing(readPage), act: failing(act), tabs: failing(tabs) };
}
