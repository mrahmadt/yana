import {
  access,
  constants,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { BackupFailure, BackupPart, BackupSettings, BackupsView, BackupView } from '@app/contracts';
import {
  BadRequestException,
  type BeforeApplicationShutdown,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Config } from '../config';
import type { Db } from '../db';
import { serverSettings } from '../db/schema';
import { SettingsStore } from '../settings/settings-store';
import { CONFIG, DB } from '../tokens';
import { sealCommand, sealTo } from './archive';
import { keyIdOf, newRecoveryKey } from './recovery-key';

const KEY = 'backups.key';
const VERSION = '0.1.0';
const DEFAULT_KEEP = 7;
const ID = /^\d{4}-\d{2}-\d{2}-\d{4}(-\d+)?$/;
const PARTIAL = '.partial-';
// The least room for a backup, and how much more than the last one a new one may need.
const LEAST_FREE = 100 * 1024 * 1024;
const GROWTH = 1.2;

// Settings as stored in `server_settings.backups`.
type Stored = { on: boolean; keep: number; failure: { at: string; reason: BackupFailure } | null };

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
});
type Manifest = z.output<typeof ManifestSchema>;

class Failure extends Error {
  constructor(
    readonly reason: BackupFailure,
    message: string,
  ) {
    super(message);
  }
}

const reasonOf = (error: unknown): BackupFailure => {
  if (error instanceof Failure) return error.reason;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOSPC' || code === 'EDQUOT' ? 'space' : 'failed';
};

// Puts a folder's own entries on the disk. Some network drives cannot; the files themselves are flushed already.
async function flush(folder: string): Promise<void> {
  const handle = await open(folder).catch(() => null);
  await handle?.sync().catch(() => undefined);
  await handle?.close();
}

type Running = {
  startedAt: string;
  by: string | null;
  part: BackupPart;
  stop: AbortController;
  done: Promise<void>;
};

// Copies of the server in the backup folder: a folder each, with the database, the Files and the server's secrets,
// encrypted with the recovery key. The folder is the only record of which backups there are, so the list is right
// also after an older database was restored.
@Injectable()
export class BackupsService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('Backups');
  private running: Running | null = null;
  private tidied: Promise<void> = Promise.resolve();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
  ) {}

  onApplicationBootstrap(): void {
    this.tidied = this.tidy().catch((error) => {
      this.logger.warn(`The backup folder could not be read: ${error instanceof Error ? error.message : error}`);
    });
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.running?.stop.abort(new Failure('interrupted', 'Yana stopped'));
    await this.running?.done;
  }

  // Removes what a backup left when Yana was ended in the middle of it.
  private async tidy(): Promise<void> {
    const key = await this.settings.secret(KEY);
    if (!key) return;
    const names = await readdir(this.config.BACKUP_DATA_DIR).catch(() => [] as string[]);
    const left = names.filter((name) => name.startsWith(`${PARTIAL}${keyIdOf(key)}-`));
    if (left.length === 0) return;
    await this.save({ failure: { at: new Date().toISOString(), reason: 'interrupted' } });
    for (const name of left) await rm(join(this.config.BACKUP_DATA_DIR, name), { recursive: true, force: true });
  }

  private async stored(): Promise<Stored> {
    const stored = (await this.settings.get()).backups as Partial<Stored> | null;
    return { on: false, keep: DEFAULT_KEEP, failure: null, ...stored };
  }

  // Changes only the given fields, so a backup that ends while the admin saves loses nothing.
  private async save(values: Partial<Stored>): Promise<void> {
    await this.settings.update({
      backups: sql`coalesce(${serverSettings.backups}, '{}'::jsonb) || ${JSON.stringify(values)}::jsonb`,
    });
  }

  async view(): Promise<BackupsView> {
    const [stored, key, folder] = await Promise.all([this.stored(), this.settings.secret(KEY), this.folder()]);
    const { own, others } = await this.read(stored.on && key ? keyIdOf(key) : null);
    const running = this.running;
    return {
      on: stored.on,
      keep: stored.keep,
      folder,
      others,
      running: running && { startedAt: running.startedAt, by: running.by, part: running.part },
      failure: stored.failure,
      backups: own.map(({ id, createdAt, by, bytes }): BackupView => ({ id, createdAt, by, bytes })),
    };
  }

  private async folder(): Promise<BackupsView['folder']> {
    const dir = this.config.BACKUP_DATA_DIR;
    const ready = await access(dir, constants.W_OK | constants.X_OK).then(
      () => true,
      () => false,
    );
    const disk = ready ? await statfs(dir).catch(() => null) : null;
    return { path: this.config.BACKUP_DIR, ready, freeBytes: disk ? disk.bavail * disk.bsize : null };
  }

  // The complete backups of a recovery key, newest first, and how many other backup folders there are.
  private async read(keyId: string | null): Promise<{ own: Manifest[]; others: number }> {
    const dir = this.config.BACKUP_DATA_DIR;
    const names = (await readdir(dir).catch(() => [] as string[])).filter((name) => ID.test(name));
    const found = await Promise.all(
      names.map(async (name): Promise<Manifest | null> => {
        try {
          const manifest = ManifestSchema.parse(JSON.parse(await readFile(join(dir, name, 'backup.json'), 'utf8')));
          if (manifest.keyId !== keyId) return null;
          for (const part of manifest.parts)
            if ((await stat(join(dir, name, part.name))).size !== part.bytes) return null;
          // The folder's name rules, also when someone renamed it.
          return { ...manifest, id: name };
        } catch {
          return null;
        }
      }),
    );
    const own = found.filter((manifest) => manifest !== null);
    own.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { own, others: names.length - own.length };
  }

  async saveSettings(input: BackupSettings): Promise<void> {
    await this.save({ keep: input.keep });
  }

  // The key that the admin saves before backups are turned on. It is made once: asking again gives the same one.
  async firstKey(): Promise<string> {
    if ((await this.stored()).on) throw new ConflictException('Backups are already on. Use Show key.');
    return await this.settings.addSecret(KEY, newRecoveryKey());
  }

  async turnOn(): Promise<void> {
    await this.key();
    await this.save({ on: true });
  }

  async key(): Promise<string> {
    const key = await this.settings.secret(KEY);
    if (!key) throw new BadRequestException('There is no recovery key yet');
    return key;
  }

  // Starts a backup and returns; the page follows it in `running`.
  async start(by: string | null): Promise<void> {
    await this.tidied;
    const stored = await this.stored();
    if (!stored.on) throw new BadRequestException('Turn on backups first');
    const key = await this.key();
    if (this.running) throw new ConflictException('A backup is already running');
    const running: Running = {
      startedAt: new Date().toISOString(),
      by,
      part: 'database',
      stop: new AbortController(),
      done: Promise.resolve(),
    };
    this.running = running;
    running.done = this.run(running, key).finally(() => {
      this.running = null;
    });
  }

  // Ends the backup in progress and removes what it wrote. Not a failure: the admin asked for it.
  async stop(): Promise<void> {
    this.running?.stop.abort();
    await this.running?.done;
  }

  async remove(id: string): Promise<void> {
    const { own } = await this.read(keyIdOf(await this.key()));
    if (!own.some((backup) => backup.id === id)) throw new NotFoundException('This backup no longer exists');
    await this.erase(id);
  }

  // The list goes first: a folder that is only partly deleted is then no backup.
  private async erase(id: string): Promise<void> {
    const folder = join(this.config.BACKUP_DATA_DIR, id);
    await rm(join(folder, 'backup.json'), { force: true });
    await rm(folder, { recursive: true, force: true });
  }

  private async run(running: Running, key: string): Promise<void> {
    const { signal } = running.stop;
    try {
      await this.make(running, key);
      await this.save({ failure: null });
    } catch (error) {
      const cause = signal.aborted ? signal.reason : error;
      // Stopped by the admin.
      if (signal.aborted && !(cause instanceof Failure)) return;
      this.logger.warn(`The backup failed: ${cause instanceof Error ? cause.message : cause}`);
      await this.save({ failure: { at: new Date().toISOString(), reason: reasonOf(cause) } }).catch(() => undefined);
      return;
    }
    // The new backup is safe by now: a problem with an old one does not make it a failed one.
    await this.prune(key).catch((error) => {
      this.logger.warn(`Old backups could not be deleted: ${error instanceof Error ? error.message : error}`);
    });
  }

  private async make(running: Running, key: string): Promise<void> {
    const dir = this.config.BACKUP_DATA_DIR;
    const { signal } = running.stop;
    const keyId = keyIdOf(key);
    const folder = await this.folder();
    if (!folder.ready) throw new Failure('folder', `Yana cannot write in the backup folder ${folder.path}`);
    const last = (await this.read(keyId)).own[0]?.bytes ?? 0;
    const need = Math.max(LEAST_FREE, last * GROWTH);
    if (folder.freeBytes !== null && folder.freeBytes < need)
      throw new Failure('space', `The backup folder has ${folder.freeBytes} bytes free, and about ${need} are needed`);

    const settings = await this.settings.get();
    const partial = join(dir, `${PARTIAL}${keyId}-${Date.now()}`);
    try {
      await mkdir(partial, { mode: 0o755 });
      const parts: Manifest['parts'] = [];
      const add = async (name: string, write: (path: string) => Promise<number>) => {
        parts.push({ name, bytes: await write(join(partial, name)) });
        signal.throwIfAborted();
      };
      const migrations = await this.migrations();
      const database = new URL(this.config.DATABASE_URL);
      const password = decodeURIComponent(database.password);
      database.password = '';
      // The database first: a file added meanwhile is then one without a row, which Yana clears away. The other way
      // round, a file would be missing.
      await add('database.age', (path) =>
        sealCommand(
          path,
          this.config.PG_DUMP ?? [
            'pg_dump',
            '--format=custom',
            '--no-owner',
            '--no-privileges',
            `--dbname=${database}`,
          ],
          { key, signal, env: { PGPASSWORD: password } },
        ),
      );
      running.part = 'files';
      // tar ends with 1 when a file changed while it was read, which is no problem.
      await add('files.tar.gz.age', (path) =>
        sealCommand(path, ['tar', '-czf', '-', '-C', this.config.FILES_DIR, '.'], { key, signal, accept: [0, 1] }),
      );
      const secrets = {
        SECRETS_KEY: this.config.SECRETS_KEY,
        AUTH_SECRET: this.config.AUTH_SECRET,
        POSTGRES_PASSWORD: password,
      };
      await add('secrets.age', (path) =>
        sealTo(path, Readable.from([Buffer.from(JSON.stringify(secrets))], { objectMode: false }), key, signal),
      );

      const id = await this.freeId(new Date(running.startedAt), settings.timeZone);
      const manifest: Manifest = {
        format: 1,
        id,
        createdAt: running.startedAt,
        by: running.by,
        server: settings.name,
        version: VERSION,
        migrations,
        keyId,
        parts,
        bytes: parts.reduce((sum, part) => sum + part.bytes, 0),
      };
      await writeFile(join(partial, 'backup.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flush: true });
      await flush(partial);
      signal.throwIfAborted();
      await rename(partial, join(dir, id));
      await flush(dir);
    } catch (error) {
      await rm(partial, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  private async migrations(): Promise<number> {
    const found = await this.db.execute<{ count: number }>(
      sql`select count(*)::int as count from drizzle.__drizzle_migrations`,
    );
    return found.rows[0]?.count ?? 0;
  }

  // The backup's folder: its date and time in the server's time zone, as 2026-12-23-0300, or -0300-2 when taken.
  private async freeId(at: Date, timeZone: string): Promise<string> {
    const taken = new Set(await readdir(this.config.BACKUP_DATA_DIR));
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
    const id = `${get('year')}-${get('month')}-${get('day')}-${get('hour')}${get('minute')}`;
    if (!taken.has(id)) return id;
    let next = 2;
    while (taken.has(`${id}-${next}`)) next += 1;
    return `${id}-${next}`;
  }

  // Deletes the oldest backups beyond the number to keep.
  private async prune(key: string): Promise<void> {
    const { keep } = await this.stored();
    const { own } = await this.read(keyIdOf(key));
    for (const backup of own.slice(keep)) await this.erase(backup.id);
  }
}
