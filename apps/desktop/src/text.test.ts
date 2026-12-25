import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage, shownLanguage, text } from './text';

describe('text', () => {
  afterEach(() => setLanguage('en'));

  it('reads the texts from en.json', () => {
    expect(text('desktop.menu.changeServer')).toBe('Change server…');
    expect(text('a.b', { a: { b: 'B' } })).toBe('B');
  });
  it('reads them in the language that the app shows', () => {
    setLanguage('ar');
    expect(shownLanguage()).toBe('ar');
    expect(text('desktop.menu.changeServer')).toBe('تغيير الخادم…');
    setLanguage('es');
    expect(text('desktop.menu.changeServer')).toBe('Cambiar de servidor…');
  });
  it('shows the key when a text is missing', () => {
    expect(text('desktop.nothing')).toBe('desktop.nothing');
    expect(text('a.b.c', { a: { b: 'B' } })).toBe('a.b.c');
  });
});
