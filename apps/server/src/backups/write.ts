import { readFileSync } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { BackupFolder, BackupPart } from '@app/contracts';
import { Logger } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type ComputerClient, ComputerServiceError, computerClient, type VolumeRef } from '../computers/client';
import type { Config } from '../config';
import type { Db } from '../db';
import { assistants, computers, serverSettings, spaces } from '../db/schema';
import { sealCommand, sealTo } from './archive';
import { keyIdOf } from './recovery-key';

// A backup on the disk: a folder with the encrypted parts and `backup.json`.

const logger = new Logger('Backups');
const { version: VERSION } = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')) as {
  version: string;
};
// The start of the name of a folder that is still being written.
export const PARTIAL = '.partial-';
// The start of the names of a restore's own folders among the Files.
export const RESTORE_FOLDER = '.restore-';
export const DATABASE_PART = 'database.age';
export const FILES_PART = 'files.tar.gz.age';
export const SECRETS_PART = 'secrets.age';

// `backup.json`: the plain list of what a backup holds. It is written last, so a folder without it is no backup.
const ManifestSchema = z.object({
  format: z.literal(1),
  id: z.string(),
  createdAt: z.iso.datetime(),
  by: z.string().nullable(),
  // The server's name.
  server: z.string(),
  version: z.string(),
  // How many migrations its database has: a server with fewer cannot take it.
  migrations: z.number(),
  // Which recovery key opens it.
  keyId: z.string(),
  parts: z.array(z.object({ name: z.string().regex(/^[\w.-]+$/), bytes: z.number() })),
  bytes: z.number(),
  // The computers' homes and the spaces' shared folders in it. Missing: they were left out.
  volumes: z.array(z.object({ kind: z.enum(['home', 'shared']), id: z.uuid() })).optional(),
  // Those that could not be copied.
  skipped: z.array(z.object({ kind: z.enum(['home', 'shared']), id: z.uuid() })).default([]),
});
export type Manifest = z.output<typeof ManifestSchema>;

// The list of a complete backup: fails when a part is missing or has another size than when it was written.
export async function readManifest(folder: string): Promise<Manifest> {
  const manifest = ManifestSchema.parse(JSON.parse(await readFile(join(folder, 'backup.json'), 'utf8')));
  for (const part of manifest.parts)
    if ((await stat(join(folder, part.name))).size !== part.bytes) throw new Error(`${part.name} is incomplete`);
  return manifest;
}

export const volumePart = ({ kind, id }: VolumeRef) => `${kind}-${id}.tar.gz.age`;
export const computersOf = (config: Config): ComputerClient | null =>
  config.COMPUTERS_SECRET ? computerClient(config.COMPUTERS_URL, config.COMPUTERS_SECRET) : null;

export type Named = VolumeRef & BackupFolder;

// The computers' homes and the spaces' shared folders, by the names people know. Without the list of the computer
// service: those of the computers that were ever started.
async function foldersOf(db: Db, listed: VolumeRef[] | null): Promise<Named[]> {
  const homes = await db
    .select({ id: assistants.id, name: assistants.name, spaceId: assistants.spaceId, used: computers.assistantId })
    .from(assistants)
    .leftJoin(computers, eq(computers.assistantId, assistants.id))
    .orderBy(assistants.name);
  const shared = await db.select({ id: spaces.id, name: spaces.name }).from(spaces).orderBy(spaces.name);
  const has = (kind: VolumeRef['kind'], id: string) =>
    listed
      ? listed.some((each) => each.kind === kind && each.id === id)
      : homes.some((each) => each.used && id === (kind === 'home' ? each.id : each.spaceId));
  return [
    ...homes.filter(({ id }) => has('home', id)).map(({ id, name }) => ({ kind: 'home' as const, id, name })),
    ...shared.filter(({ id }) => has('shared', id)).map(({ id, name }) => ({ kind: 'shared' as const, id, name })),
  ];
}

// The database's address without its password, which goes to PostgreSQL's programs in their environment.
export function databaseOf(config: Config): { url: URL; password: string } {
  const url = new URL(config.DATABASE_URL);
  const password = decodeURIComponent(url.password);
  url.password = '';
  return { url, password };
}

// Puts a folder's own entries on the disk. Some network drives cannot; the files themselves are flushed already.
async function flush(folder: string): Promise<void> {
  const handle = await open(folder).catch(() => null);
  await handle?.sync().catch(() => undefined);
  await handle?.close();
}

// Writes a backup into the backup folder and gives its list. Its name: its date and time in the server's time zone, as
// 2026-12-23-0300, or -0300-2 when taken. `prefix`: before the name, for a copy that is not one of the list.
export async function writeBackup(
  db: Db,
  config: Config,
  key: string,
  options: {
    by: string | null;
    startedAt: string;
    signal: AbortSignal;
    onPart?: (part: BackupPart, folder?: BackupFolder & { number: number; of: number }) => void;
    // The computers too. `some`: one that cannot be copied is left out and named in the list. `all`: it fails.
    computers?: 'some' | 'all';
    // Nothing but this computer's or shared folder's files.
    only?: VolumeRef;
    prefix?: string;
  },
): Promise<Manifest> {
  const { signal, startedAt } = options;
  const dir = config.BACKUP_DATA_DIR;
  const keyId = keyIdOf(key);
  const [settings] = await db.select().from(serverSettings);
  if (!settings) throw new Error('The server settings are missing');
  const partial = join(dir, `${PARTIAL}${keyId}-${Date.now()}`);
  try {
    await mkdir(partial, { mode: 0o755 });
    const parts: Manifest['parts'] = [];
    const add = async (name: string, write: (path: string) => Promise<number>) => {
      parts.push({ name, bytes: await write(join(partial, name)) });
      signal.throwIfAborted();
    };
    const applied = await db.execute<{ count: number }>(
      sql`select count(*)::int as count from drizzle.__drizzle_migrations`,
    );
    const { url, password } = databaseOf(config);
    // The database first: a file added meanwhile is then one without a row, which Yana clears away. The other way
    // round, a file would be missing.
    options.onPart?.('database');
    if (!options.only)
      await add(DATABASE_PART, (path) =>
        sealCommand(
          path,
          [
            ...(config.PG_DUMP ?? ['pg_dump', '--format=custom', '--no-owner', '--no-privileges', `--dbname=${url}`]),
            '--exclude-table-data=public.speech_grants',
            '--exclude-table-data=public.speech_outbox',
          ],
          { key, signal, env: { PGPASSWORD: password } },
        ),
      );
    options.onPart?.('files');
    // tar ends with 1 when a file changed while it was read, which is no problem.
    if (!options.only)
      await add(FILES_PART, (path) =>
        sealCommand(path, ['tar', '-czf', '-', `--exclude=./${RESTORE_FOLDER}*`, '-C', config.FILES_DIR, '.'], {
          key,
          signal,
          accept: [0, 1],
        }),
      );
    const secrets = {
      SECRETS_KEY: config.SECRETS_KEY,
      AUTH_SECRET: config.AUTH_SECRET,
      POSTGRES_PASSWORD: password,
    };
    if (!options.only)
      await add(SECRETS_PART, (path) =>
        sealTo(path, Readable.from([Buffer.from(JSON.stringify(secrets))], { objectMode: false }), key, signal),
      );

    const volumes: VolumeRef[] = [];
    const skipped: VolumeRef[] = [];
    const client = options.computers || options.only ? computersOf(config) : null;
    if (client) {
      // Only what the computer service could not give is left out; a problem of the backup folder fails the backup.
      const leaveOut = (error: unknown) => {
        signal.throwIfAborted();
        if (options.computers !== 'some' || !(error instanceof ComputerServiceError)) throw error;
        logger.warn(`Left out of the backup: ${error.message}`);
      };
      const listed = options.only
        ? [options.only]
        : await client.volumes().catch((error) => {
            leaveOut(error);
            return null;
          });
      const folders = await foldersOf(db, listed);
      if (!listed) skipped.push(...folders.map(({ kind, id }) => ({ kind, id })));
      else
        for (const [index, { kind, id, name }] of folders.entries()) {
          options.onPart?.('computers', { kind, name, number: index + 1, of: folders.length });
          const ref = { kind, id };
          const part = volumePart(ref);
          try {
            await add(part, async (path) => sealTo(path, await client.volumeContent(ref, signal), key, signal));
            volumes.push(ref);
          } catch (error) {
            await rm(join(partial, part), { force: true });
            // Deleted since the backup began.
            if (error instanceof ComputerServiceError && error.code === 'gone') continue;
            leaveOut(error);
            skipped.push(ref);
          }
        }
    }

    const id = await freeId(dir, `${options.prefix ?? ''}${minuteOf(new Date(startedAt), settings.timeZone)}`);
    const manifest: Manifest = {
      format: 1,
      id,
      createdAt: startedAt,
      by: options.by,
      server: settings.name,
      version: VERSION,
      migrations: applied.rows[0]?.count ?? 0,
      keyId,
      parts,
      bytes: parts.reduce((sum, part) => sum + part.bytes, 0),
      ...(client && { volumes }),
      skipped,
    };
    await writeFile(join(partial, 'backup.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flush: true });
    await flush(partial);
    signal.throwIfAborted();
    await rename(partial, join(dir, id));
    await flush(dir);
    return manifest;
  } catch (error) {
    await rm(partial, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

function minuteOf(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}-${get('hour')}${get('minute')}`;
}

async function freeId(dir: string, id: string): Promise<string> {
  const taken = new Set(await readdir(dir));
  if (!taken.has(id)) return id;
  let next = 2;
  while (taken.has(`${id}-${next}`)) next += 1;
  return `${id}-${next}`;
}
