import { describe, expect, it } from 'vitest';
import { ReminderInputSchema, RoutineInputSchema } from './index';

const draft = { message: '  Call\nNora  ', date: '2032-02-29', time: '09:00' };

describe('one-time reminder', () => {
  it('preserves the words to deliver and treats a blank name as absent', () => {
    expect(ReminderInputSchema.parse({ ...draft, name: '   ' })).toEqual({ ...draft, name: null });
    expect(ReminderInputSchema.parse(draft).message).toBe('  Call\nNora  ');
  });

  it.each([{ message: ' \n ' }, { date: '2032-02-30' }, { time: '24:00' }, { time: '09:00:01' }])(
    'rejects invalid local reminder data %o',
    (change) => {
      expect(ReminderInputSchema.safeParse({ ...draft, ...change }).success).toBe(false);
    },
  );
});

describe('repeat rules', () => {
  const interval = { kind: 'interval', every: 30, unit: 'minutes' };
  it('uses the same minimum repeat and complete local times for scheduled work', () => {
    const work = { kind: 'work', message: 'Check prices', onlyWhenNeeded: true };
    const schedule = { date: '2032-02-29', time: '09:00', repeat: { ...interval, every: 5 } };
    expect(RoutineInputSchema.parse({ ...work, schedule })).toMatchObject({ ...work, schedule });
    for (const change of [{ time: undefined }, { repeat: { ...interval, every: 2 } }, { time: '25:30' }])
      expect(RoutineInputSchema.safeParse({ ...work, schedule: { ...schedule, ...change } }).success).toBe(false);
  });

  it.each([
    { ...interval, every: 2 },
    { ...interval, every: 5.5 },
    { ...interval, days: [1, 2] },
    { ...interval, days: [1], until: '08:00' },
    { ...interval, days: [], until: '17:00' },
    { ...interval, days: [1], unit: 'days', until: '17:00' },
    { kind: 'weekly', days: [] },
    { kind: 'weekly', days: [2, 2] },
    { kind: 'weekly', days: [7] },
    { kind: 'monthly', day: 32 },
    { kind: 'daily', until: '10:00' },
  ])('rejects an invalid repeat %o', (repeat) => {
    expect(ReminderInputSchema.safeParse({ ...draft, repeat }).success).toBe(false);
  });

  it('keeps whole hours and days and accepts a five-minute weekday window', () => {
    for (const repeat of [
      { ...interval, every: 5, days: [1, 2, 3, 4, 5], until: '17:00' },
      { ...interval, every: 1, unit: 'hours' },
      { ...interval, every: 3, unit: 'days' },
    ])
      expect(ReminderInputSchema.parse({ ...draft, repeat })).toMatchObject({ repeat });
  });
});
