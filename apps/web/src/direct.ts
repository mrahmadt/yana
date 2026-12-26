import type { DirectAccess } from '@app/contracts';
import type { DirectPin } from './phone/bridge';

// The direct way at home: on the server's own network the phone and desktop apps send requests straight to the server
// instead of through Yana Cloud. The page's own address stays the address: the direct way is used only after a check,
// and the first request that fails on it turns it off until the next check. A browser cannot accept the server's own
// certificate, so there it is never on.

// A check that passed. A failure counts only against the check it was made under: one from before the phone slept says
// nothing about now.
export type Way = { url: string; token: string };

// How often a check runs while the direct way is off.
const AGAIN_MS = 5 * 60_000;
// The server gives a new token once less than half of the old one's 12 hours is left.
const RENEW_BEFORE_MS = 6 * 60 * 60_000;
const PING_MS = 1500;
// Until the answer of a read begins. A send has no limit: some take minutes (a plugin's review, a chat made shorter),
// and one that is cut off while the server works would look failed and be sent twice.
export const ANSWER_MS = 15_000;
// After this long without anything from the server, a send tries the way first: away from home it would hang for minutes.
const QUIET_MS = 5000;

let way: Way | null = null;
// The network may have changed: requests take the page's own address until the check has ended.
let doubted = false;
// False once the app has said that it does not know the call: an older version.
let appKnows = true;
// When something last came by the direct way.
let heardAt = 0;
let again = () => {};
const followers = new Set<() => void>();

function set(next: Way | null) {
  way = next;
  for (const follower of [...followers]) follower();
}

// The direct way for this request, or null for the page's own address. Signing in and out works with cookies, which
// only that address has.
export function directWay(path: string): Way | null {
  return doubted || /^\/api\/(auth|sign-in)\//.test(path) ? null : way;
}

// Calls back when the direct way may have turned on or off.
export function followDirect(follower: () => void): () => void {
  followers.add(follower);
  return () => {
    followers.delete(follower);
  };
}

export function directFailed(used: Way) {
  if (used === way) set(null);
}

export function heardDirect() {
  heardAt = Date.now();
}

export async function sendDirect({ url, token }: Way, path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(url + path, {
    ...init,
    headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${token}` },
    credentials: 'omit',
  });
  heardDirect();
  return response;
}

async function within<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), ms);
  try {
    return await run(limit.signal);
  } finally {
    clearTimeout(timer);
  }
}

const works = (tried: Way) =>
  within(PING_MS, (signal) => sendDirect(tried, '/api/direct/ping', { signal })).then(
    (ping) => ping.ok,
    () => false,
  );

// The answer by the direct way, or null when the page's own address is to be asked. Throws when a send failed: the
// server may have done it, so it is never sent again by itself.
export async function fetchDirect(used: Way, path: string, init: RequestInit): Promise<Response | null> {
  const read = init.method === 'GET';
  // Nothing is sent yet, so the page's own address can still take it.
  if (!read && Date.now() - heardAt > QUIET_MS && !(await works(used))) {
    directFailed(used);
    return null;
  }
  try {
    const response = await (read
      ? within(ANSWER_MS, (signal) => sendDirect(used, path, { ...init, signal }))
      : sendDirect(used, path, init));
    // The server no longer knows the token, as after a restart. It refuses before it does anything, so a send may be
    // repeated too.
    if (response.status !== 401) return response;
  } catch (error) {
    directFailed(used);
    if (!read) throw error;
    return null;
  }
  directFailed(used);
  return null;
}

// How the page tells its app which certificate to accept. Undefined in a browser and in an older Yana Desktop.
function tellApp(): ((pin: DirectPin | null) => Promise<null>) | undefined {
  const { yanaPhone, yanaShell } = window;
  return yanaPhone ? (pin) => yanaPhone.call('direct', pin) : yanaShell?.direct;
}

// Checks now, as when the network has changed.
export const recheckDirect = () => again();

// From when the person is let in until the returned function is called, which forgets the token.
export function startDirect(): () => void {
  let stopped = false;
  let checking = false;
  // A check was asked for while another ran, whose result may be from before the network changed.
  let asked = false;
  let renewAt = 0;

  async function find(tell: (pin: DirectPin | null) => Promise<null>): Promise<Way | null> {
    const access = await within(ANSWER_MS, async (signal) => {
      const response = await fetch('/api/direct', { credentials: 'same-origin', cache: 'no-store', signal });
      if (!response.ok) throw new Error(String(response.status));
      return (await response.json()) as DirectAccess;
    });
    if (stopped) return null;
    try {
      await tell(access.url === null ? null : { url: access.url, key: access.key });
    } catch {
      appKnows = false;
      return null;
    }
    if (access.url === null || stopped) return null;
    const found = { url: access.url, token: access.token };
    renewAt = Date.parse(access.expiresAt) - RENEW_BEFORE_MS;
    return (await works(found)) ? found : null;
  }

  async function check() {
    const tell = tellApp();
    if (checking || !appKnows || !tell || window.location.protocol !== 'https:') return;
    checking = true;
    let found: Way | null;
    do {
      asked = false;
      found = await find(tell).catch(() => null);
    } while (asked && appKnows && !stopped);
    checking = false;
    if (stopped) return;
    doubted = false;
    set(found);
  }

  const recheck = () => {
    doubted = way !== null;
    asked = checking;
    void check();
  };
  const seen = () => {
    if (document.visibilityState === 'visible') recheck();
  };
  // Android tells of a move from Wi-Fi to mobile data only here. It also reports each change of speed, which says
  // nothing.
  const network = (navigator as { connection?: EventTarget & { type?: string } }).connection;
  let networkType = network?.type;
  const moved = () => {
    if (network?.type === networkType) return;
    networkType = network?.type;
    recheck();
  };
  // Also renews the token. At this pace a token that the server gives again, or a wrong clock, makes no loop.
  const timer = setInterval(() => {
    if (!way || Date.now() >= renewAt) void check();
  }, AGAIN_MS);
  window.addEventListener('online', recheck);
  window.addEventListener('yana-phone', recheck);
  document.addEventListener('visibilitychange', seen);
  network?.addEventListener('change', moved);
  again = recheck;
  void check();

  return () => {
    stopped = true;
    way = null;
    doubted = false;
    again = () => {};
    clearInterval(timer);
    window.removeEventListener('online', recheck);
    window.removeEventListener('yana-phone', recheck);
    document.removeEventListener('visibilitychange', seen);
    network?.removeEventListener('change', moved);
  };
}
