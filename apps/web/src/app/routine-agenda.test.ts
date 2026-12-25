import type { Routine } from '@app/contracts';
import { describe, expect, it } from 'vitest';
import { agenda } from './routine-agenda';

const reminder = (id: string, date: string, time = '09:00', over: object = {}) =>
  ({
    id,
    name: id,
    message: id,
    date,
    time,
    repeat: null,
    start: null,
    enabled: true,
    done: false,
    ...over,
  }) as Routine;
const work = (id: string, over: object = {}) =>
  ({
    id,
    kind: 'work',
    name: id,
    message: id,
    schedule: null,
    running: null,
    retryAt: null,
    failure: null,
    enabled: true,
    ...over,
  }) as Routine;
const shown = (rows: Routine[]) =>
  agenda(rows, '2026-12-30').map((group) => [group.id, group.rows.map((row) => row.id).join()]);

describe('the order of the Routines page', () => {
  it('goes by the day and time that each comes next', () => {
    expect(
      shown([
        reminder('later', '2027-01-08'),
        reminder('sunday', '2027-01-03'),
        reminder('evening', '2026-12-31', '19:00'),
        reminder('morning', '2026-12-31', '07:00'),
        reminder('today', '2026-12-30', '23:00'),
      ]),
    ).toEqual([
      ['today', 'today'],
      ['tomorrow', 'morning,evening'],
      ['2027-01-03', 'sunday'],
      ['later', 'later'],
    ]);
  });

  it('counts a late one as today', () => {
    expect(shown([reminder('late', '2026-12-28')])).toEqual([['today', 'late']]);
  });

  it('puts what needs the person and what runs first, and what has no day last', () => {
    expect(
      shown([
        reminder('ended', '2026-12-01', '09:00', { done: true }),
        reminder('paused', '2026-12-31', '09:00', { enabled: false }),
        work('manual'),
        work('hook off', { webhook: true, enabled: false }),
        work('page off', { watch: { url: 'https://a.example/' }, enabled: false }),
        work('plugin off', { check: { plugin: 'Mail' }, enabled: false }),
        reminder('next', '2026-12-31'),
        work('running', { running: 'run' }),
        work('failed', { failure: 'offline' }),
        work('waiting', { running: 'run', retryAt: '2026-12-30T10:00:00Z' }),
      ]),
    ).toEqual([
      ['attention', 'failed,waiting'],
      ['running', 'running'],
      ['tomorrow', 'next'],
      ['asked', 'manual'],
      ['paused', 'hook off,page off,plugin off,paused'],
      ['ended', 'ended'],
    ]);
  });
});
