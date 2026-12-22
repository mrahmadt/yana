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
};
export type SecretResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'https' | 'site' | 'focus' | 'kind' | 'locked' | 'notKept' | 'option' | 'depth';
      host?: string;
    };

// How deep the field's frame may be.
const MAX_FRAMES = 4;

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
    const host = saved.hostname.replace(/^www\\./, '');
    if (page.hostname === saved.hostname || page.hostname === host || page.hostname.endsWith('.' + host)) return true;
  }
  return false;
}`;
export const onSite = new Function(`return ${ON_SITE}`)() as (url: string, sites: string[]) => boolean;

// Whether the document is on HTTPS; with `http`, a page on the computer itself may go without.
const SECURE = `function (http) {
  return location.protocol === 'https:' ||
    (http && location.protocol === 'http:' && (location.hostname === '127.0.0.1' || location.hostname === 'localhost'));
}`;

// The focused element of a document, through open shadow roots.
const FOCUSED = `(() => {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  return el;
})()`;

// Runs in the field's frame, with the focused element as \`this\`. One step: the site, the field, the value.
const FILL = `function (sites, value, hidden, http) {
  const host = location.host;
  if (!(${SECURE})(http)) return { ok: false, reason: 'https', host };
  if (!(${ON_SITE})(location.href, sites)) return { ok: false, reason: 'site', host };
  const events = (el) => {
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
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
const TOP = `(${SECURE})`;

type Answer = {
  id?: number;
  method?: string;
  sessionId?: string;
  result?: unknown;
  error?: { message: string };
  params?: unknown;
};

// A connection to one tab of the computer's Chrome, through `tunnel` (a byte stream to its debugging port).
async function connect(tunnel: Duplex, targetId: string, timeoutMs: number) {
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

type Remote = { result: { objectId?: string; value?: unknown; subtype?: string }; exceptionDetails?: unknown };

// Fills the element that has the focus in the tab `targetId`, following the focus into frames. `http`: a test setting
// that lets a page on this computer itself (127.0.0.1) go without HTTPS.
export async function fillFocused(
  open: () => Promise<Duplex>,
  targetId: string,
  fill: SecretFill,
  options: { http?: boolean; timeoutMs?: number } = {},
): Promise<SecretResult> {
  const http = options.http === true;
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
          { expression: `${TOP}(${http})`, contextId, returnByValue: true },
          sessionId,
        );
        if (top.result.value !== true) return { ok: false, reason: 'https' };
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
          arguments: [{ value: fill.sites }, { value: fill.value }, { value: fill.hidden }, { value: http }],
          returnByValue: true,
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
