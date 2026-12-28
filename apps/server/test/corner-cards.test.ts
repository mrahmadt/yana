import type { CornerCard } from '@app/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CornerCards } from '../src/cards/corner-cards';
import { assistants, chats, messages, user } from '../src/db/schema';
import { SettingsStore } from '../src/settings/settings-store';
import { createSetupLink } from '../src/setup/links';
import { UpdatesService } from '../src/updates/updates.service';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const API = '/api/me/card';
const DAY_MS = 24 * 60 * 60 * 1000;
let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let person: ReturnType<Yana['browser']>;
let secondDevice: ReturnType<Yana['browser']>;
const ids = { admin: '', person: '' };

const shown = async (browser: ReturnType<Yana['browser']>) =>
  ((await browser.get(API)).json as { card: CornerCard | null }).card;
// The card of a person when the repository is public, which it is not yet.
const whenPublic = (id: string, role: 'admin' | 'user' = 'user') => yana.app.get(CornerCards).card({ id, role }, true);
const runs = (version: string) => Object.assign(yana.app.get(UpdatesService), { installed: version });
const later = (days: number) => vi.setSystemTime(Date.now() + days * DAY_MS);
const newest = (version: string | null) =>
  yana.app.get(SettingsStore).update({
    updates: version && {
      release: {
        version,
        publishedAt: '2026-12-20T10:00:00Z',
        notes: '',
        computersSince: '1.0.0',
        rulesSince: '1.0.0',
      },
    },
  });
// The only message of the person, sent that many days ago.
async function wrote(id: string, days: number, role: 'user' | 'assistant' = 'user') {
  const { db } = yana.db;
  await db.delete(chats).where(eq(chats.userId, id));
  const [assistant] = await db.select().from(assistants).where(eq(assistants.userId, id));
  const [chat] = await db.insert(chats).values({ userId: id, assistantId: assistant?.id }).returning();
  await db
    .insert(messages)
    .values({ chatId: chat?.id ?? '', role, text: 'Hello', createdAt: new Date(Date.now() - days * DAY_MS) });
}

beforeAll(async () => {
  yana = await startYana();
  yana.config.UPDATE_CHECK = 'on';
  admin = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Sam', email: 'sam@example.com', password: 'correct horse 1' },
    { 'x-setup-token': new URL(link ?? '').searchParams.get('token') ?? '' },
  );
  await admin.post('/api/people', { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' });
  person = yana.browser();
  secondDevice = yana.browser();
  for (const each of [person, secondDevice])
    await each.post('/api/auth/sign-in/email', { email: 'mira@example.com', password: 'correct horse 2' });
  for (const [name, browser] of [
    ['admin', admin],
    ['person', person],
  ] as const) {
    await browser.post('/api/spaces', { name: 'Home', assistantName: 'Nora' });
    ids[name] = ((await browser.get('/api/me')).json as { user: { id: string } }).user.id;
  }
});
afterAll(() => yana.close());
afterEach(() => {
  vi.useRealTimers();
});
beforeEach(async () => {
  runs('1.0.0');
  await newest(null);
  await yana.db.db.delete(chats);
  await yana.db.db
    .update(user)
    .set({ updateCardClosed: null, supported: false, supportClosedAt: null, supportClosedVersion: null });
});

it('tells admins of a new version, with the real versions', async () => {
  expect(await shown(admin)).toBeNull();
  await newest('1.1.0');
  expect(await shown(admin)).toEqual({ kind: 'update', version: '1.1.0', installed: '1.0.0' });
  expect(await shown(person)).toBeNull();
});

it('hides the new version for the admin who closed it, until a newer one', async () => {
  await newest('1.1.0');
  expect((await admin.post(`${API}/close`, { kind: 'update', version: '1.1.0' })).status).toBe(204);
  expect(await shown(admin)).toBeNull();
  // The mark on Settings stays, and so does the card of another admin.
  expect((await admin.get('/api/settings/updates/attention')).json).toEqual({ attention: true });
  expect(await whenPublic(ids.person, 'admin')).toMatchObject({ kind: 'update' });
  await newest('1.2.0');
  expect(await shown(admin)).toMatchObject({ version: '1.2.0' });
});

it('leaves the new version to the security notice while an admin sees that', async () => {
  await newest('1.1.0');
  const settings = yana.app.get(SettingsStore);
  const { updates } = await settings.get();
  const id = crypto.randomUUID();
  const notice = { id, fixedIn: '1.1.0', message: { en: 'Update.', ar: 'حدّث.', es: 'Actualiza.' } };
  await settings.update({ updates: { ...(updates as object), notice } });
  expect(await shown(admin)).toBeNull();
  await admin.post('/api/settings/updates/notice/later', { id });
  expect(await shown(admin)).toMatchObject({ kind: 'update' });
});

it('hides the new version after Remind me in a week', async () => {
  await newest('1.1.0');
  await admin.post('/api/settings/updates/later');
  expect(await shown(admin)).toBeNull();
});

it('asks for support 2 days after the first message of the person', async () => {
  expect(await whenPublic(ids.person)).toBeNull();
  await wrote(ids.person, 1.9);
  expect(await whenPublic(ids.person)).toBeNull();
  await wrote(ids.person, 2.1, 'assistant');
  expect(await whenPublic(ids.person)).toBeNull();
  await wrote(ids.person, 2.1);
  expect(await whenPublic(ids.person)).toEqual({ kind: 'support' });
  expect(await whenPublic(ids.admin, 'admin')).toBeNull();
});

it('does not ask for support while the repository is private', async () => {
  await wrote(ids.person, 2.1);
  expect(await yana.app.get(CornerCards).card({ id: ids.person, role: 'user' }, false)).toBeNull();
});

describe('support, closed with the close button', () => {
  // Closed now, on another device, with version 1.0.0 installed.
  beforeEach(async () => {
    await wrote(ids.person, 2.1);
    expect((await secondDevice.post(`${API}/close`, { kind: 'support' })).status).toBe(204);
    expect(await whenPublic(ids.person)).toBeNull();
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  it('does not come back while the version is the same', async () => {
    later(31);
    expect(await whenPublic(ids.person)).toBeNull();
  });

  it('comes back 30 days later with a new version, not before', async () => {
    runs('1.1.0');
    later(29);
    expect(await whenPublic(ids.person)).toBeNull();
    later(1);
    expect(await whenPublic(ids.person)).toEqual({ kind: 'support' });
  });

  it('counts an update inside the 30 days once they are over', async () => {
    later(10);
    runs('1.1.0');
    expect(await whenPublic(ids.person)).toBeNull();
    later(20);
    expect(await whenPublic(ids.person)).toEqual({ kind: 'support' });
  });

  it('waits again after it is closed again', async () => {
    runs('1.1.0');
    later(30);
    await yana.app.get(CornerCards).close(ids.person, { kind: 'support' });
    later(30);
    expect(await whenPublic(ids.person)).toBeNull();
    runs('1.2.0');
    expect(await whenPublic(ids.person)).toEqual({ kind: 'support' });
  });

  it('is closed for that person only', async () => {
    vi.useRealTimers();
    await wrote(ids.admin, 2.1);
    expect(await whenPublic(ids.admin, 'admin')).toEqual({ kind: 'support' });
  });
});

it('never asks a person who used one of the ways to support, also after an update', async () => {
  await wrote(ids.person, 2.1);
  expect((await person.post(`${API}/close`, { kind: 'supported' })).status).toBe(204);
  expect(await whenPublic(ids.person)).toBeNull();
  runs('1.1.0');
  vi.useFakeTimers({ toFake: ['Date'] });
  later(31);
  expect(await whenPublic(ids.person)).toBeNull();
});

it('never asks a person who used them on the About page before the card came, or after closing it', async () => {
  await person.post(`${API}/close`, { kind: 'supported' });
  await wrote(ids.person, 2.1);
  expect(await whenPublic(ids.person)).toBeNull();
  await wrote(ids.admin, 2.1);
  await admin.post(`${API}/close`, { kind: 'support' });
  await admin.post(`${API}/close`, { kind: 'supported' });
  runs('1.1.0');
  vi.useFakeTimers({ toFake: ['Date'] });
  later(31);
  expect(await whenPublic(ids.admin, 'admin')).toBeNull();
});

it('shows the update first when both are due', async () => {
  await wrote(ids.admin, 2.1);
  await newest('1.1.0');
  expect(await whenPublic(ids.admin, 'admin')).toMatchObject({ kind: 'update' });
  await admin.post(`${API}/close`, { kind: 'update', version: '1.1.0' });
  expect(await whenPublic(ids.admin, 'admin')).toEqual({ kind: 'support' });
});

it('is for signed-in people', async () => {
  const nobody = yana.browser();
  expect((await nobody.get(API)).status).toBe(401);
  expect((await nobody.post(`${API}/close`, { kind: 'support' })).status).toBe(401);
  expect((await person.post(`${API}/close`, { kind: 'other' })).status).toBe(400);
});
