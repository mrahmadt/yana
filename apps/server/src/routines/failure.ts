import { randomUUID } from 'node:crypto';
import type { RoutineFailure } from '@app/contracts';
import { inArray, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { routineRuns, routines } from '../db/schema';
import { looksLikeSecret } from '../memory/secret-like';
import { deliver, dropWaiting } from './delivery';

type Tx = Pick<Db, 'insert' | 'select' | 'update' | 'delete'>;

// The AI service could not be reached, refused the sign-in or reported a usage limit. Such a run waits and tries again;
// these are the admin's to fix, not the routine's.
export const OUTAGE: ReadonlySet<RoutineFailure> = new Set(['offline', 'auth', 'limit']);
// Minutes before each further try while waiting; then every hour.
const WAIT_MINUTES = [5, 15, 30];
export const waitAfter = (attempt: number) => (WAIT_MINUTES[attempt] ?? 60) * 60_000;
// A run started by hand or by a service waits at most this long. A scheduled run waits until the next scheduled time.
export const LONGEST_WAIT = 24 * 3600_000;

// Ends the run that `current` selects as failed, in the caller's transaction, with one notice for each new cause.
// `counts` is false for a run that gave up waiting for the AI service: it does not move the routine toward the pause
// after three failures in a row.
export async function recordFailure(tx: Tx, current: SQL | undefined, reason: RoutineFailure, counts: boolean) {
  const target = tx.select({ id: routineRuns.routineId }).from(routineRuns).where(current);
  const [task] = await tx.select().from(routines).where(inArray(routines.id, target)).for('update');
  if (!task) return;
  const [won] = await tx
    .update(routineRuns)
    .set({ status: 'failed', failure: reason, finishedAt: sql`clock_timestamp()`, retryAt: null })
    .where(current)
    .returning({ timeZone: routineRuns.timeZone });
  if (!won) return;
  const failures = counts ? task.failures + 1 : task.failures;
  const paused =
    (reason === 'tool_identity' || (counts && failures >= 3)) &&
    task.enabled &&
    !task.done &&
    (!!task.date || task.webhook || !!task.nextCheckAt || !!task.placeEvent);
  if (paused) await dropWaiting(tx, task.id);
  await tx
    .update(routines)
    .set({
      failures,
      causes: [reason, ...task.causes.filter((c) => c !== reason)],
      ...(paused && { enabled: false, autoPaused: true, occurrenceId: randomUUID() }),
    })
    .where(inArray(routines.id, [task.id]));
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
}
