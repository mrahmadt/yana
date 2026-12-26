import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import { directWay, startDirect } from '../direct';
import { listenToChats } from './events';

// The interface's text is not needed here, and loading it would take seconds of the first test's time.
vi.mock('../i18n', () => ({ i18n: { t: (key: string) => key } }));
vi.mock('../i18n/said', () => ({ saidText: ({ message }: { message: string }) => message }));

const HOME = 'https://192.168.1.10:3443';

// The streams the page asked for, in order; the test writes to them.
type Stream = { by: 'home' | 'cloud'; init: RequestInit; write(event: object): void; end(): void; fail(): void };
let streams: Stream[];
let log: string[];
let access: () => Response;
// Another answer than a stream, for the next requests.
let answer: ((by: Stream['by']) => Response | undefined) | null;
let stops: (() => void)[];
let pings: number;

const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const ways = () => streams.map(({ by }) => by);
const last = () => streams.at(-1) as Stream;

function stream(by: Stream['by'], init: RequestInit): Response {
  let to: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      to = controller;
    },
  });
  const write = (event: object) => to.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
  const fail = () => to.error(new TypeError('Load failed'));
  init.signal?.addEventListener('abort', fail);
  streams.push({ by, init, write, end: () => to.close(), fail });
  write({ type: 'ping', revision: `r${streams.length}` });
  return new Response(body, { headers: { 'chat-revision': 'ping' } });
}

function listen() {
  stops.push(
    listenToChats({
      onOpen: (revision) => log.push(`open ${revision}`),
      onEvent: (event) => log.push(event.type),
      onAuthRequired: () => log.push('sign in'),
    }),
  );
}

async function atHome() {
  stops.push(startDirect());
  await wait();
  listen();
  await wait();
  expect(ways()).toEqual(['home']);
}

beforeEach(() => {
  vi.useFakeTimers();
  streams = [];
  log = [];
  stops = [];
  pings = 0;
  answer = null;
  access = () =>
    Response.json({ url: HOME, key: 'a', token: 'token', expiresAt: new Date(Date.now() + 43_200_000).toISOString() });
  const yanaPhone = { call: async () => null };
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { protocol: 'https:' }, yanaPhone }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/direct') return access();
    if (url.endsWith('/api/direct/ping')) {
      pings++;
      return Response.json({ ok: true });
    }
    if (!url.endsWith('/api/events')) return Response.json({});
    const by = url.startsWith(HOME) ? 'home' : 'cloud';
    return answer?.(by) ?? stream(by, init);
  });
});

afterEach(() => {
  for (const stop of stops) stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('opens straight with the token, and without cookies', async () => {
  await atHome();
  expect(last().init.credentials).toBe('omit');
  expect(new Headers(last().init.headers).get('authorization')).toBe('Bearer token');
  expect(new Headers(last().init.headers).get('chat-revision')).toBe('1');
  last().write({ type: 'groups' });
  await wait();
  expect(log).toEqual(['open r1', 'groups']);
});

it('moves an open stream when the direct way turns on, and begins it with a revision', async () => {
  listen();
  await wait();
  expect(ways()).toEqual(['cloud']);
  stops.push(startDirect());
  await wait();
  expect(ways()).toEqual(['cloud', 'home']);
  expect(streams[0]?.init.signal?.aborted).toBe(true);
  last().write({ type: 'groups' });
  await wait(10_000);
  expect(log).toEqual(['open r1', 'open r2', 'groups']);
  expect(ways()).toHaveLength(2);
});

it('goes on through the page’s address when it breaks, once, and tries straight again after a check', async () => {
  await atHome();
  last().fail();
  await wait();
  expect(ways()).toEqual(['home', 'cloud']);
  expect(directWay('/api/me')).toBeNull();
  await wait(1000);
  expect(ways()).toHaveLength(2);
  window.dispatchEvent(new Event('online'));
  await wait();
  expect(ways()).toEqual(['home', 'cloud', 'home']);
  expect(log).toEqual(['open r1', 'open r2', 'open r3']);
});

it('follows when another request finds that the direct way is gone', async () => {
  await atHome();
  access = () => Response.json({ url: null });
  window.dispatchEvent(new Event('online'));
  await wait();
  expect(ways()).toEqual(['home', 'cloud']);
});

it('stays straight when the server ends the stream after some minutes', async () => {
  await atHome();
  last().end();
  await wait(250);
  expect(ways()).toEqual(['home', 'home']);
  expect(directWay('/api/me')).not.toBeNull();
});

it('notices a stream that has gone silent', async () => {
  await atHome();
  access = () => Response.json({ url: null });
  await wait(20_000);
  last().write({ type: 'ping' });
  await wait(44_999);
  expect(ways()).toEqual(['home']);
  await wait(1);
  expect(ways()).toEqual(['home', 'cloud']);
  // The page's own address keeps its stream however silent it is.
  await wait(4 * 60_000);
  expect(ways()).toHaveLength(2);
});

it('counts as news of the server, so that a message sent soon after needs no check first', async () => {
  await atHome();
  await wait(20_000);
  last().write({ type: 'ping' });
  await wait(5000);
  await api('POST', '/api/chats/1/messages', {});
  expect(pings).toBe(1);
  await wait(5001);
  await api('POST', '/api/chats/1/messages', {});
  expect(pings).toBe(2);
});

it('gives the direct stream 15 seconds to begin', async () => {
  stops.push(startDirect());
  await wait();
  const page = globalThis.fetch;
  vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
    url.startsWith(HOME)
      ? new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
      : page(url, init),
  );
  listen();
  await wait(14_999);
  expect(ways()).toEqual([]);
  await wait(1);
  expect(ways()).toEqual(['cloud']);
});

it.each([401, 403, 503])('does not take %i on the direct way as signed out', async (status) => {
  await atHome();
  answer = (by) => (by === 'home' ? new Response(null, { status }) : undefined);
  last().end();
  await wait(250);
  expect(ways()).toEqual(['home', 'cloud']);
  expect(directWay('/api/me')).toBeNull();
  expect(log).toEqual(['open r1', 'open r2']);
});

it('says that the person is signed out when the page’s address says so, and then stays quiet', async () => {
  await atHome();
  answer = () => new Response(null, { status: 401 });
  last().end();
  await wait(250);
  expect(log).toEqual(['open r1', 'sign in']);
  answer = null;
  window.dispatchEvent(new Event('online'));
  await wait(10_000);
  expect(ways()).toEqual(['home']);
});

it('reconnects straight when a stream from before the last check breaks', async () => {
  await atHome();
  window.dispatchEvent(new Event('online'));
  await wait();
  expect(ways()).toEqual(['home']);
  last().fail();
  await wait(250);
  expect(ways()).toEqual(['home', 'home']);
  expect(directWay('/api/me')).not.toBeNull();
});
