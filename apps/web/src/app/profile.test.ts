import type { Me } from '@app/contracts';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { startI18n } from '../i18n';
import { profileReader } from './data';

beforeAll(() => startI18n(['en']));
afterEach(() => vi.unstubAllGlobals());

const profile = (id: string, mfaRequired = false): Me => ({
  user: {
    id,
    name: id,
    email: `${id}@example.com`,
    role: 'user',
    timeZone: null,
    language: null,
    look: 'sky',
    enterSends: true,
    photo: null,
    twoFactorEnabled: false,
    notificationsOff: [],
    approvalMode: 'ask',
  },
  spaces: [],
  serverName: 'Home',
  serverTimeZone: 'UTC',
  mfaRequired,
  setupFinished: true,
  memoryMode: 'off',
  ideas: true,
  readAloud: { mode: 'off', provider: null, voice: null },
  dictation: null,
  ai: { companies: [], allowed: [] },
});

function serve(...responses: Response[]) {
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  vi.stubGlobal('fetch', async (path: string) => {
    if (path !== '/api/me' || !responses.length) throw new Error('Unexpected request');
    return responses.shift();
  });
  return profileReader();
}

it('uses the matching profile once and reads fresh settings on invalidation', async () => {
  const sam = profile('sam', true);
  const reader = serve(Response.json(sam), Response.json(profile('sam')));
  // The chat's early reads leave only with a profile read that leaves now.
  expect(reader.start()).toBe(true);
  expect(reader.start()).toBe(false);
  await expect(reader.read('sam')).resolves.toEqual(sam);
  await expect(reader.read('sam')).resolves.toEqual(profile('sam'));
});

it('marks only the early profile read so the browser can still receive its session renewal', async () => {
  const early: (string | null)[] = [];
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  vi.stubGlobal('fetch', async (_path: string, options: RequestInit) => {
    early.push(new Headers(options.headers).get('profile-prefetch'));
    return Response.json(profile('sam'));
  });
  const reader = profileReader();
  reader.start();
  await reader.read('sam');
  await reader.read('sam');
  expect(early).toEqual(['1', null]);
});

it('discards a different account from a read that raced sign-in', async () => {
  const reader = serve(Response.json(profile('before')), Response.json(profile('after', true)));
  reader.start();
  await expect(reader.read('after')).resolves.toEqual(profile('after', true));
});

it('never returns a mismatched profile to the verified account cache', async () => {
  const reader = serve(Response.json(profile('before')), Response.json(profile('before')));
  reader.start();
  await expect(reader.read('after')).rejects.toThrow();
});

it('discards a signed-out start when the session is subsequently verified', async () => {
  const reader = serve(Response.json({}, { status: 401 }), Response.json(profile('sam')));
  reader.start();
  await expect(reader.read('sam')).resolves.toEqual(profile('sam'));
});

it('says whose the early read was: the verified person’s, or nobody’s', async () => {
  const owners: (string | undefined)[] = [];
  const read = async (first: Response, userId: string) => {
    serve(first, Response.json(profile(userId)));
    const reader = profileReader((owner) => owners.push(owner));
    reader.start();
    await reader.read(userId);
  };
  await read(Response.json(profile('sam')), 'sam');
  await read(Response.json(profile('before')), 'after');
  await read(Response.json({}, { status: 401 }), 'sam');
  expect(owners).toEqual(['sam', undefined, undefined]);
});
