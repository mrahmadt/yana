import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type PhoneBridge, startPhoneRegistration } from './bridge';

const link = '738e0d71-c5c5-4a4f-805f-fae350c7498a';
const input = { platform: 'ios', relayToken: null };
const registered = { secret: 'phone-only', person: 'sam' };
const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
const tick = () => vi.advanceTimersByTimeAsync(0);
let stop: () => void;

function open(reachable: () => Promise<string | null>, platform: PhoneBridge['platform'] = 'ios', userId = 'sam') {
  const sent: unknown[] = [];
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit) => {
    sent.push([method, path, JSON.parse(String(body))]);
    return path === '/api/phone' ? Response.json(registered) : new Response(null, { status: 204 });
  });
  const call = async (name: string, args: unknown) => {
    sent.push([name, args]);
    if (name === 'register') return { ...input, platform };
    if (name === 'watch-link') return reachable();
    return null;
  };
  stop = startPhoneRegistration({ platform, version: '1', call: call as PhoneBridge['call'] }, userId);
  return sent;
}

beforeEach(() => {
  vi.useFakeTimers();
  page.visibilityState = 'visible';
  vi.stubGlobal('document', page);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { protocol: 'https:' } }));
  vi.stubGlobal('sessionStorage', { getItem: () => null });
});
afterEach(() => {
  stop?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const renew = ['POST', '/api/phone/watch/renew', { link }];

it('finishes registering the signed-in phone first and renews a reachable Watch even within the same hour', async () => {
  const sent = open(async () => link);
  window.dispatchEvent(new Event('yana-watch'));
  await tick();
  expect(sent).toEqual([
    ['register', undefined],
    ['PUT', '/api/phone', input],
    ['registered', registered],
    ['watch-link', undefined],
    renew,
  ]);
  sent.length = 0;
  page.visibilityState = 'hidden';
  page.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('yana-watch'));
  await tick();
  expect(sent).toEqual([]);
  page.visibilityState = 'visible';
  page.dispatchEvent(new Event('visibilitychange'));
  await tick();
  expect(sent).toEqual([['watch-link', undefined], renew]);
});

it('checks again when the Watch becomes reachable during a check, and ignores an answer after sign-out', async () => {
  const first = Promise.withResolvers<null>();
  const last = Promise.withResolvers<string>();
  const read = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(link).mockReturnValue(last.promise);
  const sent = open(read);
  await tick();
  window.dispatchEvent(new Event('yana-watch'));
  first.resolve(null);
  await tick();
  expect(sent.slice(3)).toEqual([['watch-link', undefined], ['watch-link', undefined], renew]);
  window.dispatchEvent(new Event('yana-watch'));
  await tick();
  stop();
  last.resolve(link);
  window.dispatchEvent(new Event('yana-watch'));
  page.dispatchEvent(new Event('visibilitychange'));
  await tick();
  expect(sent.slice(6)).toEqual([['watch-link', undefined]]);
});

it('does not rotate the phone secret on an older app when the Watch call fails', async () => {
  const sent = open(async () => {
    throw new Error('Unknown call');
  });
  await tick();
  page.dispatchEvent(new Event('visibilitychange'));
  await tick();
  expect(sent.filter((entry) => Array.isArray(entry) && entry[0] === 'PUT')).toHaveLength(1);
  expect(sent).not.toContainEqual(renew);
});

it('does not hand a different signed-in person’s registration to the phone or renew their Watch', async () => {
  const sent = open(async () => link, 'ios', 'other');
  await tick();
  expect(sent).toEqual([
    ['register', undefined],
    ['PUT', '/api/phone', input],
  ]);
});

it('keeps Android registration independent of the Watch', async () => {
  const sent = open(async () => link, 'android');
  await tick();
  expect(sent).toEqual([
    ['register', undefined],
    ['PUT', '/api/phone', { ...input, platform: 'android' }],
    ['registered', registered],
  ]);
});
