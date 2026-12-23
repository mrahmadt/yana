import type { RoutineRun } from '@app/contracts';
import type { routineRuns } from '../db/schema';

// A run as History and Activity show it.
export const runView = (
  run: typeof routineRuns.$inferSelect,
  usage?: RoutineRun['usage'],
  asks?: boolean,
): RoutineRun => ({
  id: run.id,
  dueAt: run.dueAt.toISOString(),
  firedAt: run.firedAt.toISOString(),
  startedAt: run.startedAt?.toISOString(),
  finishedAt: run.finishedAt?.toISOString(),
  retryAt: run.retryAt?.toISOString() ?? null,
  retried: run.retried,
  failure: run.failure,
  timeZone: run.timeZone,
  missed: run.missed,
  manual: run.manual,
  events: run.events,
  status: run.status,
  ...(run.late && { late: true }),
  ...(asks && { asks: true }),
  usage,
});
