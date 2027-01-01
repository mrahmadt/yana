import { ReminderInputSchema, WorkInputSchema } from '@app/contracts';
import { describe, expect, it } from 'vitest';
import { IDEAS, ideaStart, ownIdeaStart, todayIn, usualStart } from './routine-ideas';

describe('routine ideas', () => {
  it('gives today in the space, across midnight', () => {
    const at = new Date('2026-12-19T22:30:00Z');
    expect(todayIn('Asia/Riyadh', at)).toBe('2026-12-20');
    expect(todayIn('America/New_York', at)).toBe('2026-12-19');
  });

  it('fills in valid reminders and tasks', () => {
    for (const id of IDEAS) {
      const start = ideaStart(id, { name: 'Name', message: 'Message' }, 'Asia/Riyadh');
      const { date, time, repeat } = start.draft;
      const parsed = start.work
        ? WorkInputSchema.safeParse({
            kind: 'work',
            name: 'Name',
            message: 'Message',
            onlyWhenNeeded: start.onlyWhenNeeded,
            openWork: start.openWork,
            schedule: { date, time, repeat },
          })
        : ReminderInputSchema.safeParse(start.draft);
      expect(parsed.success, id).toBe(true);
    }
    expect(IDEAS[0]).toBe('morningBrief');
    for (const id of ['morningBrief', 'checkIn'] as const)
      expect(ideaStart(id, { name: '', message: '' }, 'UTC')).toMatchObject({
        work: true,
        onlyWhenNeeded: true,
        openWork: true,
      });
    expect(ideaStart('stretch', { name: '', message: '' }, 'UTC').draft.repeat).toMatchObject({ until: '17:00' });
  });

  it('fills in an idea of the assistant itself', () => {
    const idea = {
      name: 'Quiz',
      message: 'Quiz me.',
      time: '17:00',
      repeat: { kind: 'weekly' as const, days: [1, 3] },
    };
    const start = ownIdeaStart({ work: true, ...idea }, 'Asia/Riyadh', new Date('2026-12-19T22:30:00Z'));
    expect(start).toEqual({
      work: true,
      draft: { ...idea, date: '2026-12-20' },
      onlyWhenNeeded: false,
      openWork: false,
    });
  });
});

describe('the usual start of a new routine', () => {
  const now = new Date('2027-01-01T20:55:30Z');
  it('is now for an interval and in ten minutes for the others, on the day it is there', () => {
    expect(usualStart({ kind: 'interval', unit: 'minutes', every: 30 }, 'Asia/Riyadh', now)).toEqual({
      date: '2027-01-01',
      time: '23:55',
    });
    expect(usualStart(null, 'Asia/Riyadh', now)).toEqual({ date: '2027-01-02', time: '00:05' });
    expect(usualStart({ kind: 'daily' }, 'UTC', now)).toEqual({ date: '2027-01-01', time: '21:05' });
  });

  it('is the morning for a part of the day, so that it comes before the end', () => {
    const part = { kind: 'interval', unit: 'hours', every: 1, days: [1], until: '17:00' } as const;
    expect(usualStart({ ...part, days: [1] }, 'UTC', now)).toEqual({ date: '2027-01-01', time: '09:00' });
  });
});
