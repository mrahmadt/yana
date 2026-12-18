import { DBOS } from '@dbos-inc/dbos-sdk';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { assistants, routineRuns, routines, serverSettings, spaces, user } from '../db/schema';
import { kindOf } from '../quiet-errors';
import { DB } from '../tokens';

// Like the reply runner, bind before DBOS recovers work at server startup. The workflow stores only an ID.
let runner: RoutineScheduler;
const scheduled = DBOS.registerWorkflow(
  async (occurrence: string) => {
    await DBOS.runStep(() => runner.fire(occurrence), { name: 'fire' });
  },
  { name: 'routine' },
);

const zone = sql<string>`coalesce(${spaces.timeZone}, ${user.timeZone}, ${serverSettings.timeZone})`;
const due = sql<string>`(${routines.date}::date + ${routines.time}::time) at time zone ${zone}`;

function dueRows(db: Pick<Db, 'select'>, occurrence?: string) {
  return db
    .select({ occurrence: routines.occurrenceId, timeZone: zone, dueAt: due })
    .from(routines)
    .innerJoin(assistants, and(eq(assistants.id, routines.assistantId), eq(assistants.userId, routines.userId)))
    .innerJoin(spaces, eq(spaces.id, assistants.spaceId))
    .innerJoin(user, eq(user.id, routines.userId))
    .innerJoin(serverSettings, eq(serverSettings.id, 1))
    .where(
      and(
        eq(routines.enabled, true),
        sql`${due} <= statement_timestamp()`,
        occurrence ? eq(routines.occurrenceId, occurrence) : undefined,
      ),
    )
    .orderBy(due);
}

@Injectable()
export class RoutineScheduler implements OnModuleDestroy {
  private readonly logger = new Logger('Routines');
  private timer?: NodeJS.Timeout;
  private checking?: Promise<void>;
  private closing = false;

  constructor(@Inject(DB) private readonly db: Db) {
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
      .catch((error) => this.logger.warn(`Timer check failed: ${kindOf(error)}`))
      .finally(() => {
        this.checking = undefined;
      });
    return this.checking;
  }

  private async scan() {
    const rows = await dueRows(this.db);
    for (const { occurrence } of rows) {
      if (this.closing) return;
      try {
        // A zone change can move the time back into the future. A later scan must be free to try it again.
        const handle = await DBOS.startWorkflow(scheduled)(occurrence);
        await handle.getResult();
      } catch (error) {
        this.logger.warn(`Could not run reminder: ${kindOf(error)}`);
      }
    }
    const ended = await DBOS.listWorkflows({
      workflowName: 'routine',
      status: ['SUCCESS', 'ERROR', 'CANCELLED', 'MAX_RECOVERY_ATTEMPTS_EXCEEDED'],
      limit: 200,
    });
    if (ended.length) await DBOS.deleteWorkflows(ended.map((row) => row.workflowID));
  }

  async fire(occurrence: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(routines).where(eq(routines.occurrenceId, occurrence)).for('update');
      if (!row?.enabled) return;
      const [current] = await dueRows(tx, occurrence);
      if (!current) return;
      const [run] = await tx
        .insert(routineRuns)
        .values({
          id: occurrence,
          routineId: row.id,
          dueAt: new Date(current.dueAt),
          firedAt: sql`clock_timestamp()`,
          timeZone: current.timeZone,
        })
        .onConflictDoNothing()
        .returning();
      if (!run) return;
      await tx.update(routines).set({ enabled: false, done: true }).where(eq(routines.id, row.id));
      const older = tx
        .select({ id: routineRuns.id })
        .from(routineRuns)
        .where(eq(routineRuns.routineId, row.id))
        .orderBy(desc(routineRuns.firedAt))
        .offset(20);
      await tx.delete(routineRuns).where(inArray(routineRuns.id, older));
    });
  }
}
