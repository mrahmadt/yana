import { describe, expect, it } from 'vitest';
import { placeWindow } from './place';

const screen = { x: 0, y: 0, width: 1920, height: 1080 };
const saved = { x: 100, y: 80, width: 1200, height: 800, maximized: false };

describe('placeWindow', () => {
  it('opens where the window was', () => {
    expect(placeWindow(saved, [screen])).toEqual(saved);
    // On a second screen to the left.
    const left = { ...saved, x: -1500 };
    expect(placeWindow(left, [screen, { x: -1920, y: 0, width: 1920, height: 1080 }])).toEqual(left);
  });
  it('lets the system place it when it would be off every screen or too small', () => {
    expect(placeWindow(null, [screen])).toBeNull();
    expect(placeWindow({ ...saved, x: -1500 }, [screen])).toBeNull();
    expect(placeWindow({ ...saved, y: -400 }, [screen])).toBeNull();
    expect(placeWindow({ ...saved, x: 1880 }, [screen])).toBeNull();
    expect(placeWindow({ ...saved, width: 100 }, [screen])).toBeNull();
    expect(placeWindow({ ...saved, height: 300 }, [screen])).toBeNull();
  });
  it('makes a window from a larger screen fit this one', () => {
    const laptop = { x: 0, y: 25, width: 1440, height: 875 };
    expect(placeWindow({ x: 400, y: 100, width: 2000, height: 1300, maximized: false }, [laptop])).toEqual({
      x: 0,
      y: 25,
      width: 1440,
      height: 875,
      maximized: false,
    });
    expect(placeWindow({ ...saved, x: 900, y: 500 }, [laptop])).toEqual({ ...saved, x: 240, y: 100 });
  });
});
