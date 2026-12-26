import type { AboutView } from '@app/contracts';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { user } from '../src/db/schema';
import { SettingsStore } from '../src/settings/settings-store';
import { createSetupLink } from '../src/setup/links';
import { UpdatesService } from '../src/updates/updates.service';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const API = '/api/settings/about';
let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let person: ReturnType<Yana['browser']>;

const about = async () => (await admin.get(API)).json as AboutView;
const release = (version: string, failed = false) =>
  yana.app.get(SettingsStore).update({
    updates: {
      checkedAt: '2026-12-21T10:00:00Z',
      failed,
      release: {
        version,
        publishedAt: '2026-12-20T10:00:00Z',
        notes: '',
        computersSince: '1.0.0',
        rulesSince: '1.0.0',
      },
    },
  });

beforeAll(async () => {
  yana = await startYana();
  yana.config.UPDATE_CHECK = 'on';
  Object.assign(yana.app.get(UpdatesService), { installed: '1.0.0' });
  admin = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Sam', email: 'sam@example.com', password: 'correct horse 1' },
    { 'x-setup-token': new URL(link ?? '').searchParams.get('token') ?? '' },
  );
  await admin.put('/api/setup/server', { name: 'Family server', timeZone: 'Asia/Riyadh' });
  await admin.post('/api/people', { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' });
  person = yana.browser();
  await person.post('/api/auth/sign-in/email', { email: 'mira@example.com', password: 'correct horse 2' });
});
afterAll(() => yana.close());

it('says what this server is, from the server itself', async () => {
  const view = await about();
  expect(view).toMatchObject({ name: 'Family server', address: PUBLIC_URL, version: '1.0.0' });
  expect(view.system).toEqual({
    os: { linux: 'Linux', darwin: 'macOS' }[process.platform as 'linux'],
    processor: { x64: 'x86-64', arm64: 'ARM64' }[process.arch as 'x64'],
  });
  // The harness's database is PostgreSQL 18.
  expect(view.database).toMatch(/^PostgreSQL 18(\.\d+)?$/);
});

it('gives the day of the first account as the day of the installation', async () => {
  const [first] = await yana.db.db.select({ at: user.createdAt }).from(user).orderBy(user.createdAt).limit(1);
  expect((await about()).installedAt).toBe(first?.at.toISOString());
});

it('tells the published date only when it knows it', async () => {
  expect(await about()).toMatchObject({ publishedAt: null, newer: null, upToDate: false });
  await release('1.0.0');
  expect(await about()).toMatchObject({ publishedAt: '2026-12-20T10:00:00Z', newer: null, upToDate: true });
  await release('1.1.0');
  expect(await about()).toMatchObject({ publishedAt: null, newer: '1.1.0', upToDate: false });
});

it('does not say up to date when the last check failed or the check is off', async () => {
  await release('1.0.0', true);
  expect((await about()).upToDate).toBe(false);
  await release('1.0.0');
  yana.config.UPDATE_CHECK = 'off';
  expect((await about()).upToDate).toBe(false);
  yana.config.UPDATE_CHECK = 'on';
});

it('is for admins only', async () => {
  expect((await person.get(API)).status).toBe(403);
  expect((await yana.browser().get(API)).status).toBe(401);
});
