import type { ActivityRun } from '@app/contracts';

// The problem that Activity names at its top, from runs with the newest first: the newest failed run of a routine that
// has not worked since, or else the newest failed one.
export function problemOf(runs: ActivityRun[]): { run: ActivityRun; worked: boolean } | null {
  const worked = new Set<string>();
  let past: ActivityRun | null = null;
  for (const run of runs) {
    if (run.status === 'complete' || run.status === 'quiet') worked.add(run.routineId);
    if (run.status !== 'failed') continue;
    if (!worked.has(run.routineId)) return { run, worked: false };
    past ??= run;
  }
  return past && { run: past, worked: true };
}
