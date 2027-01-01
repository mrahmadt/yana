import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type PhoneBridge, phoneReady, startPhoneRegistration } from './bridge';

const link = '738e0d71-c5c5-4a4f-805f-fae350c7498a';
const input = { platform: 'ios', relayToken: null };
const registered = { secret: 'phone-only', person: 'sam' };
const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
const tick = () => vi.advanceTimersByTimeAsync(0);
let stop: () => void;

function open(
  reachable: () => Promise<string | null | false>,
  platform: PhoneBridge['platform'] = 'ios',
  userId = 'sam',
  ideas?: true,
) {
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
  stop = startPhoneRegistration({ platform, version: '1', ideas, call: call as PhoneBridge['call'] }, userId);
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

it('registers the signed-in phone with its saved link once without renewing on Watch reachability', async () => {
  const sent = open(async () => link);
  window.dispatchEvent(new Event('yana-watch'));
  await tick();
  expect(sent).toEqual([
    ['register', undefined],
    ['watch-link', 'sam'],
    ['PUT', '/api/phone', { ...input, watchLink: link }],
    ['registered', registered],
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
  expect(sent).toEqual([]);
});

it('ignores an answer after sign-out', async () => {
  const last = Promise.withResolvers<string>();
  const sent = open(() => last.promise);
  await tick();
  stop();
  last.resolve(link);
  window.dispatchEvent(new Event('yana-watch'));
  page.dispatchEvent(new Event('visibilitychange'));
  await tick();
  expect(sent).toEqual([
    ['register', undefined],
    ['watch-link', 'sam'],
  ]);
});

it('recovers a saved link when Settings opens after a locked registration', async () => {
  const saved = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(link);
  const sent = open(saved);
  await tick();
  expect(sent).toContainEqual(['PUT', '/api/phone', input]);
  await phoneReady();
  await phoneReady();
  expect(saved).toHaveBeenCalledTimes(2);
  expect(sent).toContainEqual(['PUT', '/api/phone', { ...input, watchLink: link }]);
});

it('does not replace a working phone secret on each foreground or Settings check under the lock', async () => {
  const saved = vi.fn().mockResolvedValue(false);
  const sent = open(saved);
  await tick();
  page.dispatchEvent(new Event('visibilitychange'));
  await tick();
  await phoneReady();
  saved.mockResolvedValue(null);
  await phoneReady();
  expect(sent.filter((entry) => Array.isArray(entry) && entry[0] === 'PUT')).toHaveLength(1);
});

it('checks the saved link after Settings joins an unfinished locked registration', async () => {
  const locked = Promise.withResolvers<false>();
  const saved = vi.fn().mockReturnValueOnce(locked.promise).mockResolvedValue(link);
  const sent = open(saved);
  await tick();
  const settings = phoneReady();
  locked.resolve(false);
  await settings;
  expect(sent).toContainEqual(['PUT', '/api/phone', { ...input, watchLink: link }]);
});

it('does not rotate the phone secret on an older app when the Watch call fails', async () => {
  const sent = open(async () => {
    throw new Error('Unknown call');
  });
  await tick();
  page.dispatchEvent(new Event('visibilitychange'));
  await tick();
  expect(sent.filter((entry) => Array.isArray(entry) && entry[0] === 'PUT')).toHaveLength(1);
  expect(sent).toContainEqual(['PUT', '/api/phone', input]);
});

it('does not hand a different signed-in person’s registration to the phone', async () => {
  const sent = open(async () => null, 'ios', 'other');
  await tick();
  expect(sent).toEqual([
    ['register', undefined],
    ['watch-link', 'other'],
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

it('says that the app can show new ideas, and nothing for an older app', async () => {
  const sent = open(async () => null, 'android', 'sam', true);
  await tick();
  expect(sent).toContainEqual(['PUT', '/api/phone', { ...input, platform: 'android', ideas: true }]);
  stop();
  const older = open(async () => null, 'android');
  await tick();
  expect(older).toContainEqual(['PUT', '/api/phone', { ...input, platform: 'android' }]);
});
