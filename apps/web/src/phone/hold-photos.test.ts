import { expect, it } from 'vitest';
import { photoAt } from './hold-photos';

const row = [0, 70, 140].map((left) => ({ left, right: left + 60, top: 100, bottom: 160 }));

it('finds the photo under the finger, and none beside the row', () => {
  expect(photoAt(row, 30, 130)).toBe(0);
  expect(photoAt(row, 100, 130)).toBe(1);
  expect(photoAt(row, 204, 163)).toBe(2);
  expect(photoAt(row, 30, 200)).toBeNull();
  expect(photoAt(row, 30, 60)).toBeNull();
  expect(photoAt([], 30, 130)).toBeNull();
});
