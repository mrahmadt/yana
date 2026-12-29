import { describe, expect, it } from 'vitest';
import { kept, pinched } from './screen-zoom';

const whole = { scale: 1, x: 0, y: 0 };
const picture = { width: 600, height: 375 };
const stage = { width: 800, height: 375 };

describe('zooming a computer’s picture', () => {
  it('keeps what is under the fingers there, and moves with them', () => {
    // The point 100 right of the middle is under the fingers before, and 120 right of it after.
    const zoom = pinched(whole, { x: 100, y: 50, apart: 100 }, { x: 120, y: 50, apart: 200 });
    expect(zoom).toEqual({ scale: 2, x: -80, y: -50 });
    expect(100 * zoom.scale + zoom.x).toBe(120);
  });

  it('is never smaller than the whole picture, nor larger than five times', () => {
    expect(pinched(whole, { x: 0, y: 0, apart: 200 }, { x: 0, y: 0, apart: 50 }).scale).toBe(1);
    expect(pinched(whole, { x: 0, y: 0, apart: 10 }, { x: 0, y: 0, apart: 500 }).scale).toBe(5);
  });

  it('stays at the picture’s edge, and in the middle where it fits', () => {
    expect(kept({ scale: 1, x: 90, y: 90 }, picture, stage)).toEqual(whole);
    expect(kept({ scale: 2, x: 900, y: -900 }, picture, stage)).toEqual({ scale: 2, x: 200, y: -187.5 });
  });
});
