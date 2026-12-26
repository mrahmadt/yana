import { expect, it } from 'vitest';
import { pulledAway } from './sheet';

it('closes a sheet by a flick down or a long pull', () => {
  expect(pulledAway(30, 300, 0.9)).toBe(true);
  expect(pulledAway(150, 300, 0)).toBe(true);
  expect(pulledAway(60, 300, 0.1)).toBe(false);
  expect(pulledAway(200, 300, -0.8)).toBe(false);
});
