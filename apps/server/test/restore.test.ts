import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { BackupsView, RecoveryKey } from '@app/contracts';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { sealTo } from '../src/backups/archive';
import {
  check,
  clean,
  describe as describeBackup,
  load,
  saveFirst,
  stopComputers,
  swap,
  swapBegan,
} from '../src/backups/restore';
import { ManagedService } from '../src/plugins/managed.service';
import { createSetupLink } from '../src/setup/links';
import { startFakeVolumes } from './fake-volumes';
import { PUBLIC_URL, startYana, type Yana } from './harness';

let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let key: string;
let routines: string;
let fake: Awaited<ReturnType<typeof startFakeVolumes>>;
// The computer of the assistant, its space's shared folder.
let home: string;
let shared: string;
// The backup that the tests restore.
let backup: string;
const signal = new AbortController().signal;

const query = async (question: string) => (await yana.db.pool.query(question)).rows;
const people = async () => (await query('select email from "user" order by email')).map((row) => row.email);
const files = () => readdirSync(yana.config.FILES_DIR).sort();
const write = (name: string, text: string) => writeFileSync(join(yana.config.FILES_DIR, name), text);
// A copy of the backup that a test may damage.
const copy = () => {
  const folder = join(mkdtempSync(join(tmpdir(), 'yana-copy-')), 'copy');
  cpSync(backup, folder, { recursive: true });
  return folder;
};
const edit = (folder: string, change: (list: Record<string, unknown>) => void) => {
  const list = JSON.parse(readFileSync(join(folder, 'backup.json'), 'utf8'));
  change(list);
  writeFileSync(join(folder, 'backup.json'), JSON.stringify(list));
};
// PostgreSQL lets nobody rename a database in use. The pool connects again by itself.
const disconnect = async () => {
  const client = new pg.Client({ connectionString: yana.config.DATABASE_URL.replace(/\/[^/]*$/, '/postgres') });
  await client.connect();
  await client.query(
    'select pg_terminate_backend(pid) from pg_stat_activity where datname is not null and pid <> pg_backend_pid()',
  );
  await client.end();
};
async function restore(folder: string): Promise<void> {
  await yana.restart(async () => {
    await load(yana.config, folder, key);
    await disconnect();
    await swap(yana.config, folder);
    await clean(yana.config);
  });
}

beforeAll(async () => {
  fake = await startFakeVolumes();
  yana = await startYana(fake.config);
  yana.db.pool.on('error', () => undefined);
  yana.config.PG_RESTORE = [
    ...['docker', 'exec', '-i', yana.container.getId(), 'pg_restore', '--exit-on-error', '--single-transaction'],
    ...['--no-owner', '-U', yana.container.getUsername(), '-d', `${yana.container.getDatabase()}_restore`],
  ];
  admin = yana.browser();
  const token = new URL((await createSetupLink(yana.db.db, PUBLIC_URL)) ?? '').searchParams.get('token') ?? '';
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Sam', email: 'sam@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token },
  );
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  const space = await admin.post('/api/spaces', { name: 'Home', assistantName: 'Nora' });
  home = `home/${space.json.mainAssistantId}`;
  shared = `shared/${space.json.id}`;
  fake.put(home, 'home as in the backup');
  fake.put(shared, 'shared as in the backup');
  routines = `/api/assistants/${space.json.mainAssistantId}/routines`;
  expect((await admin.post(routines, { message: 'Call', date: '2099-03-07', time: '09:00' })).status).toBe(201);
  write('kept.txt', 'as in the backup');
  await query(`insert into managed_plugins (owner,user_id,plugin,image,previous_image,desired,state,failures,retry_at)
    select u.id,u.id,v.plugin,'target','old',v.desired,v.state,3,now()+interval '1 day' from "user" u
    cross join (values ('active','running','running'),('upgrade','running','pending'),('deleting','delete','failed'),
      ('retained','retain','retained')) as v(plugin,desired,state)`);
  await query(`insert into managed_plugins (owner,plugin,image,retry_at)
    values ('former','orphan','target',now()+interval '1 day')`);
  await query(`insert into managed_revocations (installation, credential, retry_at)
    select id,'sealed',now()+interval '1 day' from managed_plugins where plugin in ('active','orphan')`);
  await query(`insert into speech_policy (version,enabled,minutes,micro_usd) values(gen_random_uuid(),true,60,0)`);
  await query(`insert into speech_jobs(key,account,generation,owner,installation,model,month,duration_ms,micro_usd,state)
    select 'held',gen_random_uuid(),gen_random_uuid(),owner,id,'local','2026-12',1000,0,'dispatching' from managed_plugins where plugin='active'`);
  await query(
    `insert into plugins(id,user_id,kind,name,slug) select installation,owner,'server','Voice','voice' from speech_jobs`,
  );
  await query(
    `insert into plugin_accounts(id,plugin_id,sign_in) select account,installation,'sealed' from speech_jobs`,
  );
  await query(`insert into speech_grants(account,owner,installation,image,version,generation,selection,since,credential)
    select account,owner,installation,'target',version,generation,'{"mode":"all"}',now(),'worker' from speech_jobs cross join speech_policy`);
  await query(`insert into speech_outbox(key,account,sealed) select key,account,'result' from speech_jobs`);
  key = ((await admin.post('/api/settings/backups/key')).json as RecoveryKey).key;
  await admin.post('/api/settings/backups/on');
  expect((await admin.post('/api/settings/backups/run')).status).toBe(204);
  await vi.waitFor(
    async () => expect(((await admin.get('/api/settings/backups')).json as BackupsView).backups).toHaveLength(1),
    { timeout: 60_000, interval: 100 },
  );
  const [made] = ((await admin.get('/api/settings/backups')).json as BackupsView).backups;
  backup = join(yana.config.BACKUP_DATA_DIR, made?.id ?? '');
}, 180_000);

afterAll(async () => {
  await yana?.close();
  fake?.close();
});

it('refuses a wrong key, a cut part and a newer Yana before anything is touched', async () => {
  await expect(check(yana.config, backup, `${key.slice(0, -1)}${key.endsWith('2') ? '3' : '2'}`)).rejects.toMatchObject(
    {
      wrongKey: true,
    },
  );
  const cut = copy();
  truncateSync(join(cut, 'database.age'), 100);
  await expect(describeBackup(cut)).rejects.toThrow('database.age is incomplete');
  const newer = copy();
  edit(newer, (list) => {
    list.migrations = 9999;
  });
  await expect(check(yana.config, newer, key)).rejects.toThrow('newer version');
  expect(await check(yana.config, backup, key)).toEqual({
    SECRETS_KEY: yana.config.SECRETS_KEY,
    AUTH_SECRET: yana.config.AUTH_SECRET,
  });
});

it('stops current plugins even for a backup without computer files and refuses to proceed if the manager is down', async () => {
  const folder = copy();
  edit(folder, (list) => {
    delete list.volumes;
  });
  const [added] = await query(`insert into managed_plugins (owner,user_id,plugin,image,retry_at)
    select id,id,'newer','target',now()+interval '1 day' from "user" returning id,owner`);
  try {
    fake.state.up = false;
    await expect(stopComputers(yana.config, folder)).rejects.toThrow();
    fake.state.up = true;
    fake.managed.length = 0;
    await stopComputers(yana.config, folder);
    expect(fake.managed).toContainEqual({ id: added.id, owner: added.owner, plugin: 'newer', action: 'stop' });
    expect(fake.managed.every((command) => command.action === 'stop')).toBe(true);
  } finally {
    fake.state.up = true;
    await query(`delete from managed_plugins where plugin='newer'`);
  }
});

it('puts back the database and the files, with routines paused, and can be undone', async () => {
  await admin.post('/api/people', { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' });
  write('kept.txt', 'changed later');
  write('later.txt', 'made later');
  fake.put(home, 'home later');

  const before = await saveFirst(yana.config, key, backup);
  expect(before).toMatch(/^before-restore-\d{4}-/);
  // Not one of the page's backups.
  expect((await admin.get('/api/settings/backups')).json).toMatchObject({ others: 0, backups: [{}] });

  const planned = "select backups->'schedule'->>'every' as every, backups ? 'next' as next from server_settings";
  expect(await query(planned)).toEqual([{ every: 'day', next: true }]);
  await restore(backup);
  expect(await query('select enabled from speech_policy')).toEqual([{ enabled: false }]);
  expect(await query('select account from speech_grants')).toEqual([]);
  expect(await query('select key from speech_outbox')).toEqual([]);
  expect(await query('select state from speech_jobs')).toEqual([{ state: 'uncertain' }]);
  fake.managed.length = 0;
  await yana.app.get(ManagedService).tick();
  expect(fake.managed).toEqual([]);
  expect(
    await query(`select plugin from managed_revocations join managed_plugins on installation=managed_plugins.id`),
  ).toEqual([{ plugin: 'active' }]);
  expect(
    await query(`select plugin,desired,state,previous_image,failures,retry_at from managed_plugins order by plugin`),
  ).toEqual(
    ['active', 'deleting', 'retained', 'upgrade'].map((plugin) => ({
      plugin,
      desired: plugin === 'retained' ? 'retain' : 'paused',
      state: plugin === 'retained' ? 'retained' : 'paused',
      previous_image: null,
      failures: 0,
      retry_at: null,
    })),
  );
  // No automatic backup starts for a time before the restore.
  expect(await query(planned)).toEqual([{ every: 'day', next: false }]);
  expect(await people()).toEqual(['sam@example.com']);
  expect(files()).toEqual(['kept.txt']);
  expect(readFileSync(join(yana.config.FILES_DIR, 'kept.txt'), 'utf8')).toBe('as in the backup');
  expect([fake.text(home), fake.text(shared)]).toEqual(['home as in the backup', 'shared as in the backup']);
  const again = yana.browser();
  const signIn = { email: 'sam@example.com', password: 'correct horse 1' };
  expect((await again.post('/api/auth/sign-in/email', signIn)).status).toBe(200);
  expect((await again.get(routines)).json).toMatchObject({ paused: true, routines: [{ enabled: true }] });
  // A sealed secret opens.
  expect((await again.post('/api/settings/backups/key/show', { password: signIn.password })).json).toEqual({ key });

  await restore(join(yana.config.BACKUP_DATA_DIR, before));
  expect(await people()).toEqual(['mira@example.com', 'sam@example.com']);
  expect(files()).toEqual(['kept.txt', 'later.txt']);
  expect(fake.text(home)).toBe('home later');
}, 180_000);

it('leaves everything as it was when a part is damaged', async () => {
  const [was, had] = [await people(), files()];
  const damaged = copy();
  // The right size, but not what was written.
  const path = join(damaged, 'files.tar.gz.age');
  const bytes = readFileSync(path);
  bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1;
  writeFileSync(path, bytes);
  await expect(load(yana.config, damaged, key)).rejects.toThrow('This backup is damaged');

  const wrong = copy();
  rmSync(join(wrong, 'database.age'));
  const bytesNow = await sealTo(
    join(wrong, 'database.age'),
    Readable.from([Buffer.from('PGDMP and no more')]),
    key,
    signal,
  );
  edit(wrong, (list) => {
    for (const part of list.parts as { name: string; bytes: number }[])
      if (part.name === 'database.age') part.bytes = bytesNow;
  });
  await expect(load(yana.config, wrong, key)).rejects.toThrow('ended with');

  fake.wrong.set(shared, 'load');
  await expect(load(yana.config, backup, key)).rejects.toThrow('It broke off');
  // The next save would have no copy of it: the restore ends before anything is replaced.
  fake.wrong.clear();
  fake.wrong.set(home, 'refused');
  await expect(saveFirst(yana.config, key, backup)).rejects.toThrow('image is missing');
  fake.wrong.clear();
  expect([...fake.volumes.values()].map((each) => each.loaded)).toEqual([null, null]);
  expect(fake.text(home)).toBe('home later');

  expect(await people()).toEqual(was);
  expect(files()).toEqual(had);
  expect(await query("select datname from pg_database where datname like '%_restore'")).toEqual([]);
}, 120_000);

it('refuses to change places while Yana runs, and finishes a change that broke off', async () => {
  await yana.restart(async () => {
    await load(yana.config, backup, key);
    const inUse = await yana.db.pool.connect();
    await expect(swap(yana.config, backup)).rejects.toThrow('being accessed');
    inUse.release();
    expect(await swapBegan(yana.config)).toBe(false);

    // Breaks off after the databases and before the files.
    await disconnect();
    const folder = yana.config.FILES_DIR;
    await expect(swap({ ...yana.config, FILES_DIR: join(folder, 'kept.txt') }, backup)).rejects.toThrow();
    expect(await swapBegan(yana.config)).toBe(true);
    await load(yana.config, backup, key);
    await disconnect();
    // And once more, between two computers.
    fake.wrong.set(shared, 'swap');
    await expect(swap(yana.config, backup)).rejects.toThrow('It broke off');
    fake.wrong.clear();
    await load(yana.config, backup, key);
    await disconnect();
    await swap(yana.config, backup);
    await clean(yana.config);
    expect(await swapBegan(yana.config)).toBe(false);
  });
  expect(await people()).toEqual(['sam@example.com']);
  expect(files()).toEqual(['kept.txt']);
  expect(existsSync(join(yana.config.FILES_DIR, '.restore-old'))).toBe(false);
  expect([fake.text(home), fake.text(shared)]).toEqual(['home as in the backup', 'shared as in the backup']);
}, 180_000);
