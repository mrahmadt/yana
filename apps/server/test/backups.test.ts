import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import type { BackupsView, RecoveryKey } from '@app/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { openFrom } from '../src/backups/archive';
import { BackupsService } from '../src/backups/backups.service';
import { keyIdOf } from '../src/backups/recovery-key';
import { createSetupLink } from '../src/setup/links';
import { startFakeVolumes } from './fake-volumes';
import { PUBLIC_URL, startYana, type Yana } from './harness';

let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let person: ReturnType<Yana['browser']>;
let key: string;
let dir: string;
let pgDump: string[] | undefined;
const API = '/api/settings/backups';

const view = async () => {
  const answer = await admin.get(API);
  expect(answer.status).toBe(200);
  return answer.json as BackupsView;
};
// Waits until no backup runs.
async function settled(): Promise<BackupsView> {
  for (;;) {
    const now = await view();
    if (!now.running) return now;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
async function backUp(): Promise<BackupsView> {
  expect((await admin.post(`${API}/run`)).status).toBe(204);
  return await settled();
}
// Runs a program without holding the server, which lives in this process: a held one loses its database connections.
const run = (program: string, args: string[], input?: Buffer) =>
  new Promise<string>((resolve, reject) => {
    const child = execFile(program, args, (error, out) => (error ? reject(error) : resolve(out)));
    child.stdin?.end(input);
  });
const partials = () => readdirSync(dir).filter((name) => name.startsWith('.partial-'));
const opened = async (id: string, name: string) => buffer(await openFrom(join(dir, id, name), key));
// Stands in for pg_dump: a shell command.
const dumpWith = (script: string) => {
  yana.config.PG_DUMP = ['sh', '-c', script];
};
const dumpAsUsual = () => {
  yana.config.PG_DUMP = pgDump;
};

beforeAll(async () => {
  yana = await startYana();
  dir = yana.config.BACKUP_DATA_DIR;
  pgDump = yana.config.PG_DUMP;
  admin = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Sam', email: 'sam@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token },
  );
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  await admin.post('/api/people', { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' });
  person = yana.browser();
  await person.post('/api/auth/sign-in/email', { email: 'mira@example.com', password: 'correct horse 2' });
});

afterAll(async () => {
  await yana?.close();
});

describe('turning on', () => {
  it('is for the admin only', async () => {
    expect((await person.get(API)).status).toBe(403);
    expect((await person.get(`${API}/attention`)).status).toBe(403);
    expect((await person.put(API, { keep: 3, computers: true })).status).toBe(403);
    for (const path of ['key', 'on', 'key/show', 'run', 'stop'])
      expect((await person.post(`${API}/${path}`, { password: 'correct horse 2' })).status).toBe(403);
    expect((await person.request('DELETE', `${API}/2026-12-23-0300`)).status).toBe(403);
  });

  it('gives one key, which stays the same until backups are on', async () => {
    expect(await view()).toMatchObject({ on: false, keep: 7, backups: [], running: null, failure: null });
    expect((await admin.post(`${API}/on`)).status).toBe(400);
    const answers = await Promise.all([admin.post(`${API}/key`), admin.post(`${API}/key`)]);
    key = (answers[0].json as RecoveryKey).key;
    expect(answers[1].json).toEqual({ key });
    expect((await admin.post(`${API}/run`)).status).toBe(400);
    expect((await admin.post(`${API}/on`)).status).toBe(204);
    expect((await view()).on).toBe(true);
    expect((await admin.post(`${API}/key`)).status).toBe(409);
  });

  it('shows the key again after the password only, and leaves the vault closed', async () => {
    expect((await admin.post(`${API}/key/show`, { password: 'correct horse 1' })).json).toEqual({ key });
    expect((await admin.get('/api/vault/unlock')).json).toEqual({ until: null });
    for (let tries = 0; tries < 5; tries += 1)
      expect((await admin.post(`${API}/key/show`, { password: 'wrong' })).status).toBe(400);
    expect((await admin.post(`${API}/key/show`, { password: 'correct horse 1' })).status).toBe(429);
  });
});

describe('a backup', () => {
  it('holds the database, the files and the secrets, and opens with the key only', async () => {
    mkdirSync(join(yana.config.FILES_DIR, 'one'));
    writeFileSync(join(yana.config.FILES_DIR, 'one', 'تقرير.txt'), 'the file');
    const now = await backUp();
    expect(now.failure).toBeNull();
    expect(now.backups).toHaveLength(1);
    const [backup] = now.backups;
    expect(backup).toMatchObject({ by: 'Sam', id: expect.stringMatching(/^\d{4}-\d{2}-\d{2}-\d{4}$/) });
    const id = backup?.id ?? '';

    // Into an empty database, as a restore does.
    const dump = await opened(id, 'database.age');
    expect(dump.subarray(0, 5).toString()).toBe('PGDMP');
    const inDatabase = (args: string[], input?: Buffer) =>
      run('docker', ['exec', '-i', yana.container.getId(), ...args], input);
    const user = yana.container.getUsername();
    await inDatabase(['createdb', '-U', user, 'restored']);
    await inDatabase(['pg_restore', '--exit-on-error', '--no-owner', '-U', user, '-d', 'restored'], dump);
    const ask = async (question: string) =>
      (await inDatabase(['psql', '-U', user, '-d', 'restored', '-tAc', question])).trim();
    expect(await ask('select name from server_settings')).toBe('Home');
    expect(await ask('select count(*) from "user"')).toBe('2');
    expect(await ask("select count(*) from server_secrets where name = 'backups.key'")).toBe('1');

    const files = await opened(id, 'files.tar.gz.age');
    expect(await run('tar', ['-xzOf', '-', './one/تقرير.txt'], files)).toBe('the file');
    const password = new URL(yana.config.DATABASE_URL).password;
    expect(JSON.parse((await opened(id, 'secrets.age')).toString())).toEqual({
      SECRETS_KEY: yana.config.SECRETS_KEY,
      AUTH_SECRET: yana.config.AUTH_SECRET,
      POSTGRES_PASSWORD: password,
    });
    await expect(openFrom(join(dir, id, 'secrets.age'), `${key.slice(0, -1)}!`)).rejects.toThrow();

    const list = readFileSync(join(dir, id, 'backup.json'), 'utf8');
    expect(JSON.parse(list)).toMatchObject({ format: 1, id, server: 'Home', keyId: keyIdOf(key) });
    expect(JSON.parse(list).migrations).toBeGreaterThan(70);
    for (const secret of [key, yana.config.SECRETS_KEY, yana.config.AUTH_SECRET]) expect(list).not.toContain(secret);
  }, 120_000);

  it('that ends while the page is read is still shown as running, so the page asks again', async () => {
    dumpWith('sleep 1; exit 1');
    expect((await admin.post(`${API}/run`)).status).toBe(204);
    const disk = vi.spyOn(BackupsService.prototype as never as { folder: () => unknown }, 'folder');
    disk.mockImplementationOnce(async function (this: { running: { done: Promise<void> } | null }) {
      await this.running?.done;
      return { path: './backups', ready: true, freeBytes: null };
    } as never);
    expect((await view()).running).not.toBeNull();
    disk.mockRestore();
    expect((await settled()).failure?.reason).toBe('failed');
    dumpAsUsual();
  });

  it('that breaks off is never listed, and the next good one clears the failure', async () => {
    const before = (await view()).backups;
    dumpWith('printf PGDMP; exit 1');
    const failed = await backUp();
    expect(failed.failure?.reason).toBe('failed');
    expect(failed.backups).toEqual(before);
    expect(partials()).toEqual([]);
    dumpAsUsual();
    const good = await backUp();
    expect(good.failure).toBeNull();
    expect(good.backups).toHaveLength(before.length + 1);
  });

  it('runs alone, and can be stopped', async () => {
    const before = (await view()).backups;
    dumpWith('printf PGDMP; exec sleep 60');
    expect((await admin.post(`${API}/run`)).status).toBe(204);
    expect((await admin.post(`${API}/run`)).status).toBe(409);
    expect((await view()).running).toMatchObject({ by: 'Sam', part: 'database' });
    expect((await admin.post(`${API}/stop`)).status).toBe(204);
    expect(await view()).toMatchObject({ running: null, failure: null, backups: before });
    expect(partials()).toEqual([]);
    dumpAsUsual();
  });

  it('says when the folder is missing or full', async () => {
    yana.config.BACKUP_DATA_DIR = join(dir, 'missing');
    expect((await view()).folder).toEqual({ path: './backups', ready: false, freeBytes: null });
    expect((await backUp()).failure?.reason).toBe('folder');
    yana.config.BACKUP_DATA_DIR = dir;
  });

  it('that would not fit does not start', async () => {
    const before = (await view()).backups;
    const disk = vi.spyOn(BackupsService.prototype as never as { folder: () => unknown }, 'folder');
    disk.mockResolvedValue({ path: './backups', ready: true, freeBytes: 1_000_000 });
    expect((await backUp()).failure?.reason).toBe('space');
    expect((await view()).backups).toEqual(before);
    // Without computers, a small server needs less.
    const { COMPUTERS_SECRET } = yana.config;
    yana.config.COMPUTERS_SECRET = '';
    disk.mockResolvedValue({ path: './backups', ready: true, freeBytes: 500_000_000 });
    const small = await backUp();
    expect(small.failure).toBeNull();
    await admin.request('DELETE', `${API}/${small.backups[0]?.id}`);
    yana.config.COMPUTERS_SECRET = COMPUTERS_SECRET;
    disk.mockRestore();
  });
});

describe('the list', () => {
  it('keeps the newest ones, and never touches another server’s or an unknown folder', async () => {
    // Another server's backup, an older half-copied one and something else in the same folder.
    const [newest] = (await view()).backups;
    const other = join(dir, '2020-01-01-0000');
    mkdirSync(other);
    const list = JSON.parse(readFileSync(join(dir, newest?.id ?? '', 'backup.json'), 'utf8'));
    writeFileSync(join(other, 'backup.json'), JSON.stringify({ ...list, keyId: '0'.repeat(16), parts: [] }));
    mkdirSync(join(dir, 'photos'));
    expect((await view()).others).toBe(1);

    expect((await admin.put(API, { keep: 0, computers: true })).status).toBe(400);
    expect((await admin.put(API, { keep: 1, computers: true })).status).toBe(204);
    // Nothing is deleted before the next good backup.
    expect((await view()).backups).toHaveLength(2);
    const now = await backUp();
    expect(now.keep).toBe(1);
    expect(now.backups).toHaveLength(1);
    expect(now.backups[0]?.id).not.toBe(newest?.id);
    expect(existsSync(other)).toBe(true);
    expect(existsSync(join(dir, 'photos'))).toBe(true);
  });

  it('leaves out a damaged backup, and does not count it among those to keep', async () => {
    const [good] = (await view()).backups;
    await admin.put(API, { keep: 2, computers: true });
    const [damaged] = (await backUp()).backups;
    truncateSync(join(dir, damaged?.id ?? '', 'files.tar.gz.age'), 10);
    expect((await view()).backups.map((backup) => backup.id)).toEqual([good?.id]);
    expect((await backUp()).backups.map((backup) => backup.id)).toContain(good?.id);
  });

  it('deletes one backup, and nothing outside it', async () => {
    const [first] = (await view()).backups;
    expect((await admin.request('DELETE', `${API}/2020-01-01-0000`)).status).toBe(404);
    expect((await admin.request('DELETE', `${API}/..%2Fphotos`)).status).toBe(404);
    expect((await admin.request('DELETE', `${API}/${first?.id}`)).status).toBe(204);
    expect((await view()).backups.some((backup) => backup.id === first?.id)).toBe(false);
    expect(existsSync(join(dir, first?.id ?? ''))).toBe(false);
  });
});

describe('a restart', () => {
  it('during a backup removes the half folder and says so', async () => {
    dumpWith('printf PGDMP; exec sleep 60');
    expect((await admin.post(`${API}/run`)).status).toBe(204);
    await yana.restart();
    dumpAsUsual();
    expect((await settled()).failure?.reason).toBe('interrupted');
    expect(partials()).toEqual([]);
    expect((await backUp()).failure).toBeNull();
  });

  it('after a hard stop finds what was left, but not another server’s', async () => {
    const mine = join(dir, `.partial-${keyIdOf(key)}-1`);
    const other = join(dir, `.partial-${'0'.repeat(16)}-1`);
    await yana.restart(async () => {
      mkdirSync(mine);
      mkdirSync(other);
    });
    await expect.poll(async () => (await view()).failure?.reason).toBe('interrupted');
    await expect.poll(() => existsSync(mine)).toBe(false);
    expect(existsSync(other)).toBe(true);
  });
});

describe('computers', () => {
  let fake: Awaited<ReturnType<typeof startFakeVolumes>>;
  let home: string;
  let other: string;
  let shared: string;
  const newest = async () => (await settled()).backups[0];

  beforeAll(async () => {
    fake = await startFakeVolumes();
    Object.assign(yana.config, fake.config);
    await admin.put(API, { keep: 1, computers: true });
    const space = (await admin.post('/api/spaces', { name: 'Family', assistantName: 'Nora' })).json;
    const second = (await admin.post('/api/spaces', { name: 'Work', assistantName: 'Omar' })).json;
    home = `home/${space.mainAssistantId}`;
    other = `home/${second.mainAssistantId}`;
    shared = `shared/${space.id}`;
    fake.put(home, 'files of Nora');
    fake.put(other, 'files of Omar');
    fake.put(shared, 'files of Family');
    // Its assistant is gone.
    fake.put(`home/${randomUUID()}`, 'nobody');
  });
  afterAll(() => {
    Object.assign(yana.config, { COMPUTERS_SECRET: '' });
    fake.close();
  });

  it('are in a backup, each on its own and encrypted, unless they are left out', async () => {
    const now = await backUp();
    expect(now).toMatchObject({ computers: true, failure: null });
    expect(now.backups[0]).toMatchObject({ computers: 2, skipped: [] });
    const id = now.backups[0]?.id ?? '';
    expect((await opened(id, `${home.replace('/', '-')}.tar.gz.age`)).toString()).toBe('files of Nora');
    expect((await opened(id, `${shared.replace('/', '-')}.tar.gz.age`)).toString()).toBe('files of Family');
    expect(readdirSync(join(dir, id))).toHaveLength(7);

    await admin.put(API, { keep: 2, computers: false });
    expect((await backUp()).backups[0]).toMatchObject({ computers: null, skipped: [] });
    await admin.put(API, { keep: 1, computers: true });
  });

  it('that cannot be copied are left out and named, and the last copy of them stays', async () => {
    await backUp();
    const good = (await newest())?.id;
    fake.wrong.set(home, 'refused').set(other, 'breaks');
    for (let round = 0; round < 3; round += 1) await backUp();
    const now = await view();
    expect(now.failure).toBeNull();
    expect(now.backups).toHaveLength(2);
    expect(now.backups[0]).toMatchObject({ computers: 0, skipped: [{ kind: 'home', name: 'Nora' }, { name: 'Omar' }] });
    expect(now.backups[1]?.id).toBe(good);
    expect(now.attention).toBe(true);
    expect(readdirSync(join(dir, now.backups[0]?.id ?? '')).some((name) => name.startsWith('home-'))).toBe(false);
    fake.wrong.clear();
    expect(await backUp()).toMatchObject({ attention: false, backups: [{ skipped: [] }] });
  });

  it('do not stop the backup of the server when their service is away', async () => {
    fake.state.up = false;
    await yana.db.pool.query("insert into computers (assistant_id, state) values ($1, 'asleep')", [home.slice(5)]);
    expect((await backUp()).backups[0]).toMatchObject({
      computers: 0,
      skipped: [{ name: 'Nora' }, { kind: 'shared', name: 'Family' }],
    });
    fake.state.up = true;
  });

  it('show which one is copied, and Stop ends it', async () => {
    fake.wrong.set(home, 'hangs');
    const before = (await view()).backups;
    expect((await admin.post(`${API}/run`)).status).toBe(204);
    await expect
      .poll(async () => (await view()).running, { timeout: 20_000 })
      .toMatchObject({ part: 'computers', folder: { kind: 'home', name: 'Nora', number: 1, of: 3 } });
    expect((await admin.post(`${API}/stop`)).status).toBe(204);
    expect(await view()).toMatchObject({ running: null, failure: null, backups: before });
    expect(partials()).toHaveLength(1);
    fake.wrong.clear();
  });
});

describe('automatic backups', () => {
  const daily = { every: 'day', weekday: 5, day: 1, time: '03:00' } as const;
  const set = async (schedule: object | null) =>
    expect((await admin.put(API, { keep: 20, computers: false, schedule })).status).toBe(204);
  const at = (iso: string) => vi.setSystemTime(new Date(iso));
  const check = async () => {
    await yana.app.get(BackupsService).check();
    return await settled();
  };
  const newest = async () => (await view()).backups[0]?.id;

  // Only the date is set: waits go on as usual. Riyadh is 3 hours ahead of UTC, without clock changes.
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-03-06T09:00:00Z') });
    // The sign-in of today has ended by then.
    await admin.post('/api/auth/sign-in/email', { email: 'sam@example.com', password: 'correct horse 1' });
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  it('start every day at 03:00 when backups are turned on', async () => {
    // The clock was set after that: the plan is of the present date.
    const { schedule, nextAt } = await view();
    expect(schedule).toEqual({ every: 'day', weekday: 0, day: 1, time: '03:00' });
    expect(nextAt).not.toBeNull();
  });

  it('are planned on the server’s clock', async () => {
    await set(daily);
    expect(await view()).toMatchObject({ nextAt: '2030-03-07T00:00:00.000Z', timeZone: 'Asia/Riyadh' });
    await set({ ...daily, every: 'week' });
    expect((await view()).nextAt).toBe('2030-03-08T00:00:00.000Z');
    await set({ ...daily, every: 'month' });
    expect((await view()).nextAt).toBe('2030-04-01T00:00:00.000Z');
    expect((await admin.put(API, { keep: 20, computers: false, schedule: { ...daily, day: 31 } })).status).toBe(400);
    await set(null);
    expect(await view()).toMatchObject({ schedule: null, nextAt: null });
  });

  it('run when they are due, and once for all the times that Yana was off', async () => {
    await set(daily);
    const before = await newest();
    at('2030-03-06T23:59:00Z');
    expect((await check()).backups[0]?.id).toBe(before);
    at('2030-03-07T00:00:10Z');
    const first = await check();
    expect(first.backups[0]).toMatchObject({ id: '2030-03-07-0300', by: null });
    expect(first.nextAt).toBe('2030-03-08T00:00:00.000Z');
    expect((await check()).backups[0]?.id).toBe('2030-03-07-0300');
    at('2030-03-12T10:00:00Z');
    const { backups, nextAt } = await check();
    expect(backups.slice(0, 2).map(({ id }) => id)).toEqual(['2030-03-12-1300', '2030-03-07-0300']);
    expect(nextAt).toBe('2030-03-13T00:00:00.000Z');
  });

  it('do not lose their time when only another setting is saved', async () => {
    at('2030-03-13T00:00:10Z');
    expect((await admin.put(API, { keep: 21, computers: false, schedule: daily })).status).toBe(204);
    expect((await check()).backups[0]?.id).toBe('2030-03-13-0300');
  });

  it('that fail are planned again, and marked for admins until one works', async () => {
    const mark = async () => (await admin.get(`${API}/attention`)).json;
    expect(await mark()).toEqual({ attention: false });
    dumpWith('exit 1');
    at('2030-03-14T00:00:10Z');
    expect(await check()).toMatchObject({
      failure: { reason: 'failed' },
      attention: true,
      nextAt: '2030-03-15T00:00:00.000Z',
    });
    dumpAsUsual();
    expect(await mark()).toEqual({ attention: true });
    await backUp();
    expect(await mark()).toEqual({ attention: false });
  });

  it('leave a backup that runs already alone', async () => {
    dumpWith('sleep 1; exit 1');
    expect((await admin.post(`${API}/run`)).status).toBe(204);
    at('2030-03-15T00:00:10Z');
    await yana.app.get(BackupsService).check();
    expect((await view()).running?.by).toBe('Sam');
    const { nextAt } = await settled();
    dumpAsUsual();
    expect(nextAt).toBe('2030-03-16T00:00:00.000Z');
    await backUp();
  });

  it('are planned anew when a restore took the time away', async () => {
    await yana.db.pool.query("update server_settings set backups = backups - 'next'");
    const before = await newest();
    const now = await check();
    expect([now.nextAt, now.backups[0]?.id]).toEqual(['2030-03-16T00:00:00.000Z', before]);
  });

  it('do not run when they are off', async () => {
    await set(null);
    const before = await newest();
    at('2030-03-17T00:00:00Z');
    expect((await check()).backups[0]?.id).toBe(before);
  });
});
