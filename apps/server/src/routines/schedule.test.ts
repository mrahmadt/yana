import type { Repeat } from '@app/contracts';
import { describe, expect, it } from 'vitest';
import { intervalStart, schedule } from './schedule';
import { type RoutineCommand, reminderWhen } from './tool';

const at = (date: string, time = '09:00') => ({ date, time });
const interval = { kind: 'interval', every: 30, unit: 'minutes' } as const;
const window = { ...interval, days: [1, 2, 3, 4, 5], until: '17:00' };
const next = (start: ReturnType<typeof at>, repeat: Repeat, now: string, zone = 'UTC') =>
  schedule(start, repeat, zone, new Date(now)).next.map((slot) => slot.at.toISOString().slice(0, 16));

describe('repeat schedules', () => {
  it('keeps the start of a weekday window when saved midmorning and over a weekend', () => {
    const start = at('2026-12-01');
    expect(next(start, window, '2026-12-18T10:07Z')).toEqual([
      '2026-12-18T10:30',
      '2026-12-18T11:00',
      '2026-12-18T11:30',
    ]);
    expect(next(start, window, '2026-12-18T16:01Z')).toEqual([
      '2026-12-18T16:30',
      '2026-12-21T09:00',
      '2026-12-21T09:30',
    ]);
    const caught = schedule(start, window, 'UTC', new Date('2026-12-21T09:07Z'), at('2026-12-18', '16:00'));
    expect(caught.missed).toBe(2);
    expect(caught.dueAt).toEqual(new Date('2026-12-21T09:00Z'));
    expect(caught.next[0]).toMatchObject(at('2026-12-21', '09:30'));
  });

  it('skips missing calendar days and includes only selected weekdays in the correct zone', () => {
    expect(next(at('2027-01-31'), { kind: 'monthly', day: 31 }, '2027-01-12T09:00Z')).toEqual([
      '2027-01-31T09:00',
      '2027-03-31T09:00',
      '2027-05-31T09:00',
    ]);
    expect(next(at('2026-12-17', '00:00'), { kind: 'weekly', days: [1, 5] }, '2026-12-17T00:00Z', '+0530')).toEqual([
      '2026-12-17T18:30',
      '2026-12-20T18:30',
      '2026-12-24T18:30',
    ]);
    expect(next(at('2026-12-18'), { kind: 'weekdays' }, '2026-12-18T09:00Z')[0]).toBe('2026-12-21T09:00');
  });

  it('catches up once on a long outage and never shifts the interval by the time it was late', () => {
    const start = at('2026-01-01');
    const five = { ...interval, every: 5 };
    const caught = schedule(start, five, 'UTC', new Date('2026-01-01T09:11:30Z'), start);
    expect(caught.missed).toBe(2);
    expect(caught.dueAt).toEqual(new Date('2026-01-01T09:10Z'));
    expect(caught.next[0]).toMatchObject(at('2026-01-01', '09:15'));
    expect(schedule(start, five, 'UTC', new Date('2027-01-01T09:00Z'), start).missed).toBe(105120);
    expect(next(start, { ...interval, every: 3, unit: 'days' }, '2026-01-07T09:03Z')[0]).toBe('2026-01-10T09:00');
    expect(next(at('2026-01-01', '23:55'), { ...interval, every: 7 }, '2026-01-02T00:04Z')[0]).toBe('2026-01-02T00:09');
  });

  it('shifts a skipped minute once, skips collisions, and uses the first of two repeated minutes', () => {
    const zone = 'America/New_York';
    expect(next(at('2026-03-07', '02:30'), { kind: 'daily' }, '2026-03-07T00:00Z', zone)).toEqual([
      '2026-03-07T07:30',
      '2026-03-08T07:30',
      '2026-03-09T06:30',
    ]);
    const gap = at('2026-03-08', '01:30');
    expect(next(gap, interval, '2026-03-08T06:30Z', zone)).toEqual([
      '2026-03-08T07:00',
      '2026-03-08T07:30',
      '2026-03-08T08:00',
    ]);
    expect(schedule(gap, interval, zone, new Date('2026-03-08T08:05Z'), gap).missed).toBe(3);
    const fall = at('2026-11-01', '01:30');
    expect(next(fall, { kind: 'daily' }, '2026-11-01T00:00Z', zone)[0]).toBe('2026-11-01T05:30');
    expect(next(fall, { kind: 'daily' }, '2026-11-01T06:15Z', zone)[0]).toBe('2026-11-02T06:30');
  });

  it('keeps interval starts on the same wall clock as subsequent times when clocks go back', () => {
    const zone = 'America/New_York';
    const rule = { ...interval, unit: 'hours' as const, every: 2 };
    const now = '2026-11-01T04:30Z';
    const first = intervalStart(new Date(now), rule, zone);
    expect(first).toMatchObject(at('2026-11-01', '02:30'));
    expect(next(first, rule, now, zone)[0]).toBe('2026-11-01T07:30');
  });

  it('does not compress seven minutes below five or run beyond a window through a spring gap', () => {
    const zone = 'America/New_York';
    const start = at('2026-03-08', '01:55');
    const seven = { ...interval, every: 7 };
    const rule = { ...interval, days: [0], until: '03:00' };
    expect(next(start, seven, '2026-03-08T06:55Z', zone)).toEqual([
      '2026-03-08T07:02',
      '2026-03-08T07:09',
      '2026-03-08T07:16',
    ]);
    expect(next(at('2026-03-08', '01:30'), rule, '2026-03-08T06:30Z', zone)[0]).toBe('2026-03-15T05:30');
    expect(next(at('2026-03-08', '02:15'), rule, '2026-03-08T05:30Z', zone)[0]).toBe('2026-03-15T06:15');
    expect(schedule(start, seven, zone, new Date('2026-03-08T07:15Z'), start).missed).toBe(2);
  });
});

describe('reminderWhen', () => {
  it('says on the card when a new reminder comes', () => {
    const sent = new Date('2026-12-30T21:30:00Z');
    const when = (command: Partial<RoutineCommand>) =>
      reminderWhen({ action: 'save', ...command } as RoutineCommand, sent, 'Asia/Riyadh');
    expect(when({ minutes: 45 })).toBe('2026-12-31 01:15 (Asia/Riyadh)');
    expect(when({ date: '2027-01-02', time: '09:00' })).toBe('2027-01-02 09:00 (Asia/Riyadh)');
    expect(when({ time: '09:00', repeat: { kind: 'weekly', days: [0, 2] } })).toBe(
      '09:00, every Sunday, Tuesday (Asia/Riyadh)',
    );
    expect(when({ repeat: { kind: 'daily' } })).toBe('09:00, every day (Asia/Riyadh)');
    expect(when({ repeat: { kind: 'interval', every: 2, unit: 'hours' } })).toBe('every 2 hours (Asia/Riyadh)');
    expect(when({ place: 'Home', event: 'leave' })).toBe('On leaving “Home”, every time');
    expect(when({ place: 'Home' })).toBeNull();
    expect(when({})).toBeNull();
  });
});
