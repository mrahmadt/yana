import { randomUUID } from 'node:crypto';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { and, eq, gt, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { enqueueWork } from '../chat/durable';
import { ChatEvents } from '../chat/events';
import type { Db } from '../db';
import { assistants, routineRuns, routines, serverSettings, spaces, user } from '../db/schema';
import { IdeaRounds } from '../ideas/rounds';
import { AssistantReviews } from '../plugins/review';
import { kindOf, noteError } from '../quiet-errors';
import { DB } from '../tokens';
import { VaultReminders } from '../vault/reminders';
import { dueInstant } from './clock';
import { deliver, trimHistory } from './delivery';
import { recordFailure } from './failure';
import { RoutineHooks } from './hooks';
import { PageWatches } from './page-watches';
import { ManualRuns } from './run';
import { runTransaction } from './run-transaction';
import { schedule } from './schedule';
import { ReminderSnooze } from './snooze';

// Like the reply runner, bind before DBOS recovers work at server startup. The workflow stores only an ID.
let runner: RoutineScheduler;
const scheduled = DBOS.registerWorkflow(
  async (occurrence: string) => {
    await DBOS.runStep(() => runner.fire(occurrence), { name: 'fire' });
  },
  { name: 'routine' },
);

const zone = sql<string>`coalesce(${spaces.timeZone}, ${user.timeZone}, ${serverSettings.timeZone})`;
async function dueRows(db: Pick<Db, 'select'>, occurrence?: string) {
  const rows = await db
    .select({ occurrence: routines.occurrenceId, timeZone: zone, date: routines.date, time: routines.time })
    .from(routines)
    .innerJoin(assistants, and(eq(assistants.id, routines.assistantId), eq(assistants.userId, routines.userId)))
    .innerJoin(spaces, eq(spaces.id, assistants.spaceId))
    .innerJoin(user, eq(user.id, routines.userId))
    .innerJoin(serverSettings, eq(serverSettings.id, 1))
    .where(
      and(
        eq(routines.enabled, true),
        eq(routines.done, false),
        eq(assistants.routinesPaused, false),
        sql`${routines.date} <= to_char(statement_timestamp() at time zone 'UTC' + interval '1 day', 'YYYY-MM-DD')`,
        occurrence ? eq(routines.occurrenceId, occurrence) : undefined,
      ),
    );
  const now = Date.now();
  return rows
    .flatMap((row) => {
      try {
        if (!row.date || !row.time) return [];
        const dueAt = dueInstant(row.date, row.time, row.timeZone);
        return dueAt.getTime() <= now ? [{ ...row, dueAt }] : [];
      } catch {
        // A zone no longer supported after an update cannot block the other spaces.
        return [];
      }
    })
    .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());
}

@Injectable()
export class RoutineScheduler implements OnModuleDestroy {
  private readonly logger = new Logger('Routines');
  private timer?: NodeJS.Timeout;
  private checking?: Promise<void>;
  private closing = false;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ChatEvents) private readonly events: ChatEvents,
    @Inject(ManualRuns) private readonly manual: ManualRuns,
    @Inject(RoutineHooks) private readonly hooks: RoutineHooks,
    @Inject(ReminderSnooze) private readonly snooze: ReminderSnooze,
    @Inject(VaultReminders) private readonly vaultReminders: VaultReminders,
    @Inject(PageWatches) private readonly pages: PageWatches,
    @Inject(AssistantReviews) private readonly reviews: AssistantReviews,
    @Inject(IdeaRounds) private readonly ideas: IdeaRounds,
  ) {
    runner = this;
  }

  start() {
    this.timer = setInterval(() => void this.check(), 10_000);
    this.timer.unref();
    return this.check();
  }

  async onModuleDestroy() {
    this.closing = true;
    clearInterval(this.timer);
    await this.checking;
  }

  check(): Promise<void> {
    if (this.closing) return Promise.resolve();
    this.checking ??= this.scan()
      .catch((error) => this.logger.warn(`Timer check failed: ${noteError('routines', error)}`))
      .finally(() => {
        this.checking = undefined;
      });
    return this.checking;
  }

  private async scan() {
    // Not waited for: a slow page never delays a reminder.
    void this.pages.sweep();
    // Nor a review, which waits for a model.
    void this.reviews.sweep();
    // Nor the ideas of the people whose round is due.
    void this.ideas.sweep();
    const rows = await dueRows(this.db);
    for (const { occurrence } of rows) {
      if (this.closing) return;
      try {
        // A zone change can move the time back into the future. A later scan must be free to try it again.
        const handle = await DBOS.startWorkflow(scheduled)(occurrence);
        await handle.getResult();
      } catch (error) {
        this.logger.warn(`Could not run routine: ${noteError('routines', error)}`);
      }
    }
    const ended = await DBOS.listWorkflows({
      workflowName: 'routine',
      status: ['SUCCESS', 'ERROR', 'CANCELLED', 'MAX_RECOVERY_ATTEMPTS_EXCEEDED'],
      limit: 200,
    });
    if (ended.length) await DBOS.deleteWorkflows(ended.map((row) => row.workflowID));
    await this.manual.sweep();
    await this.hooks.sweep();
    await this.snooze.sweep();
    await this.vaultReminders.sweep();
  }

  async fire(occurrence: string): Promise<void> {
    try {
      const delivery = await this.record(occurrence);
      if (delivery) this.events.publish(delivery.userId, delivery.event);
    } catch (error) {
      const kind = kindOf(error);
      if (kind === '55P03') return; // Busy row: another scan will pick it up.
      // The original error may include SQL parameters. Keep it out of the saved step and logs.
      throw new Error(`Could not fire routine: ${kind}`);
    }
  }

  private async record(occurrence: string) {
    return runTransaction(this.db, async (tx, client) => {
      await tx.execute(sql`set local lock_timeout = '1s'`);
      const [row] = await tx.select().from(routines).where(eq(routines.occurrenceId, occurrence)).for('update');
      if (!row?.enabled || !row.date || !row.time) return;
      const [current] = await dueRows(tx, occurrence);
      if (!current) return;
      const repeat =
        row.repeat && row.start
          ? schedule(row.start, row.repeat, current.timeZone, new Date(), { date: row.date, time: row.time })
          : null;
      // A zone change can move this slot into a clock gap outside the window.
      const next = repeat?.next[0];
      if (next && !repeat?.dueAt) {
        await tx
          .update(routines)
          .set({ date: next.date, time: next.time, occurrenceId: randomUUID() })
          .where(eq(routines.id, row.id));
        return;
      }
      const dueAt = repeat?.dueAt ?? current.dueAt;
      // A previous run may already have finished between this due minute and the scan. A run that waits for the AI
      // service is no overlap: this run takes its place.
      const [overlap] =
        row.kind === 'work'
          ? await tx
              .select({ id: routineRuns.id })
              .from(routineRuns)
              .where(
                and(
                  eq(routineRuns.routineId, row.id),
                  or(
                    and(eq(routineRuns.status, 'running'), isNull(routineRuns.retryAt)),
                    and(lte(routineRuns.firedAt, dueAt), gt(routineRuns.finishedAt, dueAt)),
                  ),
                ),
              )
              .limit(1)
          : [];
      let gaveUp: Awaited<ReturnType<typeof recordFailure>>;
      if (row.kind === 'work' && !overlap) {
        const waiting = and(
          eq(routineRuns.routineId, row.id),
          eq(routineRuns.status, 'running'),
          isNotNull(routineRuns.retryAt),
        );
        const [old] = await tx.select({ failure: routineRuns.failure }).from(routineRuns).where(waiting);
        if (old) gaveUp = await recordFailure(tx, waiting, old.failure ?? 'offline', false);
      }
      const [run] = await tx
        .insert(routineRuns)
        .values({
          id: occurrence,
          routineId: row.id,
          dueAt,
          status: row.kind === 'reminder' ? 'complete' : overlap ? 'skipped' : 'running',
          missed: repeat?.missed ?? 0,
          firedAt: sql`clock_timestamp()`,
          timeZone: current.timeZone,
        })
        .onConflictDoNothing()
        .returning();
      if (!run) return;
      await tx
        .update(routines)
        .set(next ? { date: next.date, time: next.time, occurrenceId: randomUUID() } : { enabled: false, done: true })
        .where(eq(routines.id, row.id));
      await trimHistory(tx, row.id);
      if (row.kind === 'work') {
        if (run.status === 'running') await enqueueWork(client, run.id);
        return gaveUp?.event && gaveUp.userId ? { userId: gaveUp.userId, event: gaveUp.event } : undefined;
      }
      const event = await deliver(tx, row, row.message, {
        kind: 'reminder',
        dueAt: run.dueAt.toISOString(),
        timeZone: run.timeZone,
        ...(row.openWorkId && { openWorkId: row.openWorkId }),
      });
      return { userId: row.userId, event };
    });
  }
}
