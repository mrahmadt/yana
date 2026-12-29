import { spawn } from 'node:child_process';
import { chown, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import pg from 'pg';
import type { ComputerClient } from '../computers/client';
import type { Config } from '../config';
import { createDb, migrationCount } from '../db';
import { openFrom } from './archive';
import { keyIdOf } from './recovery-key';
import {
  computersOf,
  DATABASE_PART,
  databaseOf,
  FILES_PART,
  type Manifest,
  RESTORE_FOLDER,
  readManifest,
  SECRETS_PART,
  volumePart,
  writeBackup,
} from './write';

// The restore of the whole server, run by `scripts/restore.sh` while Yana is stopped, in a container of its own.
// Everything is loaded beside what is there; `swap` then puts it in its place.

// A problem to tell the person in its own words. `wrongKey`: another key may work.
export class RestoreProblem extends Error {
  constructor(
    message: string,
    readonly wrongKey = false,
  ) {
    super(message);
  }
}

// Files that wait for the swap, and the earlier ones after it.
const NEW_FILES = `${RESTORE_FOLDER}new`;
const OLD_FILES = `${RESTORE_FOLDER}old`;
// The user that the server runs as in its container.
const SERVER_USER = 1000;

const names = (config: Config) => {
  const live = decodeURIComponent(new URL(config.DATABASE_URL).pathname.slice(1));
  return { live, loaded: `${live}_restore`, old: `${live}_before_restore` };
};
const quoted = pg.escapeIdentifier;

async function onDatabase<T>(config: Config, database: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const url = new URL(config.DATABASE_URL);
  url.pathname = `/${encodeURIComponent(database)}`;
  const client = new pg.Client({ connectionString: url.href });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

// On the database that every PostgreSQL has: one in use cannot be renamed or dropped.
const onServer = <T>(config: Config, work: (client: pg.Client) => Promise<T>) => onDatabase(config, 'postgres', work);
const exists = async (client: pg.Client, database: string) =>
  (await client.query('select 1 from pg_database where datname = $1', [database])).rowCount === 1;

export async function describe(folder: string): Promise<Manifest> {
  const manifest = await readManifest(folder).catch((error) => {
    throw new RestoreProblem(
      `This is not a complete backup: ${error instanceof Error ? error.message.split('\n')[0] : error}`,
    );
  });
  if (!manifest.parts.some((part) => part.name === DATABASE_PART))
    throw new RestoreProblem('This holds one computer only. Restore it in Yana: Settings, This server, Backups.');
  return manifest;
}

// Whether this backup and key can be restored here. Changes nothing. Gives the backup's secrets for `.env`.
export async function check(
  config: Config,
  folder: string,
  key: string,
): Promise<{ SECRETS_KEY: string; AUTH_SECRET: string }> {
  const manifest = await describe(folder);
  if (manifest.keyId !== keyIdOf(key)) throw new RestoreProblem('This is not the recovery key of this backup.', true);
  if (manifest.migrations > (await migrationCount()))
    throw new RestoreProblem('This backup is from a newer version of Yana. Update Yana here, then restore.');
  const parts = manifest.parts.map((part) => part.name);
  for (const part of [DATABASE_PART, FILES_PART, SECRETS_PART, ...(manifest.volumes ?? []).map(volumePart)])
    if (!parts.includes(part)) throw new RestoreProblem(`This backup has no ${part}.`);
  const client = clientFor(config, manifest);
  // It may just have been started.
  for (let tries = 1; client; tries += 1)
    try {
      await client.volumes();
      break;
    } catch (error) {
      if (tries === 10)
        throw new RestoreProblem(
          `The service for assistants' computers does not answer (${(error as Error).message}). See:  docker compose logs computers`,
        );
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  const { SECRETS_KEY, AUTH_SECRET } = JSON.parse(
    (await buffer(await openFrom(join(folder, SECRETS_PART), key))).toString(),
  );
  return { SECRETS_KEY, AUTH_SECRET };
}

// The computer service, when the backup holds files of computers and this machine has computers.
const clientFor = (config: Config, manifest: Manifest): ComputerClient | null =>
  manifest.volumes?.length ? computersOf(config) : null;

// Backups made before managed plugins have no table. The first version had no previous image.
async function managedColumns(client: pg.Client) {
  const { rows } = await client.query<{ column_name: string }>(`select column_name from information_schema.columns
    where table_schema='public' and table_name='managed_plugins'`);
  return new Set(rows.map((row) => row.column_name));
}

// Stop the current installations, including those added since the backup. Their volumes
// stay on the host and are independent of whether the backup includes computer files.
export async function stopComputers(config: Config, folder: string): Promise<void> {
  const manifest = await describe(folder);
  const { live, old } = names(config);
  // Between database renames the first attempt has already stopped the plugins.
  const betweenRenames = await onServer(config, async (db) => !(await exists(db, live)) && (await exists(db, old)));
  const current = betweenRenames
    ? []
    : await onDatabase(config, live, async (db) => {
        if (!(await managedColumns(db)).size) return [];
        return (
          await db.query<{ id: string; owner: string; plugin: string }>(`select id,owner,plugin from managed_plugins
      where state not in ('paused','retained')`)
        ).rows;
      });
  const client = computersOf(config);
  if (!client) {
    if (current.length)
      throw new RestoreProblem('The computer service is needed to stop managed plugins before restoring.');
    return;
  }
  for (const { id, owner, plugin } of current) await client.managed(id, { action: 'stop', owner, plugin });
  if (manifest.volumes?.length)
    for (const each of await client.list()) if (each.running) await client.stop(each.assistantId);
}

// A swap that broke off left the earlier database under its other name.
export const swapBegan = (config: Config) => onServer(config, (client) => exists(client, names(config).old));

// Saves the server as it is now, as a backup with the same key that the page does not list; its computers too when
// `folder`, the backup to restore, holds some. Gives its folder's name.
export async function saveFirst(config: Config, key: string, folder: string): Promise<string> {
  const computers = clientFor(config, await describe(folder)) ? 'all' : undefined;
  const { db, pool } = createDb(config.DATABASE_URL);
  try {
    const { id } = await writeBackup(db, config, key, {
      by: null,
      startedAt: new Date().toISOString(),
      signal: new AbortController().signal,
      prefix: 'before-restore-',
      computers,
    });
    const saved = join(config.BACKUP_DATA_DIR, id);
    // Written by root here; like the other backups, it belongs to the server's user.
    if (process.getuid?.() === 0)
      for (const path of [saved, ...(await readdir(saved)).map((name) => join(saved, name))])
        await chown(path, SERVER_USER, SERVER_USER);
    return id;
  } finally {
    await pool.end();
  }
}

// Gives a part to a command's input, and fails when either does.
async function feed(source: Readable, [program = '', ...args]: string[], env: Record<string, string> = {}) {
  const child = spawn(program, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'ignore', 'pipe'] });
  let problem = '';
  child.stderr.on('data', (chunk: Buffer) => {
    problem = (problem + chunk.toString()).slice(-500);
  });
  const ended = new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${program} ended with ${code ?? 'a signal'}: ${problem.trim()}`)),
    );
  });
  // When the command ends early, its own message says more than the broken pipe. When the part is damaged, the command
  // has only its first piece and must not end as if that were all.
  const read = await pipeline(source, child.stdin).then(
    () => null,
    (error: NodeJS.ErrnoException) => error,
  );
  if (read && read.code !== 'EPIPE') {
    child.kill();
    await ended.catch(() => undefined);
    // Without a code it comes from the decryption, not from the disk.
    throw read.code ? read : new RestoreProblem('This backup is damaged. Use another one.');
  }
  await ended;
}

// Loads the database, the Files and the files of computers beside the present ones, with every assistant's routines paused: what was due
// since the backup may already have been done. Gives how many assistants that is.
export async function load(config: Config, folder: string, key: string): Promise<number> {
  await drop(config);
  const { loaded } = names(config);
  const manifest = await describe(folder);
  const client = clientFor(config, manifest);
  try {
    await onServer(config, (client) => client.query(`create database ${quoted(loaded)} template template0`));
    const { url, password } = databaseOf(config);
    url.pathname = `/${encodeURIComponent(loaded)}`;
    // Nothing of a dump that breaks off stays: one transaction.
    await feed(
      await openFrom(join(folder, DATABASE_PART), key),
      config.PG_RESTORE ?? [
        'pg_restore',
        '--exit-on-error',
        '--single-transaction',
        '--no-owner',
        '--no-privileges',
        `--dbname=${url}`,
      ],
      { PGPASSWORD: password },
    );
    const paused = await onDatabase(config, loaded, async (client) => {
      const columns = await managedColumns(client);
      if ((await client.query("select to_regclass('public.speech_policy') as policy")).rows[0]?.policy) {
        await client.query(`delete from speech_grants; update speech_policy set enabled=false;
          update speech_jobs set state='uncertain' where state='dispatching';
          update speech_jobs set state='cancelled' where state='ready'`);
      }
      if (columns.size) {
        // Orphans are deletion requests, not installations. Discard those requests only
        // in the staged database. No restored operation may touch a live plugin volume.
        await client.query('delete from managed_plugins where user_id is null');
        await client.query(`update managed_plugins set
          desired = case when desired='retain' then 'retain' else 'paused' end,
          state = case when desired='retain' then 'retained' else 'paused' end,
          failures=0, retry_at=null, revision=revision+1
          ${columns.has('previous_image') ? ', previous_image=null' : ''}`);
      }
      // The next automatic backup is planned anew, and an old failure says nothing about this Yana.
      await client.query(
        "update server_settings set backups = backups - 'next' - 'failure' - 'incomplete' - 'restored'",
      );
      return client.query(`update assistants a set routines_paused = true
        where exists (select 1 from routines r where r.assistant_id = a.id and r.enabled and not r.done)`);
    });
    const files = join(config.FILES_DIR, NEW_FILES);
    await mkdir(files);
    await feed(await openFrom(join(folder, FILES_PART), key), ['tar', '-xzf', '-', '-C', files]);
    if (client)
      for (const ref of manifest.volumes ?? [])
        await client.loadVolume(ref, await openFrom(join(folder, volumePart(ref)), key));
    return paused.rowCount ?? 0;
  } catch (error) {
    await discard(config, folder).catch(() => undefined);
    throw error;
  }
}

// Removes what `load` made.
export async function discard(config: Config, folder: string): Promise<void> {
  await drop(config);
  const manifest = await describe(folder);
  const client = clientFor(config, manifest);
  if (client) for (const ref of manifest.volumes ?? []) await client.discardVolume(ref);
}

async function drop(config: Config): Promise<void> {
  const { loaded } = names(config);
  await onServer(config, (client) => client.query(`drop database if exists ${quoted(loaded)} with (force)`));
  await rm(join(config.FILES_DIR, NEW_FILES), { recursive: true, force: true });
}

// Puts what was loaded in its place. The database comes first: PostgreSQL refuses to rename one in use, so nothing has
// changed when Yana still runs. After a swap that broke off, the one that is there now is that swap's.
export async function swap(config: Config, folder: string): Promise<void> {
  const { live, loaded, old } = names(config);
  await onServer(config, async (client) => {
    if (!(await exists(client, loaded))) throw new Error('Nothing was loaded');
    if (await exists(client, old)) await client.query(`drop database if exists ${quoted(live)}`);
    await client.query('begin');
    if (await exists(client, live)) await client.query(`alter database ${quoted(live)} rename to ${quoted(old)}`);
    await client.query(`alter database ${quoted(loaded)} rename to ${quoted(live)}`);
    await client.query('commit');
  });
  const dir = config.FILES_DIR;
  await mkdir(join(dir, OLD_FILES), { recursive: true });
  for (const name of await readdir(dir))
    if (!name.startsWith(RESTORE_FOLDER)) {
      await rm(join(dir, OLD_FILES, name), { recursive: true, force: true });
      await rename(join(dir, name), join(dir, OLD_FILES, name));
    }
  for (const name of await readdir(join(dir, NEW_FILES))) await rename(join(dir, NEW_FILES, name), join(dir, name));
  const manifest = await describe(folder);
  const client = clientFor(config, manifest);
  if (client) for (const ref of manifest.volumes ?? []) await client.swapVolume(ref);
}

// Removes the earlier database and Files, and anything a restore left.
export async function clean(config: Config): Promise<void> {
  await drop(config);
  await onServer(config, (client) => client.query(`drop database if exists ${quoted(names(config).old)}`));
  await rm(join(config.FILES_DIR, OLD_FILES), { recursive: true, force: true });
}

const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.ceil(bytes / 1e6)} MB`);

// "23 December 2026, 03:00", from the backup's name, which has the server's own time.
function timeOf(id: string): string {
  const [, date, hour, minute] = /(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})/.exec(id) ?? [];
  if (!date) return id;
  return `${new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(date))}, ${hour}:${minute}`;
}

// One step of `scripts/restore.sh`, as `yana restore <step>`: the backup is in `folder`, and the script reads what it
// prints. Gives the exit code: 3 for a wrong key.
export async function restoreStep(config: Config, step: string, key: string | null, folder = '/restore') {
  try {
    if (step === 'describe') {
      const { id, server, bytes, volumes, skipped } = await describe(folder);
      const homes = volumes?.filter((each) => each.kind === 'home').length ?? 0;
      console.log(`Backup:   ${timeOf(id)}, from the server "${server}"`);
      console.log(`Holds:    chats, files, settings and saved keys (${size(bytes)})`);
      if (volumes?.length)
        console.log(
          computersOf(config)
            ? `          the files on ${homes} ${homes === 1 ? 'computer' : 'computers'} and in shared folders; not programs installed with sudo`
            : `Not used: the files on ${homes} ${homes === 1 ? 'computer' : 'computers'}: assistants' computers are off on this machine.`,
        );
      else
        console.log("Not in it: the files on assistants' computers. The computers on this machine stay as they are.");
      if (skipped.length)
        console.log(
          `Not in it: ${skipped.length} of the computers and shared folders, which could not be copied then. They stay as they are.`,
        );
      return 0;
    }
    if (step === 'stop-computers') {
      await stopComputers(config, folder);
      return 0;
    }
    if (step === 'discard') {
      await discard(config, folder);
      return 0;
    }
    if (step === 'swap') {
      await swap(config, folder);
      return 0;
    }
    if (step === 'clean') {
      await clean(config);
      return 0;
    }
    if (!key) throw new RestoreProblem('This is not a recovery key. It starts with YANA- and has 7 groups of 4.', true);
    if (step === 'check') {
      const { SECRETS_KEY, AUTH_SECRET } = await check(config, folder, key);
      console.log(`SECRETS_KEY=${SECRETS_KEY}\nAUTH_SECRET=${AUTH_SECRET}\nSWAP_BEGAN=${await swapBegan(config)}`);
    } else if (step === 'save') console.log(await saveFirst(config, key, folder));
    else if (step === 'load') console.log(await load(config, folder, key));
    else throw new RestoreProblem('On the server machine, run ./install.sh restore <backup folder>.');
    return 0;
  } catch (error) {
    if (error instanceof RestoreProblem) {
      console.error(error.message);
      return error.wrongKey ? 3 : 1;
    }
    const full = (error as NodeJS.ErrnoException).code === 'ENOSPC' || /no space left/i.test(String(error));
    console.error(full ? 'The disk is full.' : error instanceof Error ? error.message : error);
    return 1;
  }
}
