import type { ComputerView } from '@app/contracts';
import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { and, asc, eq, inArray, lt, sql } from 'drizzle-orm';
import type { Config } from '../config';
import type { Db } from '../db';
import { assistants, computerCalls, computerRemovals, computers, spaces, user } from '../db/schema';
import { ServerSettingsService, sizeOf } from '../settings/server-settings.service';
import { SettingsStore } from '../settings/settings-store';
import { CONFIG, DB } from '../tokens';
import { type ComputerClient, ComputerServiceError, computerClient, type RunResult, type RunSpec } from './client';

const MINUTE_MS = 60_000;
// Failures that stay until someone acts; the others (no room, the service away) pass, and the next start tries again.
const LASTING = new Set(['image', 'docker', 'not-ready', 'not-ours']);

type RemovalTargets = { assistantIds?: string[]; spaceIds?: string[] };

// Assistants' computers: the state the settings show, Start and Stop, sleep after idle, and the removals that follow
// a deletion. Docker itself is reached only through the computer service.
@Injectable()
export class ComputersService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('Computers');
  private readonly client: ComputerClient | null;
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  // Whether the last check found the service away, so that it is logged once and again when it is back.
  private away = false;
  // Assistants whose computer is working for them now, with how many commands: it is not put to sleep under them.
  private readonly busy = new Map<string, number>();

  // Whether this server has computers at all.
  get on(): boolean {
    return this.client !== null;
  }

  constructor(
    @Inject(CONFIG) config: Config,
    @Inject(DB) private readonly db: Db,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(ServerSettingsService) private readonly serverSettings: ServerSettingsService,
  ) {
    this.client = config.COMPUTERS_SECRET ? computerClient(config.COMPUTERS_URL, config.COMPUTERS_SECRET) : null;
  }

  async onApplicationBootstrap() {
    if (!this.client) return;
    // A start that was under way when the server stopped did not finish here; Docker says what came of it.
    await this.db.update(computers).set({ state: 'asleep' }).where(eq(computers.state, 'starting'));
    this.timer = setInterval(() => void this.tick(), MINUTE_MS);
    this.timer.unref();
    void this.tick();
  }

  async beforeApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
    await this.ticking;
  }

  async view(assistantId: string, enabled: boolean): Promise<ComputerView> {
    const base = { enabled, problem: null, off: null };
    if (!this.client) return { ...base, state: 'off', off: 'not-set-up' };
    let status: Awaited<ReturnType<ComputerClient['status']>>;
    try {
      status = await this.client.status();
    } catch {
      return { ...base, state: 'off', off: 'unreachable' };
    }
    if (!status.docker) return { ...base, state: 'off', off: 'docker' };
    if (!status.image) return { ...base, state: 'off', off: 'image' };
    const [row] = await this.db.select().from(computers).where(eq(computers.assistantId, assistantId));
    if (row?.state === 'starting') return { ...base, state: 'starting' };
    if (row?.state === 'problem') return { ...base, state: 'problem', problem: row.problem };
    const live = await this.client.one(assistantId).catch(() => null);
    if (!live) return { ...base, state: 'off', off: 'unreachable' };
    return { ...base, state: !live.exists ? 'none' : live.running ? 'ready' : 'asleep' };
  }

  // Makes or wakes the assistant's computer and waits until it is ready. A failure is kept as the computer's problem
  // and thrown.
  async start(assistantId: string): Promise<void> {
    const client = this.need();
    const [assistant] = await this.db
      .select({ spaceId: assistants.spaceId, userId: assistants.userId, enabled: assistants.computer })
      .from(assistants)
      .where(eq(assistants.id, assistantId));
    if (!assistant) throw new ComputerServiceError('gone', 'This assistant no longer exists');
    if (!assistant.enabled) throw new ComputerServiceError('disabled', 'Turn on the computer first');
    const timeZone = await this.timeZoneOf(assistant);
    const size = sizeOf(await this.serverSettings.computers());
    await this.db
      .insert(computers)
      .values({ assistantId, state: 'starting' })
      .onConflictDoUpdate({
        target: computers.assistantId,
        set: { state: 'starting', problem: null, problemCode: null },
      });
    try {
      await client.ensure(assistantId, { spaceId: assistant.spaceId, ...size, timeZone });
    } catch (error) {
      const code = error instanceof ComputerServiceError ? error.code : 'docker';
      const lasting = LASTING.has(code);
      await this.db
        .update(computers)
        .set(
          lasting
            ? { state: 'problem', problem: error instanceof Error ? error.message : String(error), problemCode: code }
            : { state: 'asleep' },
        )
        .where(eq(computers.assistantId, assistantId));
      throw error;
    }
    await this.db
      .update(computers)
      .set({ state: 'ready', problem: null, problemCode: null, lastUsedAt: new Date() })
      .where(eq(computers.assistantId, assistantId));
  }

  // The space's time zone, else the person's, else the server's.
  private async timeZoneOf(assistant: { spaceId: string; userId: string }): Promise<string> {
    const [space] = await this.db
      .select({ timeZone: spaces.timeZone })
      .from(spaces)
      .where(eq(spaces.id, assistant.spaceId));
    const [person] = await this.db.select({ timeZone: user.timeZone }).from(user).where(eq(user.id, assistant.userId));
    return space?.timeZone ?? person?.timeZone ?? (await this.settings.get()).timeZone;
  }

  // Runs one of the assistant's commands on its computer and waits for it. `signal` (Stop in the chat) ends the
  // command on the computer.
  run(
    assistantId: string,
    input: Omit<RunSpec, 'timeZone'>,
    signal: AbortSignal,
    state: (now: 'starting' | 'running') => void,
  ): Promise<RunResult> {
    return this.use(assistantId, state, (timeZone) => this.need().run(assistantId, { ...input, timeZone }, signal));
  }

  // One of the file tools on the assistant's computer: the program's answer, `ok` with the result or `ok: false` with
  // `error` and `message`.
  file(
    assistantId: string,
    request: { op: string; cwd: string } & Record<string, unknown>,
    state: (now: 'starting' | 'running') => void,
  ): Promise<Record<string, unknown>> {
    return this.use(assistantId, state, (timeZone) => this.need().file(assistantId, { ...request, timeZone }));
  }

  // Work for the assistant on its computer. A computer that is not running is started first, and `state` is told before
  // and after; one in Problem fails at once with its reason. While the work runs, the computer is not put to sleep.
  private async use<T>(
    assistantId: string,
    state: (now: 'starting' | 'running') => void,
    work: (timeZone: string) => Promise<T>,
  ): Promise<T> {
    const client = this.need();
    const [assistant] = await this.db
      .select({ spaceId: assistants.spaceId, userId: assistants.userId })
      .from(assistants)
      .where(eq(assistants.id, assistantId));
    if (!assistant) throw new ComputerServiceError('gone', 'This assistant no longer exists');
    const [row] = await this.db.select().from(computers).where(eq(computers.assistantId, assistantId));
    if (row?.state === 'problem')
      throw new ComputerServiceError(row.problemCode ?? 'docker', row.problem ?? 'The computer has a problem');
    this.busy.set(assistantId, (this.busy.get(assistantId) ?? 0) + 1);
    try {
      const timeZone = await this.timeZoneOf(assistant);
      const wake = async () => {
        state('starting');
        await this.start(assistantId);
        state('running');
      };
      if (!(await client.one(assistantId)).running) await wake();
      else await this.touch(assistantId);
      try {
        return await work(timeZone);
      } catch (error) {
        // Put to sleep between the check and the work: woken once more.
        if (!(error instanceof ComputerServiceError && error.code === 'asleep')) throw error;
        await wake();
        return await work(timeZone);
      }
    } finally {
      const left = (this.busy.get(assistantId) ?? 1) - 1;
      if (left > 0) this.busy.set(assistantId, left);
      else this.busy.delete(assistantId);
      await this.touch(assistantId).catch(() => {});
    }
  }

  private async touch(assistantId: string) {
    await this.db.update(computers).set({ lastUsedAt: new Date() }).where(eq(computers.assistantId, assistantId));
  }

  // Records a reply's command before it is sent. False: it was recorded before, by a try of the reply that a restart
  // ended, so it may have run already.
  async firstSend(workflowId: string, callId: string): Promise<boolean> {
    const added = await this.db
      .insert(computerCalls)
      .values({ workflowId, callId })
      .onConflictDoNothing()
      .returning({ callId: computerCalls.callId });
    return added.length > 0;
  }

  async stop(assistantId: string): Promise<void> {
    await this.need().stop(assistantId);
    await this.db
      .update(computers)
      .set({ state: 'asleep', problem: null, problemCode: null })
      .where(eq(computers.assistantId, assistantId));
  }

  // Records what the computer service must remove, before the rows go: an assistant's computer and home, a space's
  // shared folder. `db` may be a transaction.
  async recordRemovals(db: Pick<Db, 'insert'>, targets: RemovalTargets): Promise<void> {
    if (!this.client) return;
    const rows = [
      ...(targets.assistantIds ?? []).map((targetId) => ({ kind: 'assistant' as const, targetId })),
      ...(targets.spaceIds ?? []).map((targetId) => ({ kind: 'space' as const, targetId })),
    ];
    if (rows.length > 0) await db.insert(computerRemovals).values(rows);
  }

  // A person's assistants and spaces, recorded before the person is deleted. If the deletion fails, the minute's
  // check drops the rows of what still exists.
  async recordPersonRemovals(userId: string): Promise<void> {
    if (!this.client) return;
    const [owned, places] = await Promise.all([
      this.db.select({ id: assistants.id }).from(assistants).where(eq(assistants.userId, userId)),
      this.db.select({ id: spaces.id }).from(spaces).where(eq(spaces.userId, userId)),
    ]);
    await this.recordRemovals(this.db, {
      assistantIds: owned.map((row) => row.id),
      spaceIds: places.map((row) => row.id),
    });
  }

  // Once a minute, and after a deletion: removals, then sleep for idle computers. One check at a time; a call made
  // during a check runs a new one after it, so that it sees what changed. Never throws.
  tick(): Promise<void> {
    if (!this.client) return Promise.resolve();
    const run = () =>
      this.check().catch((error) =>
        this.logger.warn(`Computer check failed: ${error instanceof Error ? error.message : error}`),
      );
    const next = (this.ticking ?? Promise.resolve()).then(run);
    this.ticking = next;
    void next.finally(() => {
      if (this.ticking === next) this.ticking = null;
    });
    return next;
  }

  private async check() {
    const client = this.need();
    let listed: Awaited<ReturnType<ComputerClient['list']>>;
    try {
      listed = await client.list();
    } catch (error) {
      if (!this.away) this.logger.warn(`The computer service does not answer: ${(error as Error).message}`);
      this.away = true;
      return;
    }
    if (this.away) this.logger.log('The computer service answers again');
    this.away = false;
    await this.db.delete(computerCalls).where(lt(computerCalls.createdAt, new Date(Date.now() - 24 * 60 * MINUTE_MS)));
    // What was removed is listed again without it.
    if (await this.removeWaiting(client)) listed = await client.list();
    if (listed.length === 0) return;
    const { sleepAfterMinutes } = await this.serverSettings.computers();
    const idleBefore = Date.now() - sleepAfterMinutes * MINUTE_MS;
    const ids = listed.map((each) => each.assistantId);
    const [known, waiting, rows] = await Promise.all([
      this.db
        .select({ id: assistants.id, enabled: assistants.computer })
        .from(assistants)
        .where(inArray(assistants.id, ids)),
      this.db
        .select({ id: computerRemovals.targetId })
        .from(computerRemovals)
        .where(and(eq(computerRemovals.kind, 'assistant'), inArray(computerRemovals.targetId, ids))),
      this.db.select().from(computers).where(inArray(computers.assistantId, ids)),
    ]);
    const assistantsById = new Map(known.map((row) => [row.id, row]));
    const removing = new Set(waiting.map((row) => row.id));
    const rowsById = new Map(rows.map((row) => [row.assistantId, row]));
    for (const each of listed) {
      // One computer that fails does not keep the others awake.
      try {
        const assistant = assistantsById.get(each.assistantId);
        if (!assistant) {
          // A computer whose assistant is unknown here (a database restored from an older backup, say): its
          // container goes, its home stays.
          if (!removing.has(each.assistantId)) await client.remove(each.assistantId, true);
          continue;
        }
        if (!each.running || (assistant.enabled && this.busy.has(each.assistantId))) continue;
        const row = rowsById.get(each.assistantId);
        const idle = (row?.lastUsedAt.getTime() ?? 0) < idleBefore;
        if (!assistant.enabled || (idle && row?.state !== 'starting')) await this.stop(each.assistantId);
      } catch (error) {
        this.logger.warn(`Computer of ${each.assistantId}: ${(error as Error).message}`);
      }
    }
  }

  // Says whether it removed something.
  private async removeWaiting(client: ComputerClient): Promise<boolean> {
    let removed = false;
    // Assistants before spaces, so that a space's folder is no longer in use when it goes.
    const waiting = await this.db
      .select()
      .from(computerRemovals)
      .orderBy(asc(computerRemovals.kind), asc(computerRemovals.createdAt))
      .limit(50);
    for (const row of waiting) {
      try {
        // Recorded before a deletion: while what it names is still there, it waits; after a minute, the deletion
        // failed and the row goes.
        const table = row.kind === 'assistant' ? assistants : spaces;
        const [still] = await this.db.select({ id: table.id }).from(table).where(eq(table.id, row.targetId));
        if (still) {
          if (row.createdAt.getTime() < Date.now() - MINUTE_MS)
            await this.db.delete(computerRemovals).where(eq(computerRemovals.id, row.id));
          continue;
        }
        if (row.kind === 'assistant') await client.remove(row.targetId);
        else await client.removeSpace(row.targetId);
        await this.db.delete(computerRemovals).where(eq(computerRemovals.id, row.id));
        removed = true;
      } catch (error) {
        // Logged on the first failure and then once an hour.
        if (row.tries % 60 === 0)
          this.logger.warn(
            `Removing the ${row.kind} ${row.targetId}'s computer things failed: ${(error as Error).message}`,
          );
        await this.db
          .update(computerRemovals)
          .set({ tries: sql`${computerRemovals.tries} + 1`, lastError: error instanceof Error ? error.message : null })
          .where(eq(computerRemovals.id, row.id));
      }
    }
    return removed;
  }

  // Runs the removals now, without waiting for the next minute.
  removeSoon(): void {
    void this.tick();
  }

  private need(): ComputerClient {
    if (!this.client) throw new ComputerServiceError('not-set-up', 'Computers are off on this server');
    return this.client;
  }
}
