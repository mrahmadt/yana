import type { UpdateRun, UpdatesView } from '@app/contracts';

// What the page shows right after Install: the earlier update's result is over.
export const started = (view: UpdatesView | undefined, version: string): UpdatesView | undefined =>
  view && { ...view, run: { state: 'running', version } };

// Whether the last update stopped before its end. Only its own updater can go on with it, on the server machine.
export const isOpen = (run: UpdateRun | null) =>
  run?.state === 'stopped' || (run?.state === 'ended' && run.result === 'failed');

// The version whose update the page follows, and whether the page must load the new version's files.
// While Yana is off, `run` is still the last one that it told.
export function follow(following: string | null, run: UpdateRun | null): { following: string | null; reload: boolean } {
  if (run?.state === 'running') return { following: run.version, reload: false };
  if (!following || !run || run.state === 'unknown') return { following, reload: false };
  return { following: null, reload: run.state === 'ended' && run.result === 'updated' };
}
