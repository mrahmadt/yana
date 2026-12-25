import { PageError } from '@app/search';
import { describe, expect, it } from 'vitest';
import { changeOf, EmptyPage, lookOf, pageProblem } from './page-watch';

const page = (text: string, pictures: { url: string; alt: string }[] = []) => ({
  url: 'https://a.example/',
  title: 'Shop',
  text,
  pictures,
});
const watch = { url: 'https://a.example/', phrase: null, every: 15 };

describe('what a check compares', () => {
  it('leaves out pictures, spaces and the order of lines', () => {
    const before = lookOf(
      page('Tea\n\n![Tea](<https://a.example/1>)\nCoffee', [{ url: 'https://a.example/1', alt: 'Tea' }]),
      null,
    );
    const now = lookOf(
      page('Coffee\n\n\n![Tea](<https://a.example/2>)\n  Tea ', [{ url: 'https://a.example/2', alt: 'Tea' }]),
      null,
    );
    expect(changeOf(watch, before, now)).toBeNull();
  });

  it('gives the lines that are gone and new, also one more of the same, and says when they are cut', () => {
    const before = lookOf(page('Tea 2\nTea 2\nOld'), null);
    const change = changeOf(watch, before, lookOf(page(`Tea 2\nTea 2\nTea 2\n${'x'.repeat(5000)}`), null));
    expect(change).toContain('gone:\nOld');
    expect(change).toContain('new:\nTea 2\nxxx');
    expect(change).toContain('[Cut here');
    expect(change?.length).toBeLessThan(5000);
  });

  it('keeps no character that the database refuses', () => {
    expect(lookOf(page('Tea\0 2'), null).text).toBe('Tea 2');
  });

  it('finds the words across lines, in the title, and beyond the kept text', () => {
    expect(lookOf(page('In\nstock'), 'in  STOCK').says).toBe(true);
    expect(lookOf(page('x'), 'shop').says).toBe(true);
    const long = lookOf(page(`${'line\n'.repeat(15_000)}in stock`), 'in stock');
    expect(long.says).toBe(true);
    expect(long.text.length).toBeLessThanOrEqual(50_000);
    expect(long.text.endsWith('line')).toBe(true);
  });

  it('goes on after what passes by itself, and only then', () => {
    const status = (code: number) => pageProblem(new PageError('status', 'x', code), false);
    for (const code of [408, 429, 500, 503]) expect(status(code)).toEqual({ reason: 'page_down', passing: true });
    for (const code of [404, 410]) expect(status(code)).toEqual({ reason: 'page_gone', passing: false });
    expect(status(403)).toEqual({ reason: 'page_unreadable', passing: false });
    // A page that was read before may be protected or empty for a while.
    for (const error of [new PageError('status', 'x', 403), new EmptyPage()])
      expect(pageProblem(error, true)).toEqual({ reason: 'page_unreadable', passing: true });
    expect(pageProblem(new EmptyPage(), false).passing).toBe(false);
    expect(pageProblem(new PageError('blocked', 'x'), true).passing).toBe(false);
    expect(pageProblem(new PageError('timeout', 'x'), false).passing).toBe(true);
  });
});
