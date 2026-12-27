import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startI18n } from '../i18n';
import { listTime, reminderTime, replyTime } from './reply-time';

// 17 December 2026, 10:42 in Riyadh (UTC+3).
const now = new Date('2026-12-17T07:42:00Z');
const at = (iso: string) => replyTime(iso, now, 'Asia/Riyadh', 'en-GB').short;

beforeAll(() => startI18n(['en']));

describe('replyTime', () => {
  it('shows only the time for a reply of today, in the person’s time zone', () => {
    expect(at('2026-12-17T07:42:00Z')).toBe('10:42');
    // 22:30 UTC on the 16th is already the 17th in Riyadh.
    expect(at('2026-12-16T22:30:00Z')).toBe('01:30');
  });

  it('says Yesterday for the day before', () => {
    expect(at('2026-12-16T15:40:00Z')).toBe('Yesterday 18:40');
  });

  it('shows the date and the time for an older reply, with the year only when it is not this year', () => {
    expect(at('2026-12-14T18:05:00Z')).toBe('14 Dec, 21:05');
    expect(at('2025-03-02T06:00:00Z')).toBe('2 Mar 2025, 09:00');
  });

  it('gives the whole date and time for the tooltip', () => {
    expect(replyTime('2026-12-14T18:05:00Z', now, 'Asia/Riyadh', 'en-GB').full).toBe(
      'Monday, 14 December 2026 at 21:05',
    );
  });
});

describe('listTime', () => {
  const short = (iso: string) => listTime(iso, now, 'Asia/Riyadh', 'en-GB');

  it('shows the time today, the weekday in the last week, then the date', () => {
    expect(short('2026-12-16T22:30:00Z')).toBe('01:30');
    expect(short('2026-12-16T15:40:00Z')).toBe('Wed');
    expect(short('2026-12-11T09:00:00Z')).toBe('Fri');
    expect(short('2026-12-10T09:00:00Z')).toBe('10 Dec');
    expect(short('2025-03-02T06:00:00Z')).toBe('2 Mar 2025');
  });
});

describe('reminderTime', () => {
  // The same words on a machine of any region.
  beforeAll(() => void vi.stubGlobal('navigator', { languages: ['en-US'] }));
  afterAll(() => void vi.unstubAllGlobals());
  // The browser writes a narrow space before AM and PM.
  const when = (iso: string, device = 'Asia/Riyadh') =>
    reminderTime(iso, 'Asia/Riyadh', now, device).replace(/\u202f/g, ' ');

  it('says today, tomorrow and yesterday by the day of the reminder’s time zone', () => {
    expect(when('2026-12-17T14:00:00Z')).toBe('today at 5:00 PM');
    // 22:30 UTC on the 17th is already the 18th in Riyadh.
    expect(when('2026-12-17T22:30:00Z')).toBe('tomorrow at 1:30 AM');
    expect(when('2026-12-16T14:00:00Z')).toBe('yesterday at 5:00 PM');
  });

  it('gives the weekday and date otherwise, with the year only when it is far away', () => {
    expect(when('2027-01-02T06:00:00Z')).toBe('Sat, Jan 2 at 9:00 AM');
    expect(when('2027-12-01T06:00:00Z')).toBe('Wed, Dec 1, 2027 at 9:00 AM');
  });

  it('names the time zone only when it is not the device’s', () => {
    expect(when('2026-12-17T14:00:00Z', 'Europe/London')).toBe('today at 5:00 PM (Asia/Riyadh)');
  });
});
