import { expect, it } from 'vitest';
import { NO_WATCH, noticed, sameAreas, sent, watchPlaces } from './place-state';

const home = { id: 'home', lat: 24.7, lng: 46.6, radiusM: 150 };
const at = (eventId: string, minute = 0) => ({ eventId, time: new Date(Date.UTC(2026, 0, 1, 8, minute)) });

it('reports an arrival and a departure, not where the phone already was when it began to watch', () => {
  let watch = watchPlaces(NO_WATCH, [home]);
  watch = noticed(watch, 'home', true, at('a'));
  expect(watch.waiting).toEqual([]);
  watch = noticed(watch, 'home', false, at('b', 5));
  // The app starts again, and the phone says once more where it is.
  watch = noticed(watchPlaces(watch, [home]), 'home', false, at('c', 6));
  watch = noticed(watch, 'home', true, at('d', 30));
  expect(watch.waiting).toEqual([
    { eventId: 'b', placeId: 'home', event: 'leave', observedAt: '2026-01-01T08:05:00.000Z' },
    { eventId: 'd', placeId: 'home', event: 'arrive', observedAt: '2026-01-01T08:30:00.000Z' },
  ]);
  expect(sent(watch, 'b').waiting.map((report) => report.eventId)).toEqual(['d']);
});

it('starts again for a place that moved, and forgets one that is deleted', () => {
  const inside = noticed(watchPlaces(NO_WATCH, [home]), 'home', true, at('a'));
  const moved = watchPlaces(inside, [{ ...home, lat: 25 }]);
  expect(sameAreas(inside, moved)).toBe(false);
  expect(sameAreas(inside, watchPlaces(inside, []))).toBe(false);
  expect(sameAreas(inside, watchPlaces(inside, [home]))).toBe(true);
  expect(noticed(moved, 'home', false, at('b')).waiting).toEqual([]);
  expect(noticed(watchPlaces(inside, []), 'home', false, at('c')).waiting).toEqual([]);
});
