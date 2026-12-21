// The assistant's browser tools: the Chrome on its computer's screen, driven through agent-browser (yana-page in the
// image). The page is read as text with numbered controls; steps act on those numbers. Rules: a number must still name
// an element of the page as it is now, else the step is refused with nothing done; a step that failed in a way that may
// have done something is never done again; a read fits in a fixed size; password values are never shown.

// One answer of agent-browser's batch, in the order of the commands.
export type AbResult = { success: boolean; error: string | null; result: Record<string, unknown> | null };
// The tab in front of the computer's Chrome, and whether Chrome had to be started.
export type Front = { started: boolean; answering: boolean; front: { id: string; url: string; title: string } | null };

export type Page = {
  front(): Promise<Front>;
  // Runs agent-browser commands in order; with `bail`, stops at the first that fails.
  batch(commands: string[][], options?: { bail?: boolean }): Promise<AbResult[]>;
  sleep?(ms: number): Promise<void>;
};

export type BrowserStep =
  | { kind: 'click'; ref: string }
  | { kind: 'fill'; ref: string; text: string }
  | { kind: 'type'; ref: string; text: string }
  | { kind: 'press'; key: string };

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
  // Chrome was not running and was started again.
  started?: true;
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
export const OUT_OF_TIME = 'The steps took too long, so the rest were not done. Read the page before going on.';
// Added when the page did not answer: a dialog of the page stops its scripts.
export const DIALOG_HINT =
  'The page may be showing a dialog (an alert or a question). Close it with the screen tools, or call computer_needs_you.';
// An act stops starting new steps after this long, so that its answer comes back in time.
const ACT_LIMIT_MS = 150_000;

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
    const { kind, ref, text, key } = step as Record<string, unknown>;
    if (!['click', 'fill', 'type', 'press'].includes(String(kind)))
      return `${at} needs kind: click, fill, type or press.`;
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

const withHint = (message: string) =>
  /time(d)? ?out|did not answer|timeout/i.test(message)
    ? `${message.trim().replace(/([^.!?])$/, '$1.')} ${DIALOG_HINT}`
    : message;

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
  text: (document.body?.innerText || '').slice(0, ${PAGE_TEXT_MAX}),
  masked: [...document.querySelectorAll('input, textarea')]
    .filter((el) => el.value && (el.type === 'password' || getComputedStyle(el).webkitTextSecurity !== 'none'))
    .map((el) => el.value),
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

type PageState = { url?: string; title?: string; ready?: string; text?: string; masked?: string[] };

// A refusal or failure of a step.
class Settled extends Error {}
class NotKept extends Error {}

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

  // The tab in front, with agent-browser moved onto it. A started browser is said so.
  async function attach(): Promise<{ url: string; started: boolean } | string> {
    const front = await page.front();
    if (!front.answering) return NOT_STARTED;
    if (!front.front) return NO_TAB;
    const [list] = await batch([['tab', 'list']]);
    const tabs = (list?.result?.tabs ?? []) as { active?: boolean; tabId?: string; targetId?: string }[];
    const mine = tabs.find((tab) => tab.active);
    if (mine?.targetId !== front.front.id) {
      const wanted = tabs.find((tab) => tab.targetId === front.front?.id);
      if (wanted?.tabId) await batch([['tab', wanted.tabId]]);
    }
    return { url: front.front.url, started: front.started };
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

  async function read(query?: string, settleMs = SETTLE_MS): Promise<BrowserAnswer> {
    const settled = settleMs > 0 ? await settle(settleMs) : true;
    const [stateAnswer, snap] = await batch([['eval', PAGE_STATE], ['snapshot']]);
    const state = (stateAnswer?.result?.result ?? {}) as PageState;
    const roots = parseTree(String(snap?.result?.snapshot ?? ''));
    const masked = new Set((state.masked ?? []).filter(Boolean));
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
        if (value !== null && (masked.has(value) || /^•+$/.test(value))) value = null;
        let line = `${'  '.repeat(depth)}- ${node.role}`;
        if (node.name) line += ` ${JSON.stringify(node.name.slice(0, 100))}`;
        line += ` [${node.attrs}]${node.extra}`;
        if (value) line += `: ${value.slice(0, 100)}`;
        const { options, total } = optionsOf(node);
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
    const head = { ok: true, url, title, ...(!settled && { loading: true as const }) };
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
  async function control(ref: string, checks: boolean): Promise<{ node: Node; secret: boolean }> {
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
    return { node, secret: String(type?.result?.value).toLowerCase() === 'password' };
  }

  async function act(steps: BrowserStep[]): Promise<BrowserAnswer> {
    const wrong = wrongSteps(steps);
    if (wrong) return { ok: false, error: wrong, completed: 0, uncertain: false };
    const attached = await attach();
    if (typeof attached === 'string') return { ok: false, error: attached, completed: 0, uncertain: false };
    if (internal(attached.url)) return { ok: false, error: INTERNAL, completed: 0, uncertain: false };
    const restarted = attached.started ? { started: true as const } : {};
    const targets: (StepTarget | null)[] = [];
    let completed = 0;
    let uncertain = false;
    let typed = false;
    try {
      const started = Date.now();
      for (const step of steps) {
        if (Date.now() - started > ACT_LIMIT_MS) throw new Settled(OUT_OF_TIME);
        if (step.kind === 'press') {
          targets.push(null);
          uncertain = true;
          await batch([['press', step.key]]);
        } else {
          const { node, secret } = await control(step.ref, step.kind !== 'click');
          targets.push({ role: node.role, name: node.name, ...(secret && { secret: true as const }) });
          const select = nativeOptions(node).length > 0;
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
            if (step.text.trim() && !held) throw new NotKept(NOT_KEPT);
            // A field that formats its text (spaces, dashes) has kept it when its letters and digits are the same.
            if (step.kind === 'fill' && step.text.trim() && letters(held) !== letters(step.text))
              throw new Error(NOT_KEPT);
          }
          typed = step.kind !== 'click' && !select;
        }
        completed++;
        uncertain = false;
      }
      const busy = !(await settle(ACT_SETTLE_MS, typed ? TYPING_PAUSE_MS : 0));
      const after = await read(undefined, 0);
      return { ...after, ...(busy && { loading: true as const }), completed, uncertain: false, targets, ...restarted };
    } catch (error) {
      const message = withHint(error instanceof Error ? error.message : String(error));
      const certain = error instanceof Settled || error instanceof NotKept;
      // The page as it is goes with the reason.
      const after = await read(undefined, certain ? 0 : ACT_SETTLE_MS).catch(() => ({}) as BrowserAnswer);
      return {
        ...after,
        ok: false,
        error: message,
        completed,
        uncertain: certain ? false : uncertain,
        targets,
        ...restarted,
      };
    }
  }

  async function open(url: string): Promise<BrowserAnswer> {
    const wrong = checkUrl(url);
    if (wrong) return { ok: false, error: wrong };
    const front = await page.front();
    if (!front.answering) return { ok: false, error: NOT_STARTED };
    const started = front.started ? { started: true as const } : {};
    if (!front.front) await batch([['tab', 'new', url]], false);
    else {
      await attach();
      // A page that does not finish loading in time is still read, as it is.
      await page.batch([['open', url]], { bail: false });
    }
    const answer = await read();
    if (answer.url?.startsWith('chrome-error:')) return { ok: false, error: NOT_LOADED, ...started };
    return { ...answer, ...started };
  }

  async function readPage(query?: string): Promise<BrowserAnswer> {
    const attached = await attach();
    if (typeof attached === 'string') return { ok: false, error: attached };
    if (internal(attached.url)) return { ok: false, error: INTERNAL };
    const answer = await read(query?.trim() || undefined);
    return { ...answer, ...(attached.started && { started: true as const }) };
  }

  // A failure that the page's answer did not come back from names the way on.
  const failing =
    <A extends unknown[]>(work: (...args: A) => Promise<BrowserAnswer>) =>
    async (...args: A): Promise<BrowserAnswer> => {
      try {
        return await work(...args);
      } catch (error) {
        return { ok: false, error: withHint(error instanceof Error ? error.message : String(error)) };
      }
    };

  return { open: failing(open), read: failing(readPage), act: failing(act) };
}
