import { expect, it } from 'vitest';
import { placeStart } from './work';

it('says that the phone started a run at a place, and never that for a run started by hand', () => {
  const start = { event: 'arrive' as const, at: new Date('2026-12-25T09:00:00Z') };
  expect(placeStart(start, 'Home', false, 'Asia/Riyadh')).toContain(
    "the person's phone arrived at their place “Home” at",
  );
  expect(placeStart({ event: 'leave', at: null }, undefined, false, 'Asia/Riyadh')).toBe(
    "Started because the person's phone left a saved place.",
  );
  const manual = placeStart(start, 'Home', true, 'Asia/Riyadh');
  expect(manual).toContain('started this run by hand');
  expect(manual).not.toContain('Started because');
  expect(manual).not.toContain('2026');
});
