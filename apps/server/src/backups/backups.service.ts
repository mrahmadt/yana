import { access, constants, readdir, rm, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  BackupFailure,
  BackupFolder,
  BackupSchedule,
  BackupSettings,
  BackupsView,
  BackupView,
  LocalMinute,
} from '@app/contracts';
import { FIRST_BACKUP_SCHEDULE } from '@app/contracts';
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
import { inArray, sql } from 'drizzle-orm';
import type { Config } from '../config';
import type { Db } from '../db';
import { assistants, serverSettings, spaces } from '../db/schema';
import { dueInstant, localMinute } from '../routines/clock';
import { schedule as slots } from '../routines/schedule';
import { SettingsStore } from '../settings/settings-store';
import { CONFIG, DB } from '../tokens';
import { keyIdOf, newRecoveryKey } from './recovery-key';
import { type Manifest, PARTIAL, readManifest, writeBackup } from './write';

const KEY = 'backups.key';
const DEFAULT_KEEP = 7;
const ID = /^\d{4}-\d{2}-\d{2}-\d{4}(-\d+)?$/;
// The least room for a backup, for one with computers, and how much more than the last one a new one may need.
const LEAST_FREE = 100 * 1024 ** 2;
const LEAST_FREE_COMPUTERS = 1024 ** 3;
const GROWTH = 1.2;
const WATCH_MS = 5_000;
const CHECK_MS = 30_000;
// One that stands still would keep every later automatic backup from starting.
const LONGEST_MS = 12 * 3_600_000;

// Settings as stored in `server_settings.backups`.
type Stored = {
  on: boolean;
  keep: number;
  computers: boolean;
  schedule: BackupSchedule | null;
  // When the next automatic backup is due, on the server's clock. None: it is planned at the next check.
  next: LocalMinute | null;
  failure: { at: string; reason: BackupFailure } | null;
  // The last backup left something out.
  incomplete: boolean;
};

const nextOf = ({ every, weekday, day, time }: BackupSchedule, timeZone: string): LocalMinute => {
  const now = new Date();
  const [slot] = slots(
    { date: localMinute(now, timeZone).slice(0, 10), time },
    every === 'day'
      ? { kind: 'daily' }
      : every === 'week'
        ? { kind: 'weekly', days: [weekday] }
        : { kind: 'monthly', day },
    timeZone,
    now,
  ).next;
  if (!slot) throw new Error('The schedule has no next time');
  return { date: slot.date, time: slot.time };
};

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

type Running = {
  startedAt: string;
  by: string | null;
  part: NonNullable<BackupsView['running']>['part'];
  folder: NonNullable<BackupsView['running']>['folder'];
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
  private timer?: NodeJS.Timeout;
  private checking: Promise<void> | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
  ) {}

  onApplicationBootstrap(): void {
    this.tidied = this.tidy().catch((error) => {
      this.logger.warn(`The backup folder could not be read: ${error instanceof Error ? error.message : error}`);
    });
    this.timer = setInterval(() => void this.check(), CHECK_MS);
    this.timer.unref();
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.checking;
    this.running?.stop.abort(new Failure('interrupted', 'Yana stopped'));
    await this.running?.done;
  }

  // Starts the automatic backup when it is due.
  check(): Promise<void> {
    this.checking ??= this.startDue()
      .catch((error) => {
        this.logger.warn(`The automatic backup did not start: ${error instanceof Error ? error.message : error}`);
      })
      .finally(() => {
        this.checking = null;
      });
    return this.checking;
  }

  private async startDue(): Promise<void> {
    const { on, schedule, next } = await this.stored();
    if (!on || !schedule) return;
    const { timeZone } = await this.settings.get();
    const due = next !== null && dueInstant(next.date, next.time, timeZone).getTime() <= Date.now();
    if (next && !due) return;
    // First, so that a backup which ends Yana is not started again and again. Times missed while Yana was off are one.
    await this.save({ next: nextOf(schedule, timeZone) });
    // A backup that runs already counts.
    if (due && !this.running) await this.start(null);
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
    return {
      on: false,
      keep: DEFAULT_KEEP,
      computers: true,
      schedule: null,
      next: null,
      failure: null,
      incomplete: false,
      ...stored,
    };
  }

  // Changes only the given fields, so a backup that ends while the admin saves loses nothing.
  private async save(values: Partial<Stored>): Promise<void> {
    await this.settings.update({
      backups: sql`coalesce(${serverSettings.backups}, '{}'::jsonb) || ${JSON.stringify(values)}::jsonb`,
    });
  }

  async view(): Promise<BackupsView> {
    // Read first: a backup that ends during the rest is then shown as running, and the page asks again.
    const running = this.running;
    const [stored, key, folder] = await Promise.all([this.stored(), this.settings.secret(KEY), this.folder()]);
    const { timeZone } = await this.settings.get();
    const { schedule, next } = stored;
    const { own, others } = await this.read(stored.on && key ? keyIdOf(key) : null);
    const names = await this.names(own.flatMap((each) => each.skipped.map(({ id }) => id)));
    return {
      on: stored.on,
      keep: stored.keep,
      computers: this.config.COMPUTERS_SECRET ? stored.computers : null,
      schedule,
      nextAt: schedule && next && dueInstant(next.date, next.time, timeZone).toISOString(),
      timeZone,
      attention: await this.attention(stored),
      folder,
      others,
      running: running && { startedAt: running.startedAt, by: running.by, part: running.part, folder: running.folder },
      failure: stored.failure,
      backups: own.map(
        ({ id, createdAt, by, bytes, volumes, skipped }): BackupView => ({
          id,
          createdAt,
          by,
          bytes,
          computers: volumes?.filter((each) => each.kind === 'home').length ?? null,
          skipped: skipped.flatMap(({ kind, id }): BackupFolder[] => {
            const name = names.get(id);
            return name ? [{ kind, name }] : [];
          }),
        }),
      ),
    };
  }

  // The present names of assistants and spaces.
  private async names(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const found = await Promise.all([
      this.db.select({ id: assistants.id, name: assistants.name }).from(assistants).where(inArray(assistants.id, ids)),
      this.db.select({ id: spaces.id, name: spaces.name }).from(spaces).where(inArray(spaces.id, ids)),
    ]);
    return new Map(found.flat().map(({ id, name }) => [id, name]));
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
          const manifest = await readManifest(join(dir, name));
          if (manifest.keyId !== keyId) return null;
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

  async attention(stored?: Stored): Promise<boolean> {
    const { on, failure, incomplete } = stored ?? (await this.stored());
    return on && (failure !== null || incomplete);
  }

  async saveSettings({ schedule, ...input }: BackupSettings): Promise<void> {
    const old = (await this.stored()).schedule;
    const same =
      schedule === undefined ||
      (old?.every === schedule?.every &&
        old?.weekday === schedule?.weekday &&
        old?.day === schedule?.day &&
        old?.time === schedule?.time);
    await this.save(same ? input : { ...input, ...(await this.planned(schedule)) });
  }

  private async planned(schedule: BackupSchedule | null): Promise<Pick<Stored, 'schedule' | 'next'>> {
    return { schedule, next: schedule && nextOf(schedule, (await this.settings.get()).timeZone) };
  }

  // The key that the admin saves before backups are turned on. It is made once: asking again gives the same one.
  async firstKey(): Promise<string> {
    if ((await this.stored()).on) throw new ConflictException('Backups are already on. Use Show key.');
    return await this.settings.addSecret(KEY, newRecoveryKey());
  }

  async turnOn(): Promise<void> {
    await this.key();
    if ((await this.stored()).on) return;
    await this.save({ on: true, ...(await this.planned(FIRST_BACKUP_SCHEDULE)) });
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
      folder: null,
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
      const { skipped } = await this.make(running, key);
      await this.save({ failure: null, incomplete: skipped.length > 0 });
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

  private async make(running: Running, key: string): Promise<Manifest> {
    const { signal } = running.stop;
    const keyId = keyIdOf(key);
    const folder = await this.folder();
    if (!folder.ready) throw new Failure('folder', `Yana cannot write in the backup folder ${folder.path}`);
    const last = (await this.read(keyId)).own[0]?.bytes ?? 0;
    const computers = Boolean(this.config.COMPUTERS_SECRET) && (await this.stored()).computers;
    const least = computers ? LEAST_FREE_COMPUTERS : LEAST_FREE;
    const need = Math.max(least, last * GROWTH);
    if (folder.freeBytes !== null && folder.freeBytes < need)
      throw new Failure('space', `The backup folder has ${folder.freeBytes} bytes free, and about ${need} are needed`);

    // How much a backup will need is not known: computers may have grown. The disk may also hold the database.
    const watch = setInterval(async () => {
      const { freeBytes } = await this.folder();
      if (freeBytes !== null && freeBytes < least)
        running.stop.abort(new Failure('space', `The backup folder has only ${freeBytes} bytes free`));
    }, WATCH_MS);
    const limit = setTimeout(() => {
      running.stop.abort(new Failure('failed', 'It did not end in 12 hours'));
    }, LONGEST_MS);
    try {
      return await writeBackup(this.db, this.config, key, {
        by: running.by,
        startedAt: running.startedAt,
        signal,
        computers: computers ? 'some' : undefined,
        onPart: (part, folder) => {
          running.part = part;
          running.folder = folder ?? null;
        },
      });
    } finally {
      clearInterval(watch);
      clearTimeout(limit);
    }
  }

  // Deletes the oldest backups beyond the number to keep, but not the newest that holds a computer which the last one
  // could not copy.
  private async prune(key: string): Promise<void> {
    const { keep } = await this.stored();
    const { own } = await this.read(keyIdOf(key));
    const last = new Set(
      own[0]?.skipped.map(({ id }) => own.find((backup) => backup.volumes?.some((each) => each.id === id))?.id),
    );
    for (const backup of own.slice(keep)) if (!last.has(backup.id)) await this.erase(backup.id);
  }
}
