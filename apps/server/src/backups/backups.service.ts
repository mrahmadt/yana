import { access, constants, readdir, rm, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  BackupFailure,
  BackupFolder,
  BackupHeld,
  BackupSchedule,
  BackupSettings,
  BackupsView,
  BackupView,
  LocalMinute,
  RestoreComputer,
  RestorePart,
} from '@app/contracts';
import { FIRST_BACKUP_SCHEDULE } from '@app/contracts';
import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { ComputersService } from '../computers/computers.service';
import type { Config } from '../config';
import type { Db } from '../db';
import { assistants, serverSettings, spaces, user } from '../db/schema';
import { BadRequestException, ConflictException, NotFoundException } from '../errors';
import { noteError } from '../quiet-errors';
import { dueInstant, localMinute } from '../routines/clock';
import { schedule as slots } from '../routines/schedule';
import { SettingsStore } from '../settings/settings-store';
import { CONFIG, DB } from '../tokens';
import { openFrom } from './archive';
import { keyIdOf, newRecoveryKey } from './recovery-key';
import { computersOf, type Manifest, PARTIAL, readManifest, volumePart, writeBackup } from './write';

const KEY = 'backups.key';
const DEFAULT_KEEP = 7;
const ID = /^\d{4}-\d{2}-\d{2}-\d{4}(-\d+)?$/;
// The state of one computer before it was restored.
const BEFORE = 'before-computer-';
const BEFORE_ID = /^before-computer-\d{4}-\d{2}-\d{2}-\d{4}(-\d+)?$/;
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
  // The last restore of one computer. `copying` and `swapping`: it runs, or Yana ended during it.
  restored:
    | (RestoreComputer & {
        from: string;
        state: 'copying' | 'swapping' | 'done' | 'failed' | 'broken';
        reason: BackupFailure | null;
        saved: boolean;
      })
    | null;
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

type Block = Awaited<ReturnType<ComputersService['block']>>;
const BUSY = 'backups.busy';

type Running = {
  startedAt: string;
  by: string | null;
  part: NonNullable<BackupsView['running']>['part'];
  folder: NonNullable<BackupsView['running']>['folder'];
  // Set: this restores a computer.
  restore: (RestoreComputer & { part: RestorePart }) | null;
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
  private patienceMs = 120_000;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(ComputersService) private readonly computers: ComputersService,
  ) {}

  onApplicationBootstrap(): void {
    this.tidied = this.tidy().catch((error) => {
      noteError('backups', error);
      this.logger.warn(`The backup folder could not be read: ${error instanceof Error ? error.message : error}`);
    });
    void this.tidied
      .then(() => this.finishRestore())
      .catch((error) => {
        noteError('backups', error);
        this.logger.warn(`A restore could not be finished: ${error instanceof Error ? error.message : error}`);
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
        noteError('backups', error);
        this.logger.warn(`The automatic backup did not start: ${error instanceof Error ? error.message : error}`);
      })
      .finally(() => {
        this.checking = null;
      });
    return this.checking;
  }

  private async startDue(): Promise<void> {
    const { on, schedule, next } = await this.stored();
    // One that is due during a restore starts after it.
    if (!on || !schedule || this.running?.restore) return;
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
    // The copy that a restore makes first is no backup.
    if ((await this.stored()).restored?.state !== 'copying')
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
      restored: null,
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
    const { own, before, others } = await this.read(stored.on && key ? keyIdOf(key) : null);
    const all = [...own, ...before].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const { restored } = stored;
    const known = await this.known();
    const nameOf = ({ kind, id }: RestoreComputer): BackupFolder => ({ kind, name: known.get(id)?.name ?? '' });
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
      running: running && {
        startedAt: running.startedAt,
        by: running.by,
        part: running.part,
        folder: running.folder,
        restore: running.restore && { ...nameOf(running.restore), part: running.restore.part },
      },
      restored:
        restored && known.has(restored.id) && restored.state !== 'copying' && restored.state !== 'swapping'
          ? {
              ...nameOf(restored),
              from: restored.from,
              state: restored.state,
              reason: restored.reason,
              saved: restored.saved,
            }
          : null,
      failure: stored.failure,
      backups: all.map(
        ({ id, createdAt, by, bytes, parts, volumes, skipped }): BackupView => ({
          id,
          createdAt,
          by,
          bytes,
          computers: volumes?.filter((each) => each.kind === 'home').length ?? null,
          beforeRestore: id.startsWith(BEFORE),
          folders: (volumes ?? []).flatMap((ref): BackupHeld[] => {
            const held = known.get(ref.id);
            const size = parts.find((part) => part.name === volumePart(ref))?.bytes ?? 0;
            return held ? [{ ...ref, ...held, bytes: size }] : [];
          }),
          skipped: skipped.flatMap((ref) => (known.has(ref.id) ? [nameOf(ref)] : [])),
        }),
      ),
    };
  }

  // The assistants and spaces that exist, by id, with the names that tell them apart.
  private async known(): Promise<Map<string, Pick<BackupHeld, 'name' | 'space' | 'owner' | 'assistants'>>> {
    const homes = await this.db
      .select({ id: assistants.id, name: assistants.name, spaceId: assistants.spaceId })
      .from(assistants)
      .orderBy(assistants.name);
    const shared = await this.db
      .select({ id: spaces.id, name: spaces.name, owner: user.name })
      .from(spaces)
      .innerJoin(user, eq(user.id, spaces.userId));
    return new Map<string, Pick<BackupHeld, 'name' | 'space' | 'owner' | 'assistants'>>([
      ...shared.map(({ id, name, owner }) => {
        const users = homes.filter((home) => home.spaceId === id).map((home) => home.name);
        return [id, { name, space: name, owner, assistants: users }] as const;
      }),
      ...homes.map(({ id, name, spaceId }) => {
        const space = shared.find((each) => each.id === spaceId);
        return [id, { name, space: space?.name ?? '', owner: space?.owner ?? '', assistants: [] as string[] }] as const;
      }),
    ]);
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

  // The complete backups of a recovery key, newest first, how computers were before a restore, and how many other backup
  // folders there are.
  private async read(keyId: string | null): Promise<{ own: Manifest[]; before: Manifest[]; others: number }> {
    const dir = this.config.BACKUP_DATA_DIR;
    const names = (await readdir(dir).catch(() => [] as string[])).filter(
      (name) => ID.test(name) || BEFORE_ID.test(name),
    );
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
    const mine = found.filter((manifest) => manifest !== null);
    mine.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const own = mine.filter(({ id }) => ID.test(id));
    const before = mine.filter(({ id }) => BEFORE_ID.test(id));
    return { own, before, others: names.filter((name) => ID.test(name)).length - own.length };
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
    if ((await this.stored()).on) throw new ConflictException('backups.alreadyOn');
    return await this.settings.addSecret(KEY, newRecoveryKey());
  }

  async turnOn(): Promise<void> {
    await this.key();
    if ((await this.stored()).on) return;
    await this.save({ on: true, ...(await this.planned(FIRST_BACKUP_SCHEDULE)) });
  }

  async key(): Promise<string> {
    const key = await this.settings.secret(KEY);
    if (!key) throw new BadRequestException('backups.noKey');
    return key;
  }

  // Whether a backup or a restore runs.
  isBusy(): boolean {
    return this.running !== null;
  }

  // Starts a backup and returns; the page follows it in `running`.
  async start(by: string | null): Promise<void> {
    await this.tidied;
    const stored = await this.stored();
    if (!stored.on) throw new BadRequestException('backups.turnOnFirst');
    const key = await this.key();
    if (this.running) throw new ConflictException(BUSY);
    const running: Running = {
      startedAt: new Date().toISOString(),
      by,
      part: 'database',
      folder: null,
      restore: null,
      stop: new AbortController(),
      done: Promise.resolve(),
    };
    this.running = running;
    running.done = this.run(running, key).finally(() => {
      this.running = null;
    });
  }

  // Ends the backup or the restore in progress and removes what it wrote. While files change places it waits for the end. Not a failure: the admin asked for it.
  async stop(): Promise<void> {
    this.running?.stop.abort();
    await this.running?.done;
  }

  async remove(id: string): Promise<void> {
    const { own, before } = await this.read(keyIdOf(await this.key()));
    if (![...own, ...before].some((backup) => backup.id === id)) throw new NotFoundException('backups.gone');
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
      noteError('backups', cause);
      this.logger.warn(`The backup failed: ${cause instanceof Error ? cause.message : cause}`);
      await this.save({ failure: { at: new Date().toISOString(), reason: reasonOf(cause) } }).catch(() => undefined);
      return;
    }
    // The new backup is safe by now: a problem with an old one does not make it a failed one.
    await this.prune(key).catch((error) => {
      noteError('backups', error);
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

    const unwatch = this.watch(running, least);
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
      unwatch();
    }
  }

  // Ends a backup or a restore when the backup folder gets full, or when it stands still.
  private watch(running: Running, least: number): () => void {
    // How much it will need is not known: computers may have grown. The disk may also hold the database.
    const space = setInterval(async () => {
      const { freeBytes } = await this.folder();
      if (freeBytes !== null && freeBytes < least)
        running.stop.abort(new Failure('space', `The backup folder has only ${freeBytes} bytes free`));
    }, WATCH_MS);
    const limit = setTimeout(() => {
      running.stop.abort(new Failure('failed', 'It did not end in 12 hours'));
    }, LONGEST_MS);
    return () => {
      clearInterval(space);
      clearTimeout(limit);
    };
  }

  // Puts one computer's or shared folder's files back as they are in a backup, and returns; the page follows it in
  // `running`. The rest of Yana works on.
  async restore(by: string | null, id: string, ref: RestoreComputer): Promise<void> {
    await this.tidied;
    const key = await this.key();
    const { own, before } = await this.read(keyIdOf(key));
    const backup = [...own, ...before].find((each) => each.id === id);
    if (!backup?.volumes?.some((each) => each.kind === ref.kind && each.id === ref.id))
      throw new NotFoundException('backups.gone');
    if (!(await this.known()).has(ref.id)) throw new NotFoundException('backups.targetGone');
    if (!this.computers.on) throw new BadRequestException('computers.off');
    if (this.running) throw new ConflictException(BUSY);
    const running = this.begin(by, ref);
    running.done = this.restoreOne(running, key, backup, ref)
      .catch((error) => {
        noteError('backups', error);
        this.logger.warn(`The restore failed: ${error instanceof Error ? error.message : error}`);
      })
      .finally(() => {
        this.running = null;
      });
  }

  private begin(by: string | null, ref: RestoreComputer): Running {
    const running: Running = {
      startedAt: new Date().toISOString(),
      by,
      part: 'computers',
      folder: null,
      restore: { ...ref, part: 'stop' },
      stop: new AbortController(),
      done: Promise.resolve(),
    };
    this.running = running;
    return running;
  }

  async closeRestored(): Promise<void> {
    if (!this.running?.restore) await this.save({ restored: null });
  }

  private async restoreOne(running: Running, key: string, backup: Manifest, { kind, id }: RestoreComputer) {
    const ref = { kind, id };
    const { signal } = running.stop;
    const part = (part: RestorePart) => {
      signal.throwIfAborted();
      running.restore = { ...ref, part };
    };
    const last = (await this.stored()).restored;
    const state = { ...ref, from: backup.createdAt, reason: null, saved: false };
    const client = computersOf(this.config);
    const unwatch = this.watch(running, LEAST_FREE);
    let release: Block | undefined;
    let saved: string | undefined;
    try {
      if (!client) throw new Error('Computers are off');
      await this.save({ restored: { ...state, state: 'copying' } });
      release = await this.computers.block(id);
      // After one that broke, the present files are no state to go back to, and the copy from before it is still there.
      const broke = last?.state === 'broken' && last.id === id;
      if (!broke && (await client.volumes()).some((each) => each.kind === kind && each.id === id)) {
        part('save');
        const { ready, path } = await this.folder();
        if (!ready) throw new Failure('folder', `Yana cannot write in the backup folder ${path}`);
        const { by, startedAt } = running;
        saved = (await writeBackup(this.db, this.config, key, { by, startedAt, signal, only: ref, prefix: BEFORE })).id;
      }
      part('load');
      await client.loadVolume(
        ref,
        await openFrom(join(this.config.BACKUP_DATA_DIR, backup.id, volumePart(ref)), key),
        signal,
      );
      part('swap');
    } catch (error) {
      unwatch();
      const cause = signal.aborted ? signal.reason : error;
      const stopped = signal.aborted && !(cause instanceof Failure);
      if (!stopped) {
        noteError('backups', cause);
        this.logger.warn(`The restore failed: ${cause instanceof Error ? cause.message : cause}`);
      }
      // Nothing changed: the copy of the present state is of no use.
      await client?.discardVolume(ref).catch(() => undefined);
      if (saved) await this.erase(saved).catch(() => undefined);
      // A computer that an earlier restore broke is still broken.
      const now =
        last?.state === 'broken' && last.id === id
          ? last
          : { ...state, state: 'failed' as const, reason: reasonOf(cause) };
      await this.save({ restored: stopped && now !== last ? null : now }).catch(() => undefined);
      await release?.(false);
      return;
    }
    unwatch();
    const held = release;
    const kept = saved !== undefined || (last?.state === 'broken' && last.id === id && last.saved);
    await this.swap({ ...state, saved: kept }, held);
  }

  // The last part of a restore, which is not stopped: a second try goes on where the first ended.
  private async swap(state: Omit<NonNullable<Stored['restored']>, 'state'>, held?: Block): Promise<void> {
    const { kind, id } = state;
    let release = held;
    let done = false;
    try {
      await this.save({ restored: { ...state, state: 'swapping' } });
      await this.patiently(async () => {
        release ??= await this.computers.block(id);
        await computersOf(this.config)?.swapVolume({ kind, id });
      });
      done = true;
      await this.save({ restored: { ...state, state: 'done' } });
      if (state.saved) await this.pruneBefore(id);
    } catch (error) {
      noteError('backups', error);
      this.logger.warn(`The restore broke off: ${error instanceof Error ? error.message : error}`);
      if (!done) await this.save({ restored: { ...state, state: 'broken', reason: 'failed' } }).catch(() => undefined);
    } finally {
      await release?.(done).catch((error) => this.logger.warn(`After the restore: ${error.message}`));
      // Deleted meanwhile: its files go too.
      if (!(await this.known()).has(id))
        await this.computers.recordRemovals(this.db, kind === 'home' ? { assistantIds: [id] } : { spaceIds: [id] });
    }
  }

  // Tries again for two minutes: the computer service may be starting too.
  private async patiently(work: () => Promise<unknown>): Promise<void> {
    const until = Date.now() + this.patienceMs;
    for (;;)
      try {
        await work();
        return;
      } catch (error) {
        if (Date.now() > until) throw error;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
  }

  // For each computer only the newest state before a restore is kept. Not earlier: a restore reads the older one.
  private async pruneBefore(id: string): Promise<void> {
    const { before } = await this.read(keyIdOf(await this.key()));
    const older = before.filter((each) => each.volumes?.some((volume) => volume.id === id)).slice(1);
    for (const each of older) await this.erase(each.id);
  }

  // Yana ended during a restore: files that wait are removed, and files that were changing places go on.
  private async finishRestore(): Promise<void> {
    const { restored } = await this.stored();
    if (!restored || (restored.state !== 'copying' && restored.state !== 'swapping')) return;
    const { kind, id } = restored;
    const { state, ...rest } = restored;
    const running = this.begin(null, { kind, id });
    if (state === 'swapping' && running.restore) running.restore.part = 'swap';
    const finish = async () => {
      if (state === 'swapping') await this.swap(rest);
      else {
        await this.patiently(async () => computersOf(this.config)?.discardVolume({ kind, id })).catch(() => undefined);
        await this.save({ restored: { ...rest, state: 'failed', reason: 'interrupted' } });
      }
    };
    running.done = finish().finally(() => {
      this.running = null;
    });
    await running.done;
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
