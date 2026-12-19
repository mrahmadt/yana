import { describe, expect, it } from 'vitest';
import { snoozeUntil } from './snooze';

describe('snooze time', () => {
  it('adds minutes and hours as elapsed time', () => {
    const now = new Date('2026-12-19T12:00:00Z');
    expect(snoozeUntil('10m', now, 'Asia/Riyadh').toISOString()).toBe('2026-12-19T12:10:00.000Z');
    expect(snoozeUntil('3h', now, 'Asia/Riyadh').toISOString()).toBe('2026-12-19T15:00:00.000Z');
  });

  it('takes tomorrow by the calendar of the zone, also across clock changes', () => {
    expect(snoozeUntil('tomorrow', new Date('2026-12-19T22:30:00Z'), 'Asia/Riyadh').toISOString()).toBe(
      '2026-12-21T06:00:00.000Z',
    );
    // 20:00 on the evening before the spring and autumn changes in New York.
    expect(snoozeUntil('tomorrow', new Date('2026-03-08T01:00:00Z'), 'America/New_York').toISOString()).toBe(
      '2026-03-08T13:00:00.000Z',
    );
    expect(snoozeUntil('tomorrow', new Date('2026-11-01T00:00:00Z'), 'America/New_York').toISOString()).toBe(
      '2026-11-01T14:00:00.000Z',
    );
  });
});
