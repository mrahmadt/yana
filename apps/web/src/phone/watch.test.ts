import type { WatchSettings } from '@app/contracts';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { startI18n } from '../i18n';
import { type PhoneBridge, startPhoneRegistration } from './bridge';
import { connectWatch, disconnectWatch, readWatch, saveWatchButtons, watchButtons } from './watch';

const path = '/api/phone/watch';
const grant = {
  link: '738e0d71-c5c5-4a4f-805f-fae350c7498a',
  person: 'sam',
  token: 'watch-only',
  removalKey: 'remove-only',
};
const settings: WatchSettings = { link: null, buttons: [], routines: [] };
const here = () => true;
const sent: unknown[] = [];
let pair: () => Promise<boolean>;
let status: () => Promise<string>;
const phone: PhoneBridge = {
  platform: 'ios',
  version: '1',
  call: (async (name: string, args: unknown) => {
    sent.push([name, args]);
    if (name === 'watch-status') return status();
    if (name === 'watch-pair') return pair();
    if (name === 'watch-clear') throw new Error('Unreachable');
    return null;
  }) as PhoneBridge['call'],
};

beforeAll(() => startI18n(['en']));
beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  pair = async () => true;
  status = async () => 'available';
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { protocol: 'https:' } }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  vi.stubGlobal('fetch', async (url: string, { method, body }: RequestInit) => {
    sent.push([method, url, body ? JSON.parse(String(body)) : undefined]);
    if (url === '/api/phone') return Response.json({ secret: 'phone-only', person: 'sam' });
    if (method === 'GET') return Response.json(settings);
    if (method === 'POST') return Response.json(grant);
    return new Response(null, { status: 204 });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('waits for registration before asking for settings on a newly signed-in phone', async () => {
  const registration = Promise.withResolvers<void>();
  const stop = startPhoneRegistration(
    {
      ...phone,
      call: (async (name: string) => {
        if (name === 'register') return { platform: 'ios', relayToken: null };
        if (name === 'registered') await registration.promise;
        return null;
      }) as PhoneBridge['call'],
    },
    'sam',
  );
  try {
    const read = readWatch(phone);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).not.toContainEqual(['GET', path, undefined]);
    registration.resolve();
    await expect(read).resolves.toMatchObject({ status: 'available', link: null });
    expect(sent.at(-1)).toEqual(['GET', path, undefined]);
  } finally {
    stop();
  }
});

it('retries a failed phone registration when the person retries settings, without rotating a working secret', async () => {
  let attempts = 0;
  const stop = startPhoneRegistration(
    {
      ...phone,
      call: (async (name: string) => {
        if (name === 'register') {
          if (++attempts === 1) throw new Error('Offline');
          return { platform: 'ios', relayToken: null };
        }
        return null;
      }) as PhoneBridge['call'],
    },
    'sam',
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    await readWatch(phone);
    await readWatch(phone);
    expect(attempts).toBe(2);
    expect(sent).toContainEqual(['PUT', '/api/phone', { platform: 'ios', relayToken: null }]);
  } finally {
    stop();
  }
});

it('hides the section on older apps and refuses to transfer a grant over HTTP', async () => {
  status = async () => {
    throw new Error('Unknown call');
  };
  await expect(readWatch(phone)).resolves.toBeNull();
  expect(sent).toEqual([['watch-status', undefined]]);
  status = async () => 'available';
  window.location.protocol = 'http:';
  await expect(readWatch(phone)).resolves.toMatchObject({ status: 'insecure' });
  await expect(connectWatch(phone, 'sam', here)).rejects.toThrow();
  expect(sent).not.toContainEqual(['POST', path, {}]);
});

it('hands the Watch grant to the phone and only returns the acknowledged link for display', async () => {
  await expect(connectWatch(phone, 'sam', here)).resolves.toBe(grant.link);
  expect(sent).toContainEqual(['POST', path, {}]);
  expect(sent.slice(-2)).toEqual([
    ['watch-pair', grant],
    ['POST', `${path}/confirm`, { link: grant.link }],
  ]);
});

const revoked = [
  ['DELETE', `${path}/${grant.link}`, undefined],
  ['watch-clear', { link: grant.link, revoked: true }],
];
it.each(['false', 'rejected', 'timeout'])('revokes just this grant without an acknowledgement (%s)', async (how) => {
  pair = async () => {
    if (how === 'timeout') return new Promise<boolean>(() => {});
    if (how === 'rejected') throw new Error('Unreachable');
    return false;
  };
  await Promise.all([
    expect(connectWatch(phone, 'sam', here)).rejects.toThrow(/watch/i),
    vi.advanceTimersByTimeAsync(60_000),
  ]);
  expect(sent.slice(-2)).toEqual(revoked);
  expect(sent).not.toContainEqual(['POST', `${path}/confirm`, { link: grant.link }]);
});

it('clears an acknowledged link if the server cannot confirm the handoff', async () => {
  vi.stubGlobal('fetch', async (url: string, { method }: RequestInit) => {
    if (url === path) return Response.json(grant);
    if (url === `${path}/confirm`) return new Response(null, { status: 503 });
    sent.push([method, url, undefined]);
    return new Response(null, { status: 204 });
  });
  await expect(connectWatch(phone, 'sam', here)).rejects.toThrow(/watch/i);
  expect(sent.slice(-2)).toEqual(revoked);
});

it('does not send a late grant for the wrong account to the Watch', async () => {
  await expect(connectWatch(phone, 'someone-else', here)).rejects.toThrow();
  expect(sent).not.toContainEqual(['watch-pair', grant]);
  expect(sent.slice(-2)).toEqual(revoked);
});

it('releases a grant if the page left during pairing', async () => {
  let current = true;
  pair = async () => {
    current = false;
    return true;
  };
  await expect(connectWatch(phone, 'sam', () => current)).rejects.toThrow();
  expect(sent.slice(-2)).toEqual(revoked);
});

it('revokes a link if the page closed while the server was confirming it', async () => {
  let current = true;
  vi.stubGlobal('fetch', async (url: string, { method }: RequestInit) => {
    if (url === path) return Response.json(grant);
    if (url === `${path}/confirm`) current = false;
    sent.push([method, url, undefined]);
    return new Response(null, { status: 204 });
  });
  await expect(connectWatch(phone, 'sam', () => current)).rejects.toThrow();
  expect(sent.slice(-2)).toEqual(revoked);
});

it('disconnects on the server even if the Watch is unreachable', async () => {
  await disconnectWatch(phone, grant.link);
  expect(sent).toEqual(revoked);
});

it('warns that access may remain if cleanup fails and still asks the phone to clear that link', async () => {
  pair = async () => false;
  vi.stubGlobal('fetch', async (_url: string, { method }: RequestInit) =>
    method === 'POST' ? Response.json(grant) : new Response(null, { status: 503 }),
  );
  await expect(connectWatch(phone, 'sam', here)).rejects.toThrow(/may still have access.*reopen Yana.*retry removal/i);
  expect(sent.at(-1)).toEqual(['watch-clear', { link: grant.link, revoked: false }]);
});

it('keeps removal available for an existing link after the Watch is unpaired', async () => {
  status = async () => 'unsupported';
  await expect(readWatch(phone)).resolves.toBeNull();
  vi.stubGlobal('fetch', async () => Response.json({ ...settings, link: grant.link }));
  await expect(readWatch(phone)).resolves.toMatchObject({ status: 'unsupported', link: grant.link });
  await expect(connectWatch(phone, 'sam', here)).rejects.toThrow();
});

it('saves only ordered routine IDs and their confirmation choices, asking first on new buttons', async () => {
  const first = { id: 'a', confirm: false };
  const next = watchButtons([first], 'b', 'add');
  expect(next).toEqual([first, { id: 'b', confirm: true }]);
  const moved = watchButtons(next, 'b', 'up');
  expect(watchButtons(moved, 'b', 'down')).toEqual(next);
  expect(watchButtons(moved, 'a', 'remove')).toEqual([{ id: 'b', confirm: true }]);
  vi.stubGlobal('fetch', async (url: string, { method, body }: RequestInit) => {
    sent.push([method, url, JSON.parse(String(body))]);
    return Response.json({ ...settings, buttons: moved });
  });
  await saveWatchButtons(watchButtons(moved, 'b', false));
  expect(sent).toEqual([['PUT', path, { buttons: [{ id: 'b', confirm: false }, first] }]]);
});
