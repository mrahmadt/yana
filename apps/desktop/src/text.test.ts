import { describe, expect, it } from 'vitest';
import { text } from './text';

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
