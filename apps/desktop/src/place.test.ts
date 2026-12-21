import { describe, expect, it } from 'vitest';
import { placeWindow } from './place';
import { text } from './text';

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
  });
});

describe('text', () => {
  it('reads the texts from en.json', () => {
    expect(text('desktop.menu.changeServer')).toBe('Change server…');
    expect(text('a.b', { a: { b: 'B' } })).toBe('B');
  });
  it('shows the key when a text is missing', () => {
    expect(text('desktop.nothing')).toBe('desktop.nothing');
    expect(text('a.b.c', { a: { b: 'B' } })).toBe('a.b.c');
  });
});
