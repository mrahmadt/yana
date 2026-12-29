import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { RoutineFailure } from '@app/contracts';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { and, asc, eq, isNull, lte, not, notExists, notInArray, type SQL, sql } from 'drizzle-orm';
import { ChatEvents } from '../chat/events';
import { releaseFailure } from '../chat/plugin-release';
import type { Config } from '../config';
import type { Db } from '../db';
import { assistants, pluginAccounts, routineEvents, routineRuns, routines } from '../db/schema';
import { looksLikeSecret } from '../memory/secret-like';
import { ReplayUnavailable } from '../plugins/events';
import { noteError } from '../quiet-errors';
import { CONFIG, DB } from '../tokens';
import { deliver, dropWaiting } from './delivery';
import { matchesFilter } from './filter';
import { RoutineHooks } from './hooks';
import { changeOf, type Look, lookAt, pageProblem } from './page-watch';
import { checkProblem, newItems, shown } from './plugin-check';
import { PluginChecks } from './plugin-checks';
import { admitPage, assigned, type EventPage, position } from './plugin-events';
import { RoutinesService } from './routines.service';
import { runTransaction } from './run-transaction';

type Tx = Pick<Db, 'insert' | 'select' | 'update' | 'delete'>;
type Row = typeof routines.$inferSelect;
type Problem = ReturnType<typeof pageProblem> & { told?: boolean };
type Due = Pick<Row, 'id' | 'watch' | 'userId' | 'assistantId' | 'groupId'> & {
  version: string;
  plugin: Row['pluginCheck'];
  known: boolean;
  checkpoint: string | null;
};
const AT_ONCE = 10;
// Checks in a row that fail before the person is told, and how long they go on.
const TELL_AFTER = 3;
const GIVE_UP_MS = 24 * 3600_000;

// Checks the pages and plugins that routines watch, on their own beside the timer. A check is ordinary code: the AI runs
// only when a page changed or a plugin has something new.
@Injectable()
export class PageWatches implements OnModuleDestroy {
  private readonly logger = new Logger('Page watches');
  private readonly checking = new Map<string, Promise<void>>();
  private readonly streams = new Map<string, { version: string; controller: AbortController; done: Promise<void> }>();
  private readonly closing = new AbortController();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(ChatEvents) private readonly events: ChatEvents,
    @Inject(RoutineHooks) private readonly hooks: RoutineHooks,
    @Inject(RoutinesService) private readonly definitions: RoutinesService,
    @Inject(PluginChecks) private readonly plugins: PluginChecks,
  ) {}

  async onModuleDestroy() {
    this.closing.abort();
    for (const stream of this.streams.values()) stream.controller.abort();
    await Promise.all([...this.checking.values(), ...Array.from(this.streams.values(), (s) => s.done)]);
  }

  // Starts the checks that are due, a few at once. None while a run of the routine works: the next check after it
  // compares with what that run was told, so nothing is lost.
  async sweep() {
    if (!this.closing.signal.aborted)
      await this.syncStreams().catch((error) =>
        this.logger.warn(`Could not check subscriptions: ${noteError('routines', error)}`),
      );
    const room = AT_ONCE - this.checking.size;
    if (room <= 0 || this.closing.signal.aborted) return;
    try {
      const busy = [...this.checking.keys()];
      const due = await this.db
        .select({
          id: routines.id,
          version: routines.occurrenceId,
          watch: routines.watch,
          plugin: routines.pluginCheck,
          userId: routines.userId,
          assistantId: routines.assistantId,
          groupId: routines.groupId,
          // A first look has nothing to compare with.
          known: sql<boolean>`${routines.watchText} is not null`,
          checkpoint: sql<
            string | null
          >`case when ${routines.pluginCheck}->>'delivery' = 'poll' then ${routines.watchText} end`,
        })
        .from(routines)
        .innerJoin(assistants, eq(assistants.id, routines.assistantId))
        .where(
          and(
            not(and(isNull(routines.watch), isNull(routines.pluginCheck)) as SQL),
            eq(routines.enabled, true),
            eq(assistants.routinesPaused, false),
            sql`${routines.pluginCheck}->>'delivery' is distinct from 'push'`,
            lte(routines.nextCheckAt, sql`clock_timestamp()`),
            notExists(this.running(this.db, routines.id)),
            busy.length ? notInArray(routines.id, busy) : undefined,
          ),
        )
        .orderBy(asc(routines.nextCheckAt))
        .limit(room);
      for (const task of due) {
        const { id, version } = task;
        const every = (task.watch ?? task.plugin)?.every;
        if (!every || this.checking.has(id) || this.closing.signal.aborted) continue;
        const check = this.check(task)
          // Never the error's text: it can hold the page's address.
          .catch(async (error) => {
            this.logger.warn(`Could not check a page or plugin: ${noteError('routines', error)}`);
            // Not again at the next scan: a fault here must not read the site every few seconds.
            await this.db
              .update(routines)
              .set({ nextCheckAt: new Date(Date.now() + every * 60_000) })
              .where(and(eq(routines.id, id), eq(routines.occurrenceId, version)));
          })
          .catch((error) => this.logger.warn(`Could not put off a check: ${noteError('routines', error)}`))
          .finally(() => this.checking.delete(id));
        this.checking.set(id, check);
      }
    } catch (error) {
      this.logger.warn(`Could not look for pages to check: ${noteError('routines', error)}`);
    }
  }

  private async syncStreams() {
    const rows = await this.db
      .select({
        id: routines.id,
        version: routines.occurrenceId,
        plugin: routines.pluginCheck,
        userId: routines.userId,
        assistantId: routines.assistantId,
        groupId: routines.groupId,
        checkpoint: routines.watchText,
        due: lte(routines.nextCheckAt, sql`clock_timestamp()`),
      })
      .from(routines)
      .innerJoin(assistants, eq(assistants.id, routines.assistantId))
      .innerJoin(pluginAccounts, sql`${pluginAccounts.id}::text = ${routines.pluginCheck}->>'accountId'`)
      .where(
        and(
          eq(pluginAccounts.needsSignIn, false),
          eq(routines.enabled, true),
          eq(routines.done, false),
          eq(assistants.routinesPaused, false),
          sql`${routines.pluginCheck}->>'delivery' = 'push'`,
        ),
      )
      .orderBy(asc(routines.nextCheckAt));
    if (this.closing.signal.aborted) return;
    const versions = new Map(rows.map((row) => [row.id, row.version]));
    for (const [id, stream] of this.streams) if (versions.get(id) !== stream.version) stream.controller.abort();
    let starts = 0;
    for (const row of rows) {
      const { id, version } = row;
      if (!row.due || this.streams.has(id)) continue;
      if (++starts > AT_ONCE) break;
      const controller = new AbortController();
      const done = this.check({ ...row, watch: null, known: true }, controller.signal)
        .catch((error) => this.logger.warn(`Could not receive plugin events: ${noteError('routines', error)}`))
        .finally(() => this.streams.delete(id));
      this.streams.set(id, { version, controller, done });
    }
  }

  private async receive(task: Due, page: EventPage, signal: AbortSignal) {
    const { id, version, checkpoint } = task;
    const saved = await runTransaction(this.db, async (tx, client) => {
      const [row] = await tx
        .select()
        .from(routines)
        .where(and(eq(routines.id, id), eq(routines.occurrenceId, version)))
        .for('update');
      if (
        signal.aborted ||
        !row?.enabled ||
        row.done ||
        row.watchText !== checkpoint ||
        row.pluginCheck?.delivery !== 'push'
      )
        return false;
      const [assistant] = await tx
        .select({ paused: assistants.routinesPaused })
        .from(assistants)
        .where(eq(assistants.id, row.assistantId));
      if (!assistant || assistant.paused || !(await assigned(tx, row, row.pluginCheck))) return false;
      const at = new Date();
      const event = page.events[0];
      const delay = event
        ? await this.hooks.eventDelay(
            tx,
            id,
            Buffer.byteLength(shown({ timestamp: event.timestamp, data: event.data })),
          )
        : 0;
      if (delay) {
        await tx
          .update(routines)
          .set({ nextCheckAt: new Date(at.getTime() + delay * 1000) })
          .where(eq(routines.id, id));
        return false;
      }
      if ((await admitPage(tx, row, page, at, at)) && !(await this.running(tx, id)).length)
        await this.hooks.startNext(tx, client, row);
      return true;
    });
    if (saved) task.checkpoint = JSON.stringify({ ...position(checkpoint), cursor: page.cursor });
    return saved;
  }

  private running(db: Pick<Db, 'select'>, id: string | typeof routines.id) {
    return db
      .select({ id: routineRuns.id })
      .from(routineRuns)
      .where(and(eq(routineRuns.routineId, id), eq(routineRuns.status, 'running')));
  }

  private async check(task: Due, signal = this.closing.signal) {
    const { id, version, watch, plugin, userId, assistantId, groupId, known, checkpoint } = task;
    let look: Look | null = null;
    let items: unknown[] | null = null;
    let page: EventPage | undefined;
    let problem: unknown;
    try {
      if (watch) look = await lookAt(watch, this.config.WEB_ALLOW_LOOPBACK === true, signal);
      else if (plugin?.delivery === 'push' && checkpoint) {
        await this.plugins.poll({ userId, assistantId, groupId }, plugin, position(checkpoint).cursor, signal, (page) =>
          this.receive(task, page, signal),
        );
        return;
      } else if (plugin?.delivery === 'poll' && checkpoint)
        page = await this.plugins.poll({ userId, assistantId, groupId }, plugin, position(checkpoint).cursor, signal);
      else if (plugin?.delivery) throw new ReplayUnavailable();
      else if (plugin)
        items = (await this.plugins.items({ userId, assistantId, groupId }, plugin, known, signal)).items;
    } catch (error) {
      if (signal.aborted) return;
      problem = error;
    }
    const event = await runTransaction(this.db, async (tx, client) => {
      // Any edit or switch meanwhile gives it another version: this look is not for it.
      const [row] = await tx
        .select()
        .from(routines)
        .where(and(eq(routines.id, id), eq(routines.occurrenceId, version)))
        .for('update');
      const every = (row?.watch ?? row?.pluginCheck)?.every;
      if (!row || !every || !row.enabled || (plugin?.delivery !== 'push' && (await this.running(tx, id)).length))
        return;
      // Activation may carry a list to another image without changing its occurrence.
      if (
        plugin &&
        !plugin.delivery &&
        (row.pluginCheck?.delivery || !isDeepStrictEqual(plugin.release, row.pluginCheck?.release))
      )
        return;
      const [assistant] = await tx
        .select({ paused: assistants.routinesPaused })
        .from(assistants)
        .where(eq(assistants.id, row.assistantId));
      if (!assistant || assistant.paused) return;
      const at = new Date();
      const delayMs =
        plugin?.delivery === 'push' ? Math.min(300_000, 10_000 * 2 ** (row.watchState?.failures ?? 0)) : every * 60_000;
      const nextCheckAt = new Date(at.getTime() + delayMs);
      if (row.pluginCheck?.delivery) {
        if (row.watchText !== task.checkpoint || signal.aborted) return;
        if (problem instanceof ReplayUnavailable || (page && !(await assigned(tx, row, row.pluginCheck)))) {
          return this.failed(
            tx,
            row,
            { reason: 'tool_gone', passing: false },
            at,
            nextCheckAt,
            problem instanceof ReplayUnavailable,
          );
        }
        if (page) {
          const delay = await this.hooks.eventDelay(tx, id);
          if (delay) {
            await tx
              .update(routines)
              .set({ nextCheckAt: new Date(at.getTime() + delay * 1000) })
              .where(eq(routines.id, id));
            return;
          }
          if (await admitPage(tx, row, page, at, nextCheckAt)) await this.hooks.startNext(tx, client, row);
          return;
        }
      }
      if (!look && !items) {
        const failure = (row.watch ? pageProblem : checkProblem)(problem, row.watchText !== null);
        const retry =
          plugin?.delivery === 'push' && 'told' in failure && failure.told
            ? new Date(at.getTime() + 300_000)
            : nextCheckAt;
        return this.failed(tx, row, failure, at, retry);
      }
      // Rotation can finish after the read returns, before this transaction admits the items.
      if (items && plugin && !plugin.delivery && plugin.release) {
        const reason = await releaseFailure(tx, userId, plugin.accountId, plugin.release);
        if (reason) return this.failed(tx, row, { reason, passing: false }, at, nextCheckAt);
      }
      const first = row.watchText === null;
      let events: string[] = [];
      let watchText = look?.text ?? null;
      if (look && row.watch && !first) {
        const change = changeOf(row.watch, { text: row.watchText ?? '', says: !!row.watchState?.says }, look);
        if (change) events = [change];
      }
      let ignored = 0;
      if (items) {
        const now = newItems(items, row.watchText, (item) => matchesFilter(row.hookFilter, item, false, null));
        events = now.found;
        watchText = now.seen;
        ignored = now.ignored;
      }
      await tx
        .update(routines)
        .set({
          nextCheckAt,
          watchText,
          ...(ignored && { hookIgnored: sql`${routines.hookIgnored} + ${ignored}`, hookIgnoredAt: at }),
          watchState: {
            at: at.toISOString(),
            found: first ? 'first' : events.length ? 'changed' : 'same',
            says: !!look?.says,
            failures: 0,
            failingSince: null,
          },
        })
        .where(eq(routines.id, id));
      if (!events.length) return;
      // Their order is the list's: rows of one insert have the same time.
      const source = look ? 'page' : 'plugin';
      await tx
        .insert(routineEvents)
        .values(events.map((body, n) => ({ routineId: id, source, body, receivedAt: new Date(at.getTime() + n) })));
      await this.hooks.startNext(tx, client, row);
    });
    if (event) this.events.publish(event.userId, event.message);
  }

  // A failed check is never "no change". What passes by itself is told once, after a few in a row, and pauses the
  // routine after a day; anything else pauses it at once. One that waits for the person's sign-in or key (`told`) says
  // no more and goes on: it works again after that.
  private async failed(tx: Tx, row: Row, { reason, passing, told }: Problem, at: Date, nextCheckAt: Date, gap = false) {
    const failures = told ? 0 : (row.watchState?.failures ?? 0) + 1;
    const failingSince = told ? null : (row.watchState?.failingSince ?? at.toISOString());
    const paused = !passing || (failures >= TELL_AFTER && at.getTime() - Date.parse(failingSince ?? '') >= GIVE_UP_MS);
    if (paused && row.pluginCheck?.delivery) await dropWaiting(tx, row.id);
    await tx
      .update(routines)
      .set({
        nextCheckAt,
        watchState: {
          at: at.toISOString(),
          found: 'failed',
          gapAt: gap ? at.toISOString() : row.watchState?.gapAt,
          says: !!row.watchState?.says,
          failures,
          failingSince,
        },
        ...(paused && { enabled: false, autoPaused: true, causes: [reason], occurrenceId: randomUUID() }),
      })
      .where(eq(routines.id, row.id));
    if (!paused && failures !== TELL_AFTER) return;
    return { userId: row.userId, message: await this.tell(tx, row, reason, paused) };
  }

  private async tell(tx: Tx, row: Row, reason: RoutineFailure, paused: boolean) {
    const { timeZone } = await this.definitions.clock(tx, row);
    return deliver(tx, row, '', {
      kind: 'failure',
      assistantId: row.assistantId,
      routineId: row.id,
      name: row.name && !looksLikeSecret(row.name) ? row.name : null,
      timeZone,
      reason,
      paused,
    });
  }
}
