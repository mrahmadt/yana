import { randomUUID } from 'node:crypto';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { ConflictException, Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { enqueueWork, WORK_FLOW, workflowState, workWorkflowId } from '../chat/durable';
import { ChatEvents } from '../chat/events';
import type { Db } from '../db';
import { aiUsage, assistants, routineRuns, routines } from '../db/schema';
import { looksLikeSecret } from '../memory/secret-like';
import { kindOf } from '../quiet-errors';
import { DB } from '../tokens';
import { deliver, dropWaiting, trimHistory } from './delivery';
import { RoutineHooks } from './hooks';
import { mine, missing, type RoutineOwner, RoutinesService } from './routines.service';
import { runTransaction } from './run-transaction';
import { RoutineWork, WorkFailure } from './work';

// Bind before DBOS launches. Work queued before retries were added has only a run ID.
let runner: ManualRuns;
DBOS.registerWorkflow(async (runId: string, retried?: boolean) => runner.execute(runId, retried), { name: WORK_FLOW });
const active = (id: string) => and(eq(routineRuns.id, id), eq(routineRuns.status, 'running'));
const attempt = (id: string, retried: boolean) =>
  and(active(id), eq(routineRuns.retried, retried), isNull(routineRuns.retryAt));

@Injectable()
export class ManualRuns implements OnModuleDestroy {
  private readonly live = new Map<string, { runId: string; controller: AbortController }>();
  private readonly logger = new Logger('Routine work');
  private closing = false;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RoutinesService) private readonly definitions: RoutinesService,
    @Inject(RoutineWork) private readonly work: RoutineWork,
    @Inject(ChatEvents) private readonly events: ChatEvents,
    @Inject(RoutineHooks) private readonly hooks: RoutineHooks,
  ) {
    runner = this;
  }

  onModuleDestroy() {
    this.closing = true;
  }

  // Use one PostgreSQL transaction for the run and its durable queue entry, as for joined replies.
  // A plain reminder needs no queue: deliver an extra copy without touching the scheduled occurrence.
  async start(owner: RoutineOwner, routineId: string) {
    const { run, event } = await runTransaction(this.db, async (tx, client) => {
      const [row] = await tx
        .select()
        .from(routines)
        .where(and(mine(owner), eq(routines.id, routineId)))
        .for('update');
      if (!row) throw missing();
      await this.hooks.checkManual(tx, row);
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
      return { run, event };
    });
    if (event) this.events.publish(owner.userId, event);
    return { id: run.id, status: run.status };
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
      .set({ status: 'stopped', finishedAt: sql`clock_timestamp()`, retryAt: null })
      .where(active(runId))
      .returning({ retried: routineRuns.retried });
    if (!won) throw new ConflictException('This run has already ended.');
    const workflowId = workWorkflowId(runId, won.retried);
    this.live.get(workflowId)?.controller.abort();
    await DBOS.cancelWorkflow(workflowId).catch((error) =>
      this.logger.warn(`Could not cancel routine: ${kindOf(error)}`),
    );
    await this.startNext(routineId);
  }

  // Requests that came during a run go to the next one. Inside a run's workflow the queue entry must be written by a
  // step. The timer tries again if this fails.
  private async startNext(routineId: string) {
    await DBOS.runStep(
      () => this.hooks.next(routineId).catch((error) => this.logger.warn(`Could not start routine: ${kindOf(error)}`)),
      { name: 'next' },
    );
  }

  // Deleting an assistant, space or person cascades to its run rows. Stop outstanding calls too,
  // before a tool result can start another paid turn with the deleted person's context.
  async abortDeleted() {
    const calls = [...this.live.values()];
    if (!calls.length) return;
    const ids = calls.map((c) => c.runId);
    const rows = await this.db.select({ id: routineRuns.id }).from(routineRuns).where(inArray(routineRuns.id, ids));
    const kept = new Set(rows.map((row) => row.id));
    for (const call of calls) if (!kept.has(call.runId)) call.controller.abort();
  }

  async execute(runId: string, retried = false): Promise<void> {
    const controller = new AbortController();
    const workflowId = workWorkflowId(runId, retried);
    this.live.set(workflowId, { runId, controller });
    try {
      // Read ownership and state afresh, outside any replayed step. This also covers Stop before dequeue.
      const [run] = await this.db
        .update(routineRuns)
        .set({ startedAt: sql`coalesce(${routineRuns.startedAt},clock_timestamp())` })
        .where(attempt(runId, retried))
        .returning();
      if (!run?.startedAt || controller.signal.aborted) return;
      const [current] = await this.db
        .select({ task: routines })
        .from(routines)
        .innerJoin(assistants, and(eq(assistants.id, routines.assistantId), eq(assistants.userId, routines.userId)))
        .where(and(eq(routines.id, run.routineId), eq(routines.kind, 'work')));
      if (!current || controller.signal.aborted) return;
      const { task } = current;
      const startedAt = run.startedAt;
      const dueAt = run.manual || task.webhook ? undefined : run.dueAt;
      const result = await this.work.perform(
        task,
        runId,
        // The retry checkpoints its own clock. Keep the first start for History and the late label.
        retried ? new Date() : startedAt,
        run.timeZone,
        controller.signal,
        dueAt,
        workflowId,
      );
      if (this.closing) return new Promise<never>(() => {});
      const event = await this.db.transaction(async (tx) => {
        if (result.end || task.failures)
          await tx.select({ id: routines.id }).from(routines).where(eq(routines.id, task.id)).for('update');
        const [won] = await tx
          .update(routineRuns)
          .set({ status: result.quiet ? 'quiet' : 'complete', finishedAt: sql`clock_timestamp()` })
          .where(attempt(runId, retried))
          .returning({ id: routineRuns.id });
        if (!won) return;
        if (result.end || task.failures)
          await tx
            .update(routines)
            .set({
              failures: 0,
              causes: [],
              ...(result.end && { done: true, enabled: false, occurrenceId: randomUUID() }),
            })
            .where(and(mine(task), eq(routines.id, task.id)));
        if (result.quiet) return;
        return deliver(
          tx,
          task,
          result.text,
          {
            kind: 'work',
            routineId: task.id,
            name: task.name,
            timeZone: run.timeZone,
            dueAt: dueAt?.toISOString(),
            startedAt: startedAt.toISOString(),
            ...(result.openWork && { openWork: true }),
          },
          result.sources,
        );
      });
      if (event) this.events.publish(task.userId, event);
      if (task.webhook) await this.startNext(task.id);
    } catch (error) {
      if (this.closing) return new Promise<never>(() => {});
      if (controller.signal.aborted) return;
      const problem = error instanceof WorkFailure ? error : new WorkFailure('interrupted');
      this.logger.warn(`Run failed: ${problem.reason}`);
      await this.fail(runId, retried, problem).catch(() => {
        throw new Error('Could not finish routine');
      });
    } finally {
      if (this.live.get(workflowId)?.controller === controller) this.live.delete(workflowId);
    }
  }

  // The active attempt owns both the failure count and the notice. Stop, a late first workflow
  // and a second sweep cannot report the same failure or pause a different schedule.
  private async fail(id: string, retried: boolean, problem: WorkFailure) {
    const delivery = await this.db.transaction(async (tx) => {
      const current = attempt(id, retried);
      if (problem.retry && !retried) {
        // Even an initial memory lookup can have used the person's AI connection.
        const [billed] = await tx
          .select({ id: aiUsage.routineRunId })
          .from(aiUsage)
          .where(eq(aiUsage.routineRunId, id))
          .limit(1);
        if (!billed) {
          await tx.update(routineRuns).set({ retryAt: sql`clock_timestamp()+interval '2 minutes'` }).where(current);
          return;
        }
      }
      const target = tx.select({ id: routineRuns.routineId }).from(routineRuns).where(current);
      const [task] = await tx.select().from(routines).where(inArray(routines.id, target)).for('update');
      if (!task) return;
      const { reason } = problem;
      const [won] = await tx
        .update(routineRuns)
        .set({ status: 'failed', failure: reason, finishedAt: sql`clock_timestamp()` })
        .where(current)
        .returning({ timeZone: routineRuns.timeZone });
      if (!won) return;
      const failures = task.failures + 1;
      const paused = failures >= 3 && task.enabled && !task.done && (!!task.date || task.webhook);
      if (paused) await dropWaiting(tx, task.id);
      await tx
        .update(routines)
        .set({
          failures,
          causes: [reason, ...task.causes.filter((c) => c !== reason)],
          ...(paused && { enabled: false, autoPaused: true, occurrenceId: randomUUID() }),
        })
        .where(eq(routines.id, task.id));
      if (!paused && task.causes.includes(reason)) return { routineId: task.id };
      const event = await deliver(tx, task, '', {
        kind: 'failure',
        assistantId: task.assistantId,
        routineId: task.id,
        name: task.name && !looksLikeSecret(task.name) ? task.name : null,
        timeZone: won.timeZone,
        reason,
        paused,
      });
      return { routineId: task.id, userId: task.userId, event };
    });
    if (delivery?.event && delivery.userId) this.events.publish(delivery.userId, delivery.event);
    if (delivery) await this.startNext(delivery.routineId);
  }

  // The timer claims a due retry and enqueues the alternate workflow in one transaction.
  private async retry(id: string) {
    await runTransaction(this.db, async (tx, client) => {
      const [won] = await tx
        .update(routineRuns)
        .set({ retryAt: null, retried: true })
        .where(and(active(id), eq(routineRuns.retried, false), sql`${routineRuns.retryAt} <= clock_timestamp()`))
        .returning({ id: routineRuns.id });
      if (won) await enqueueWork(client, id, true);
    });
  }

  // A failed or exhausted workflow cannot strand the controls on Running. Keep accepted queued work.
  async sweep() {
    const pending = await this.db
      .select({ id: routineRuns.id, retryAt: routineRuns.retryAt, retried: routineRuns.retried })
      .from(routineRuns)
      .where(eq(routineRuns.status, 'running'));
    for (const { id, retryAt, retried } of pending) {
      if (retryAt) {
        if (retryAt.getTime() <= Date.now()) await this.retry(id);
        continue;
      }
      const workflowId = workWorkflowId(id, retried);
      if (this.live.has(workflowId)) continue;
      const state = await workflowState(workflowId);
      if (state !== 'PENDING' && state !== 'ENQUEUED') await this.fail(id, retried, new WorkFailure('interrupted'));
    }
    const ended = await DBOS.listWorkflows({
      workflowName: WORK_FLOW,
      status: ['SUCCESS', 'ERROR', 'CANCELLED', 'MAX_RECOVERY_ATTEMPTS_EXCEEDED'],
      limit: 200,
    });
    if (ended.length) await DBOS.deleteWorkflows(ended.map((row) => row.workflowID));
  }
}
