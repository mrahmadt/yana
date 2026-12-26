import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The interface's text is not needed here, and loading it would take seconds of the first test's time.
vi.mock('./i18n', () => ({ i18n: { t: (key: string) => key } }));
vi.mock('./i18n/said', () => ({ saidText: ({ message }: { message: string }) => message }));

const HOME = 'https://192.168.1.10:3443';
const KEY = 'a'.repeat(64);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

type Call = { url: string; init: RequestInit };
let calls: Call[];
let bridge: { name: string; args: unknown }[];
let page: { window: EventTarget; document: EventTarget & { visibilityState: string } };
// What the server answers: `cloud` at the page's own address, `home` straight.
let cloud: (path: string, init: RequestInit) => Response | Promise<Response>;
let home: (path: string, init: RequestInit) => Response | Promise<Response>;
let access: () => Response;
let stop = () => {};

const given = (token = 'token', hours = 12) =>
  Response.json({ url: HOME, key: KEY, token, expiresAt: new Date(Date.now() + hours * HOUR).toISOString() });

const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const sent = () => calls.map(({ url }) => url);
const asked = () => sent().filter((url) => url === '/api/direct').length;
const header = (call: Call | undefined, name: string) => new Headers(call?.init.headers).get(name);

// No answer, until the request is given up.
const silence = (init: RequestInit) =>
  new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
const broken = () => {
  throw new TypeError('Failed to fetch');
};

function stubPage(more: object, protocol = 'https:') {
  const window = Object.assign(new EventTarget(), { location: { protocol }, ...more });
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  page = { window, document };
}

const phone = (
  call = async (name: string, args: unknown): Promise<null> => {
    bridge.push({ name, args });
    return null;
  },
) => ({ yanaPhone: { platform: 'ios', version: '1', call } });

// Each test loads the modules again, as a page that has just been opened.
async function open() {
  vi.resetModules();
  const { api, warmUp } = await import('./api');
  const direct = await import('./direct');
  return { api, warmUp, ...direct };
}

// The app at home, after its first check.
async function atHome() {
  stubPage(phone());
  const opened = await open();
  stop = opened.startDirect();
  await wait();
  expect(opened.directWay('/api/me')).toEqual({ url: HOME, token: 'token' });
  calls = [];
  return opened;
}

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  bridge = [];
  access = given;
  cloud = () => Response.json({ by: 'cloud' });
  home = () => Response.json({ by: 'home' });
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.startsWith(HOME)) return home(url.slice(HOME.length), init);
    return url === '/api/direct' ? access() : cloud(url, init);
  });
});

afterEach(() => {
  stop();
  stop = () => {};
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the check', () => {
  it('asks through the page’s address, tells the app the key, tries the way and then uses it', async () => {
    stubPage(phone());
    const { api, startDirect } = await open();
    stop = startDirect();
    await wait();
    expect(sent()).toEqual(['/api/direct', `${HOME}/api/direct/ping`]);
    expect(bridge).toEqual([{ name: 'direct', args: { url: HOME, key: KEY } }]);
    await expect(api('POST', '/api/chats/1/messages', { text: 'hi' })).resolves.toEqual({ by: 'home' });
    const call = calls.at(-1);
    expect(call?.url).toBe(`${HOME}/api/chats/1/messages`);
    expect(call?.init).toMatchObject({ method: 'POST', credentials: 'omit', body: '{"text":"hi"}' });
    expect(header(call, 'authorization')).toBe('Bearer token');
    expect(header(call, 'content-type')).toBe('application/json');
  });

  it('works the same with Yana Desktop', async () => {
    const direct = vi.fn(async () => null);
    stubPage({ yanaShell: { notify: async () => false, direct } });
    const { startDirect, directWay } = await open();
    stop = startDirect();
    await wait();
    expect(direct).toHaveBeenCalledWith({ url: HOME, key: KEY });
    expect(directWay('/api/me')).not.toBeNull();
  });

  it.each([
    ['a browser', {}, 'https:'],
    ['an older Yana Desktop', { yanaShell: { notify: async () => false } }, 'https:'],
    ['a page that is not https', phone(), 'http:'],
  ])('never asks in %s', async (_name, more, protocol) => {
    stubPage(more, protocol);
    const { startDirect } = await open();
    stop = startDirect();
    page.window.dispatchEvent(new Event('online'));
    await wait(HOUR);
    expect(calls).toEqual([]);
    expect(bridge).toEqual([]);
  });

  it('stays off for good in an older phone app, which does not know the call', async () => {
    const call = vi.fn(async () => {
      throw new Error('This version of the app does not know direct');
    });
    stubPage(phone(call));
    const { startDirect } = await open();
    stop = startDirect();
    await wait(HOUR);
    page.window.dispatchEvent(new Event('online'));
    await wait();
    expect(call).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual(['/api/direct']);
  });

  it('tells the app when there is no direct way, and asks again every five minutes', async () => {
    access = () => Response.json({ url: null });
    stubPage(phone());
    const { startDirect, directWay } = await open();
    stop = startDirect();
    await wait();
    expect(bridge).toEqual([{ name: 'direct', args: null }]);
    await wait(5 * MINUTE - 1);
    expect(asked()).toBe(1);
    access = given;
    await wait(1);
    expect(asked()).toBe(2);
    expect(directWay('/api/me')).not.toBeNull();
  });

  it('gives up after 1.5 seconds without an answer', async () => {
    home = (_path, init) => silence(init);
    stubPage(phone());
    const { api, startDirect, directWay } = await open();
    stop = startDirect();
    await wait(1499);
    expect(calls.at(-1)?.init.signal?.aborted).toBe(false);
    await wait(1);
    expect(calls.at(-1)?.init.signal?.aborted).toBe(true);
    expect(directWay('/api/me')).toBeNull();
    await expect(api('GET', '/api/me')).resolves.toEqual({ by: 'cloud' });
  });

  it('runs one at a time', async () => {
    home = (_path, init) => silence(init);
    stubPage(phone());
    const { startDirect, recheckDirect } = await open();
    stop = startDirect();
    page.window.dispatchEvent(new Event('online'));
    page.document.dispatchEvent(new Event('visibilitychange'));
    recheckDirect();
    await wait(1000);
    expect(asked()).toBe(1);
    // Once more for all that asked meanwhile, and then no more.
    await wait(MINUTE);
    expect(asked()).toBe(2);
  });

  it('runs once more when the person came back home during one, and takes the newer result', async () => {
    home = (_path, init) => silence(init);
    stubPage(phone());
    const { startDirect, directWay } = await open();
    stop = startDirect();
    await wait(1000);
    home = () => Response.json({ ok: true });
    page.window.dispatchEvent(new Event('online'));
    await wait(500);
    expect(asked()).toBe(2);
    expect(directWay('/api/me')).not.toBeNull();
    await wait(4 * MINUTE);
    expect(asked()).toBe(2);
  });

  it('runs once more when the person left home during one, and never uses the older result', async () => {
    const { directWay } = await atHome();
    let pinged = () => {};
    home = () =>
      new Promise((resolve) => {
        pinged = () => resolve(Response.json({ ok: true }));
      });
    page.window.dispatchEvent(new Event('online'));
    await wait();
    page.window.dispatchEvent(new Event('online'));
    home = (_path, init) => silence(init);
    pinged();
    await wait();
    expect(asked()).toBe(2);
    expect(directWay('/api/me')).toBeNull();
    await wait(1500);
    expect(directWay('/api/me')).toBeNull();
    await wait(4 * MINUTE);
    expect(asked()).toBe(2);
  });

  it('runs again when the page is seen again, and until it has ended requests take the page’s address', async () => {
    const { api } = await atHome();
    page.document.visibilityState = 'hidden';
    page.document.dispatchEvent(new Event('visibilitychange'));
    await wait();
    expect(calls).toEqual([]);

    // Away from home by now.
    home = (_path, init) => silence(init);
    page.document.visibilityState = 'visible';
    page.document.dispatchEvent(new Event('visibilitychange'));
    await expect(api('POST', '/api/chats/1/messages', {})).resolves.toEqual({ by: 'cloud' });
    await wait(1500);
    expect(sent().filter((url) => url.startsWith(HOME))).toEqual([`${HOME}/api/direct/ping`]);
    await expect(api('GET', '/api/me')).resolves.toEqual({ by: 'cloud' });

    home = () => Response.json({ by: 'home' });
    page.window.dispatchEvent(new Event('online'));
    await wait();
    await expect(api('GET', '/api/me')).resolves.toEqual({ by: 'home' });
  });

  it('runs again when Android tells of another network, not of another speed', async () => {
    const connection = Object.assign(new EventTarget(), { type: 'wifi' });
    vi.stubGlobal('navigator', { connection });
    await atHome();
    connection.dispatchEvent(new Event('change'));
    await wait();
    expect(asked()).toBe(0);
    connection.type = 'cellular';
    connection.dispatchEvent(new Event('change'));
    await wait();
    expect(asked()).toBe(1);
  });

  it('renews the token after half its life, and makes no loop when the server gives the same one', async () => {
    const { directWay } = await atHome();
    await wait(6 * HOUR - 1);
    expect(asked()).toBe(0);
    // The server's clock is a little behind: the same token again, with less than six hours left.
    access = () => given('token', 5.9);
    await wait(10 * MINUTE);
    expect(asked()).toBeGreaterThan(0);
    expect(asked()).toBeLessThanOrEqual(3);
    access = () => given('second');
    await wait(5 * MINUTE);
    expect(directWay('/api/me')?.token).toBe('second');
    calls = [];
    await wait(5 * HOUR);
    expect(calls).toEqual([]);
  });
});

describe('a request on the direct way', () => {
  it.each([
    ['cannot reach the server', broken],
    ['is refused with 401', () => new Response(null, { status: 401 })],
  ])('that reads and %s is asked once more through the page’s address, and turns the way off', async (_name, fail) => {
    const { api, directWay } = await atHome();
    home = fail;
    await expect(api('GET', '/api/me')).resolves.toEqual({ by: 'cloud' });
    expect(sent()).toEqual([`${HOME}/api/me`, '/api/me']);
    expect(header(calls[1], 'authorization')).toBeNull();
    expect(calls[1]?.init.credentials).toBe('same-origin');
    expect(directWay('/api/me')).toBeNull();
    // Not again before the next check.
    await api('GET', '/api/me');
    expect(sent().slice(2)).toEqual(['/api/me']);
  });

  it('that reads fails for good when the page’s address fails too', async () => {
    const { api } = await atHome();
    home = broken;
    cloud = broken;
    await expect(api('GET', '/api/me')).rejects.toMatchObject({ message: 'api.unreachable', status: 0 });
    expect(calls).toHaveLength(2);
  });

  it('that reads gets 15 seconds until its answer begins', async () => {
    const { api } = await atHome();
    home = (_path, init) => silence(init);
    const answer = api('GET', '/api/me');
    await wait(14_999);
    expect(calls).toHaveLength(1);
    await wait(1);
    await expect(answer).resolves.toEqual({ by: 'cloud' });
  });

  it('that sends and fails is never sent again by itself', async () => {
    const { api, directWay } = await atHome();
    home = broken;
    await expect(api('POST', '/api/chats/1/messages', {})).rejects.toMatchObject({
      message: 'api.unreachable',
      status: 0,
    });
    expect(sent()).toEqual([`${HOME}/api/chats/1/messages`]);
    expect(directWay('/api/me')).toBeNull();
  });

  it('that sends after a quiet time tries the way first, and goes through the page’s address when it is gone', async () => {
    const { api, directWay } = await atHome();
    await wait(5001);
    home = (_path, init) => silence(init);
    const answers = [api('POST', '/api/chats/1/messages', {}), api('POST', '/api/chats/2/messages', {})];
    await wait(1499);
    expect(sent().some((url) => url.includes('messages'))).toBe(false);
    await wait(1);
    await expect(Promise.all(answers)).resolves.toEqual([{ by: 'cloud' }, { by: 'cloud' }]);
    expect(sent().filter((url) => url.includes('messages'))).toEqual([
      '/api/chats/1/messages',
      '/api/chats/2/messages',
    ]);
    expect(directWay('/api/me')).toBeNull();
  });

  it('that sends after a quiet time goes straight, once, when the way still works', async () => {
    const { api } = await atHome();
    await wait(5001);
    await expect(api('POST', '/api/chats/1/messages', {})).resolves.toEqual({ by: 'home' });
    expect(sent()).toEqual([`${HOME}/api/direct/ping`, `${HOME}/api/chats/1/messages`]);
  });

  it('that sends soon after another answer does not try the way first', async () => {
    const { api } = await atHome();
    await wait(MINUTE);
    await api('GET', '/api/me');
    await wait(5000);
    await api('POST', '/api/chats/1/messages', {});
    expect(sent()).toEqual([`${HOME}/api/me`, `${HOME}/api/chats/1/messages`]);
  });

  it('that is being sent when the way dies is shown as failed, and not sent again', async () => {
    const { api } = await atHome();
    let die = () => {};
    home = () =>
      new Promise((_, reject) => {
        die = () => reject(new TypeError('Load failed'));
      });
    const answer = expect(api('POST', '/api/chats/1/messages', {})).rejects.toMatchObject({ status: 0 });
    await wait(MINUTE);
    die();
    await answer;
    expect(sent()).toEqual([`${HOME}/api/chats/1/messages`]);
  });

  it('that sends has no time limit: the server may work on it for minutes', async () => {
    const { api } = await atHome();
    home = () => new Promise((resolve) => setTimeout(() => resolve(Response.json({ by: 'home' })), 3 * MINUTE));
    const answer = api('POST', '/api/plugins/github/preview', {});
    expect(calls[0]?.init.signal).toBeUndefined();
    await wait(3 * MINUTE);
    await expect(answer).resolves.toEqual({ by: 'home' });
    expect(calls).toHaveLength(1);
  });

  it('that sends and gets 401 is sent once more, because the server did nothing', async () => {
    const { api, directWay } = await atHome();
    home = () => new Response(null, { status: 401 });
    await expect(api('POST', '/api/chats/1/messages', { text: 'hi' })).resolves.toEqual({ by: 'cloud' });
    expect(sent()).toEqual([`${HOME}/api/chats/1/messages`, '/api/chats/1/messages']);
    expect(calls[1]?.init.body).toBe('{"text":"hi"}');
    expect(directWay('/api/me')).toBeNull();
  });

  it.each([403, 404, 409, 500, 503])('takes %i as the server’s answer', async (status) => {
    const { api, directWay } = await atHome();
    home = () => Response.json({ message: 'Said by the server' }, { status });
    await expect(api('GET', '/api/me')).rejects.toMatchObject({ message: 'Said by the server', status });
    expect(calls).toHaveLength(1);
    expect(directWay('/api/me')).not.toBeNull();
  });

  it('is never one that signs in or out, or carries the setup link’s token', async () => {
    const { api } = await atHome();
    await api('POST', '/api/auth/sign-out');
    await api('POST', '/api/sign-in/approval');
    vi.stubGlobal('sessionStorage', { getItem: () => 'setup-token' });
    await api('GET', '/api/setup/progress');
    expect(sent()).toEqual(['/api/auth/sign-out', '/api/sign-in/approval', '/api/setup/progress']);
  });

  it('does not turn off a way that a later check has found', async () => {
    const { api, directWay } = await atHome();
    let fail = () => {};
    home = (path) =>
      path === '/api/me'
        ? new Promise((_, reject) => {
            fail = () => reject(new TypeError('Load failed'));
          })
        : Response.json({ ok: true });
    const old = api('GET', '/api/me');
    page.window.dispatchEvent(new Event('online'));
    await wait();
    fail();
    await expect(old).resolves.toEqual({ by: 'cloud' });
    expect(directWay('/api/me')).not.toBeNull();
  });
});

it('forgets the token when the person signs out, also in the middle of a check', async () => {
  const { startDirect, directWay } = await atHome();
  stop();
  expect(directWay('/api/me')).toBeNull();
  await wait(HOUR);
  page.window.dispatchEvent(new Event('online'));
  await wait();
  expect(calls).toEqual([]);

  const leave = startDirect();
  leave();
  await wait();
  expect(sent()).toEqual(['/api/direct']);
  expect(directWay('/api/me')).toBeNull();
});

it('needs no small read before a message that goes straight to the server', async () => {
  const { api, warmUp } = await atHome();
  await wait(5 * MINUTE);
  warmUp();
  expect(calls).toEqual([]);
  // Once the way is off, the time since the last request through the page's address counts, not the direct one.
  await api('GET', '/api/me');
  home = broken;
  await api('POST', '/api/chats/1/read', {}).catch(() => {});
  calls = [];
  warmUp();
  expect(sent()).toEqual(['/api/setup/status']);
});
