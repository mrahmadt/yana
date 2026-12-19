import { randomUUID } from 'node:crypto';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { ConflictException, Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { enqueueWork, WORK_FLOW, workflowState } from '../chat/durable';
import { ChatEvents } from '../chat/events';
import { type Db, schema } from '../db';
import { assistants, routineRuns, routines } from '../db/schema';
import { kindOf } from '../quiet-errors';
import { DB } from '../tokens';
import { deliver, trimHistory } from './delivery';
import { mine, missing, type RoutineOwner, RoutinesService } from './routines.service';
import { RoutineWork } from './work';

// Bind before DBOS launches. Only the run ID crosses the queue; a stopped or deleted run has no work.
let runner: ManualRuns;
DBOS.registerWorkflow(async (runId: string) => runner.execute(runId), { name: WORK_FLOW });
const active = (id: string) => and(eq(routineRuns.id, id), eq(routineRuns.status, 'running'));

@Injectable()
export class ManualRuns implements OnModuleDestroy {
  private readonly live = new Map<string, AbortController>();
  private readonly logger = new Logger('Routine work');
  private closing = false;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RoutinesService) private readonly definitions: RoutinesService,
    @Inject(RoutineWork) private readonly work: RoutineWork,
    @Inject(ChatEvents) private readonly events: ChatEvents,
  ) {
    runner = this;
  }

  onModuleDestroy() {
    this.closing = true;
  }

  // Use one PostgreSQL transaction for the run and its durable queue entry, as for joined replies.
  // A plain reminder needs no queue: deliver an extra copy without touching the scheduled occurrence.
  async start(owner: RoutineOwner, routineId: string) {
    const pool = (this.db as unknown as { $client: pg.Pool }).$client;
    const client = await pool.connect();
    try {
      await client.query('begin');
      const tx = drizzle(client, { schema });
      const [row] = await tx
        .select()
        .from(routines)
        .where(and(mine(owner), eq(routines.id, routineId)))
        .for('update');
      if (!row) throw missing();
      const { now, timeZone } = await this.definitions.clock(tx, owner);
      const [run] = await tx
        .insert(routineRuns)
        .values({
          id: randomUUID(),
          routineId,
          manual: true,
          dueAt: now,
          firedAt: now,
          timeZone,
          status: row.kind === 'work' ? 'running' : 'complete',
        })
        .onConflictDoNothing()
        .returning();
      if (!run) throw new ConflictException('This routine is already running.');
      if (row.kind === 'work') await enqueueWork(client, run.id);
      const event =
        row.kind === 'reminder'
          ? await deliver(tx, owner, row.message, { kind: 'reminder', dueAt: now.toISOString(), timeZone })
          : null;
      await trimHistory(tx, routineId);
      await client.query('commit');
      if (event) this.events.publish(owner.userId, event);
      return { id: run.id, status: run.status };
    } catch (error) {
      await client.query('rollback').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async stop(owner: RoutineOwner, routineId: string, runId: string) {
    const [found] = await this.db
      .select({ id: routineRuns.id })
      .from(routineRuns)
      .innerJoin(routines, eq(routines.id, routineRuns.routineId))
      .where(and(mine(owner), eq(routines.id, routineId), eq(routineRuns.id, runId)));
    if (!found) throw missing();
    // Commit first. If the process exits before cancellation, even a recovered workflow sees Stop.
    const [won] = await this.db
      .update(routineRuns)
      .set({ status: 'stopped' })
      .where(active(runId))
      .returning({ id: routineRuns.id });
    if (!won) throw new ConflictException('This run has already ended.');
    this.live.get(runId)?.abort();
    await DBOS.cancelWorkflow(runId).catch((error) => this.logger.warn(`Could not cancel routine: ${kindOf(error)}`));
  }

  // Deleting an assistant, space or person cascades to its run rows. Stop outstanding calls too,
  // before a tool result can start another paid turn with the deleted person's context.
  async abortDeleted() {
    const ids = [...this.live.keys()];
    if (!ids.length) return;
    const rows = await this.db.select({ id: routineRuns.id }).from(routineRuns).where(inArray(routineRuns.id, ids));
    const kept = new Set(rows.map((row) => row.id));
    for (const id of ids) if (!kept.has(id)) this.live.get(id)?.abort();
  }

  async execute(runId: string): Promise<void> {
    const controller = new AbortController();
    this.live.set(runId, controller);
    try {
      // Read ownership and state afresh, outside any replayed step. This also covers Stop before dequeue.
      const [current] = await this.db
        .select({ task: routines, run: routineRuns })
        .from(routineRuns)
        .innerJoin(routines, eq(routines.id, routineRuns.routineId))
        .innerJoin(assistants, and(eq(assistants.id, routines.assistantId), eq(assistants.userId, routines.userId)))
        .where(and(active(runId), eq(routines.kind, 'work')));
      if (!current || controller.signal.aborted) return;
      const { task, run } = current;
      const result = await this.work.perform(task, runId, run.firedAt, run.timeZone, controller.signal);
      if (this.closing) return new Promise<never>(() => {});
      const event = await this.db.transaction(async (tx) => {
        const [won] = await tx
          .update(routineRuns)
          .set({ status: 'complete' })
          .where(active(runId))
          .returning({ id: routineRuns.id });
        if (!won) return;
        return deliver(
          tx,
          task,
          result.text,
          { kind: 'work', name: task.name, timeZone: run.timeZone },
          result.sources,
        );
      });
      if (event) this.events.publish(task.userId, event);
    } catch (error) {
      if (this.closing) return new Promise<never>(() => {});
      if (controller.signal.aborted) return;
      this.logger.warn(`Run failed: ${kindOf(error)}`);
      await this.db
        .update(routineRuns)
        .set({ status: 'failed' })
        .where(active(runId))
        .catch(() => {
          throw new Error('Could not finish routine');
        });
    } finally {
      this.live.delete(runId);
    }
  }

  // A failed or exhausted workflow cannot strand the controls on Running. Keep accepted queued work.
  async sweep() {
    const pending = await this.db
      .select({ id: routineRuns.id })
      .from(routineRuns)
      .where(eq(routineRuns.status, 'running'));
    for (const { id } of pending) {
      if (this.live.has(id)) continue;
      const state = await workflowState(id);
      if (state !== 'PENDING' && state !== 'ENQUEUED')
        await this.db.update(routineRuns).set({ status: 'failed' }).where(active(id));
    }
    const ended = await DBOS.listWorkflows({
      workflowName: WORK_FLOW,
      status: ['SUCCESS', 'ERROR', 'CANCELLED', 'MAX_RECOVERY_ATTEMPTS_EXCEEDED'],
      limit: 200,
    });
    if (ended.length) await DBOS.deleteWorkflows(ended.map((row) => row.workflowID));
  }
}
