import { randomUUID } from 'node:crypto';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { enqueueWork, WORK_FLOW, workflowState, workWorkflowId } from '../chat/durable';
import { ChatEvents } from '../chat/events';
import { ComputerJobs } from '../computers/jobs';
import type { Db } from '../db';
import { aiUsage, assistants, routineRuns, routines } from '../db/schema';
import { ConflictException } from '../errors';
import { noteError } from '../quiet-errors';
import { DB } from '../tokens';
import { RoutineAsks } from './asks';
import { dueInstant } from './clock';
import { deliver, dropWaiting, trimHistory } from './delivery';
import { LONGEST_WAIT, OUTAGE, recordFailure, waitAfter } from './failure';
import { RoutineHooks } from './hooks';
import { mine, missing, type RoutineOwner, RoutinesService } from './routines.service';
import { runTransaction } from './run-transaction';
import { RoutineWork, WorkFailure } from './work';

// Bind before DBOS launches. Work queued before retries were added has only a run ID.
let runner: ManualRuns;
// Work queued before waiting was added passes a boolean for its second try.
DBOS.registerWorkflow(
  async (runId: string, attempt?: number | boolean) => runner.execute(runId, Number(attempt ?? 0)),
  { name: WORK_FLOW },
);
const active = (id: string) => and(eq(routineRuns.id, id), eq(routineRuns.status, 'running'));
const attemptOf = (id: string, attempt: number) =>
  and(active(id), eq(routineRuns.attempts, attempt), isNull(routineRuns.retryAt));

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
    @Inject(RoutineAsks) private readonly asks: RoutineAsks,
    @Inject(ComputerJobs) private readonly jobs: ComputerJobs,
  ) {
    runner = this;
  }

  onModuleDestroy() {
    this.closing = true;
  }

  // Use one PostgreSQL transaction for the run and its durable queue entry, as for joined replies.
  // A plain reminder needs no queue: deliver an extra copy without touching the scheduled occurrence.
  async start(owner: RoutineOwner, routineId: string, watch?: { requestId: string; check(tx: Db): Promise<void> }) {
    const { run, event } = await runTransaction(this.db, async (tx, client) => {
      const [row] = await tx
        .select()
        .from(routines)
        .where(and(mine(owner), eq(routines.id, routineId)))
        .for('update');
      if (!row) throw missing();
      if (watch) {
        // The routine lock serializes taps. Recheck access even for a repeat, before counting a new start.
        await watch.check(tx);
        const [previous] = await tx
          .select({ id: routineRuns.id, status: routineRuns.status })
          .from(routineRuns)
          .where(and(eq(routineRuns.routineId, routineId), eq(routineRuns.watchRequest, watch.requestId)));
        if (previous) return { run: previous, event: null };
      }
      await this.hooks.checkManual(tx, row);
      const { now, timeZone } = await this.definitions.clock(tx, owner);
      const [run] = await tx
        .insert(routineRuns)
        .values({
          id: randomUUID(),
          routineId,
          watchRequest: watch?.requestId,
          manual: true,
          dueAt: now,
          firedAt: now,
          timeZone,
          status: row.kind === 'work' ? 'running' : 'complete',
        })
        .onConflictDoNothing()
        .returning();
      if (!run) throw new ConflictException('routines.running');
      if (row.kind === 'work') await enqueueWork(client, run.id);
      const event =
        row.kind === 'reminder'
          ? await deliver(tx, row, row.message, { kind: 'reminder', dueAt: now.toISOString(), timeZone })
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
      .set({ status: 'stopped', finishedAt: sql`clock_timestamp()`, retryAt: null, failure: null })
      .where(active(runId))
      .returning({ attempts: routineRuns.attempts });
    if (!won) throw new ConflictException('routines.runEnded');
    const workflowId = workWorkflowId(runId, won.attempts);
    this.live.get(workflowId)?.controller.abort();
    await DBOS.cancelWorkflow(workflowId).catch((error) =>
      this.logger.warn(`Could not cancel routine: ${noteError('routines', error)}`),
    );
    await this.asks.close(runId);
    await this.jobs.stopLeft();
    await this.startNext(routineId);
  }

  // Requests that came during a run go to the next one. Inside a run's workflow the queue entry must be written by a
  // step. The timer tries again if this fails.
  private async startNext(routineId: string) {
    await DBOS.runStep(
      () =>
        this.hooks
          .next(routineId)
          .catch((error) => this.logger.warn(`Could not start routine: ${noteError('routines', error)}`)),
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

  async execute(runId: string, attempt = 0): Promise<void> {
    const controller = new AbortController();
    const workflowId = workWorkflowId(runId, attempt);
    this.live.set(workflowId, { runId, controller });
    try {
      // Read ownership and state afresh, outside any replayed step. This also covers Stop before dequeue.
      const [run] = await this.db
        .update(routineRuns)
        .set({ startedAt: sql`coalesce(${routineRuns.startedAt},clock_timestamp())` })
        .where(attemptOf(runId, attempt))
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
      const dueAt = run.manual || task.webhook || task.nextCheckAt || task.placeEvent ? undefined : run.dueAt;
      const result = await this.work.perform(
        task,
        runId,
        // The retry checkpoints its own clock. Keep the first start for History and the late label.
        attempt ? new Date() : startedAt,
        run.timeZone,
        controller.signal,
        dueAt,
        workflowId,
        run.manual,
      );
      if (this.closing) return new Promise<never>(() => {});
      const event = await this.db.transaction(async (tx) => {
        if (result.end || task.failures)
          await tx.select({ id: routines.id }).from(routines).where(eq(routines.id, task.id)).for('update');
        const [won] = await tx
          .update(routineRuns)
          .set({ status: result.quiet ? 'quiet' : 'complete', finishedAt: sql`clock_timestamp()` })
          .where(attemptOf(runId, attempt))
          .returning({ id: routineRuns.id });
        if (!won) return;
        if (result.end && task.pluginCheck?.delivery) await dropWaiting(tx, task.id);
        if (result.end || task.failures)
          await tx
            .update(routines)
            .set({
              failures: 0,
              causes: [],
              // One that checks a page or a plugin only stops: switching it on starts it again.
              ...(result.end && { done: !task.nextCheckAt, enabled: false, occurrenceId: randomUUID() }),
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
          result.tools,
        );
      });
      await this.asks.close(runId);
      if (event) this.events.publish(task.userId, event);
      if (task.webhook || task.pluginCheck?.delivery) await this.startNext(task.id);
    } catch (error) {
      if (this.closing) return new Promise<never>(() => {});
      if (controller.signal.aborted) return;
      const problem = error instanceof WorkFailure ? error : new WorkFailure('interrupted');
      this.logger.warn(`Run failed: ${problem.reason}`);
      await this.fail(runId, attempt, problem).catch(() => {
        throw new Error('Could not finish routine');
      });
    } finally {
      if (this.live.get(workflowId)?.controller === controller) this.live.delete(workflowId);
    }
  }

  // The active attempt owns both the failure count and the notice. Stop, a late first workflow
  // and a second sweep cannot report the same failure or pause a different schedule.
  private async fail(id: string, attempt: number, problem: WorkFailure) {
    const delivery = await this.db.transaction(async (tx) => {
      const current = attemptOf(id, attempt);
      // A connection problem before the AI answered: wait and try again. Not after a partial answer or a tool.
      const outage = OUTAGE.has(problem.reason) && (problem.reason !== 'offline' || problem.retry);
      if (!outage) return recordFailure(tx, current, problem.reason, true);
      // Even an initial memory lookup can have used the person's AI connection; such a run is not repeated.
      const [billed] = await tx
        .select({ id: aiUsage.routineRunId })
        .from(aiUsage)
        .where(eq(aiUsage.routineRunId, id))
        .limit(1);
      if (billed) return recordFailure(tx, current, problem.reason, true);
      const [state] = await tx
        .select({
          firedAt: routineRuns.firedAt,
          manual: routineRuns.manual,
          timeZone: routineRuns.timeZone,
          webhook: routines.webhook,
          enabled: routines.enabled,
          done: routines.done,
          date: routines.date,
          time: routines.time,
        })
        .from(routineRuns)
        .innerJoin(routines, eq(routines.id, routineRuns.routineId))
        .where(current);
      if (!state) return;
      // A scheduled run waits until the routine's next time, when the next run takes over; any other at most a day.
      const scheduled = !state.manual && !state.webhook && state.enabled && !state.done && state.date && state.time;
      const deadline = scheduled
        ? dueInstant(state.date as string, state.time as string, state.timeZone).getTime()
        : state.firedAt.getTime() + LONGEST_WAIT;
      const next = Date.now() + waitAfter(attempt);
      if (next >= deadline) return recordFailure(tx, current, problem.reason, false);
      await tx
        .update(routineRuns)
        .set({ retryAt: new Date(next), failure: problem.reason })
        .where(current);
    });
    if (delivery) await this.asks.close(id);
    if (delivery?.event && delivery.userId) this.events.publish(delivery.userId, delivery.event);
    if (delivery) await this.startNext(delivery.routineId);
  }

  // The timer claims a due try and enqueues its workflow in one transaction.
  private async retry(id: string) {
    await runTransaction(this.db, async (tx, client) => {
      const [won] = await tx
        .update(routineRuns)
        .set({ retryAt: null, retried: true, failure: null, attempts: sql`${routineRuns.attempts} + 1` })
        .where(and(active(id), sql`${routineRuns.retryAt} <= clock_timestamp()`))
        .returning({ attempts: routineRuns.attempts });
      if (won) await enqueueWork(client, id, won.attempts);
    });
  }

  // An AI connection or the default models were saved: waiting runs try again now rather than at their next time.
  async retryWaiting() {
    const waiting = await this.db
      .update(routineRuns)
      .set({ retryAt: sql`clock_timestamp()` })
      .where(and(eq(routineRuns.status, 'running'), isNotNull(routineRuns.retryAt)))
      .returning({ id: routineRuns.id });
    for (const { id } of waiting) await this.retry(id);
  }

  // A failed or exhausted workflow cannot strand the controls on Running. Keep accepted queued work.
  async sweep() {
    const pending = await this.db
      .select({ id: routineRuns.id, retryAt: routineRuns.retryAt, attempts: routineRuns.attempts })
      .from(routineRuns)
      .where(eq(routineRuns.status, 'running'));
    // Revocation can stop a run in another transaction while it waits for
    // approval. Abort live work and retire its approval just as Stop does.
    const activeIds = new Set(pending.map((run) => run.id));
    for (const [workflowId, call] of this.live) {
      if (activeIds.has(call.runId) || call.controller.signal.aborted) continue;
      const [stopped] = await this.db
        .select({ id: routineRuns.id })
        .from(routineRuns)
        .where(and(eq(routineRuns.id, call.runId), eq(routineRuns.status, 'stopped')));
      if (!stopped) continue;
      call.controller.abort();
      await DBOS.cancelWorkflow(workflowId).catch((error) =>
        this.logger.warn(`Could not cancel routine: ${noteError('routines', error)}`),
      );
      await this.asks.close(call.runId);
    }
    for (const { id, retryAt, attempts } of pending) {
      if (retryAt) {
        if (retryAt.getTime() <= Date.now()) await this.retry(id);
        continue;
      }
      const workflowId = workWorkflowId(id, attempts);
      if (this.live.has(workflowId)) continue;
      const state = await workflowState(workflowId);
      if (state !== 'PENDING' && state !== 'ENQUEUED') await this.fail(id, attempts, new WorkFailure('interrupted'));
    }
    await this.jobs.stopLeft();
    const ended = await DBOS.listWorkflows({
      workflowName: WORK_FLOW,
      status: ['SUCCESS', 'ERROR', 'CANCELLED', 'MAX_RECOVERY_ATTEMPTS_EXCEEDED'],
      limit: 200,
    });
    if (ended.length) await DBOS.deleteWorkflows(ended.map((row) => row.workflowID));
  }
}
