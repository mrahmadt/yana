import type { ComputerView } from '@app/contracts';
import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Config } from '../config';
import type { Db } from '../db';
import { assistants, computerRemovals, computers, spaces, user } from '../db/schema';
import { ServerSettingsService, sizeOf } from '../settings/server-settings.service';
import { SettingsStore } from '../settings/settings-store';
import { CONFIG, DB } from '../tokens';
import { type ComputerClient, ComputerServiceError, computerClient } from './client';

const MINUTE_MS = 60_000;

type RemovalTargets = { assistantIds?: string[]; spaceIds?: string[] };

// Assistants' computers: the state the settings show, Start and Stop, sleep after idle, and the removals that follow
// a deletion. Docker itself is reached only through the computer service.
@Injectable()
export class ComputersService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('Computers');
  private readonly client: ComputerClient | null;
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;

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
    const [space] = await this.db
      .select({ timeZone: spaces.timeZone })
      .from(spaces)
      .where(eq(spaces.id, assistant.spaceId));
    const [person] = await this.db.select({ timeZone: user.timeZone }).from(user).where(eq(user.id, assistant.userId));
    const timeZone = space?.timeZone ?? person?.timeZone ?? (await this.settings.get()).timeZone;
    const size = sizeOf(await this.serverSettings.computers());
    await this.db
      .insert(computers)
      .values({ assistantId, state: 'starting' })
      .onConflictDoUpdate({ target: computers.assistantId, set: { state: 'starting', problem: null } });
    try {
      await client.ensure(assistantId, { spaceId: assistant.spaceId, ...size, timeZone });
    } catch (error) {
      const problem = error instanceof Error ? error.message : String(error);
      await this.db.update(computers).set({ state: 'problem', problem }).where(eq(computers.assistantId, assistantId));
      throw error;
    }
    await this.db
      .update(computers)
      .set({ state: 'ready', problem: null, lastUsedAt: new Date() })
      .where(eq(computers.assistantId, assistantId));
  }

  async stop(assistantId: string): Promise<void> {
    await this.need().stop(assistantId);
    await this.db
      .update(computers)
      .set({ state: 'asleep', problem: null })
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

  // A person's assistants and spaces, read before the person is deleted and recorded after.
  async targetsOf(userId: string): Promise<RemovalTargets> {
    const [owned, places] = await Promise.all([
      this.db.select({ id: assistants.id }).from(assistants).where(eq(assistants.userId, userId)),
      this.db.select({ id: spaces.id }).from(spaces).where(eq(spaces.userId, userId)),
    ]);
    return { assistantIds: owned.map((row) => row.id), spaceIds: places.map((row) => row.id) };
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
    await this.removeWaiting(client);
    const listed = await client.list();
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
      const assistant = assistantsById.get(each.assistantId);
      if (!assistant) {
        // A computer whose assistant is unknown here (a database restored from an older backup, say): its container
        // goes, its home stays.
        if (!removing.has(each.assistantId)) await client.remove(each.assistantId, true);
        continue;
      }
      if (!each.running) continue;
      const row = rowsById.get(each.assistantId);
      const idle = (row?.lastUsedAt.getTime() ?? 0) < idleBefore;
      if (!assistant.enabled || (idle && row?.state !== 'starting')) await this.stop(each.assistantId);
    }
  }

  private async removeWaiting(client: ComputerClient) {
    // Assistants before spaces, so that a space's folder is no longer in use when it goes.
    const waiting = await this.db
      .select()
      .from(computerRemovals)
      .orderBy(asc(computerRemovals.kind), asc(computerRemovals.createdAt))
      .limit(50);
    for (const row of waiting) {
      try {
        if (row.kind === 'assistant') await client.remove(row.targetId);
        else await client.removeSpace(row.targetId);
        await this.db.delete(computerRemovals).where(eq(computerRemovals.id, row.id));
      } catch (error) {
        await this.db
          .update(computerRemovals)
          .set({ tries: sql`${computerRemovals.tries} + 1`, lastError: error instanceof Error ? error.message : null })
          .where(eq(computerRemovals.id, row.id));
      }
    }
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
