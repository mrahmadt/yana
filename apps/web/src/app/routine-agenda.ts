import { needsAttention, type Routine, scheduleOf } from '@app/contracts';

// When the Routines page shows a routine: what needs the person first, what runs now, then by the day it comes next,
// and last what has no day of its own.
export type AgendaGroup = {
  id: string;
  kind: 'attention' | 'running' | 'today' | 'tomorrow' | 'day' | 'later' | 'asked' | 'paused' | 'ended';
  // The local day, for today, tomorrow and the days after it.
  date?: string;
  rows: Routine[];
};

const DAY = 86_400_000;
const dayAfter = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

// A task that waits needs attention too: for the person's answer, or for the AI service, which may need the admin.
export const urgent = (row: Routine) =>
  needsAttention(row) || (row.kind === 'work' && !!row.running && (!!row.retryAt || !!row.asks));

// `today`: the local date in the assistant's space, "2026-12-23".
export function agenda(routines: Routine[], today: string): AgendaGroup[] {
  const tomorrow = dayAfter(today, 1);
  const later = dayAfter(today, 7);
  const groupOf = (row: Routine): Omit<AgendaGroup, 'rows'> => {
    if (urgent(row)) return { id: 'attention', kind: 'attention' };
    if (row.kind === 'work' && row.running) return { id: 'running', kind: 'running' };
    const when = scheduleOf(row);
    if (!when) {
      const paused = row.kind === 'work' && (row.webhook || !!row.watch || !!row.check) && !row.enabled;
      return paused ? { id: 'paused', kind: 'paused' } : { id: 'asked', kind: 'asked' };
    }
    if (when.done) return { id: 'ended', kind: 'ended' };
    if (!when.enabled) return { id: 'paused', kind: 'paused' };
    // One that is late runs as soon as it can: today.
    if (when.date <= today) return { id: 'today', kind: 'today', date: today };
    if (when.date === tomorrow) return { id: 'tomorrow', kind: 'tomorrow', date: tomorrow };
    if (when.date < later) return { id: when.date, kind: 'day', date: when.date };
    return { id: 'later', kind: 'later' };
  };
  const order = (group: AgendaGroup) =>
    ['attention', 'running', 'today', 'tomorrow', 'day', 'later', 'asked', 'paused', 'ended'].indexOf(group.kind);
  const at = (row: Routine) => {
    const when = scheduleOf(row);
    return when ? `${when.date}T${when.time}` : '';
  };
  const groups = new Map<string, AgendaGroup>();
  for (const row of routines) {
    const found = groupOf(row);
    const group = groups.get(found.id) ?? { ...found, rows: [] };
    group.rows.push(row);
    groups.set(found.id, group);
  }
  for (const group of groups.values()) group.rows.sort((a, b) => at(a).localeCompare(at(b)));
  return [...groups.values()].sort((a, b) => order(a) - order(b) || (a.date ?? '').localeCompare(b.date ?? ''));
}
