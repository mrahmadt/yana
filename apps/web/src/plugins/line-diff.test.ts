import { expect, it } from 'vitest';
import { lineDiff } from './line-diff';

const told = (before: string, after: string) =>
  lineDiff(before, after).map(({ kind, text, count }) => (kind === 'skipped' ? `… ${count}` : `${kind} ${text}`));

it('shows new and gone lines with what is around them, and counts the rest', () => {
  expect(told('a\nb\nc\nd\ne\nf\ng', 'a\nb\nc\nd\nE\nf\ng')).toEqual([
    '… 2',
    'same c',
    'same d',
    'gone e',
    'new E',
    'same f',
    'same g',
  ]);
  expect(told('a\nb', 'x\na\nb\ny')).toEqual(['new x', 'same a', 'same b', 'new y']);
  expect(told('a\nb\na', 'a\na')).toEqual(['same a', 'gone b', 'same a']);
});

it('shows two long different texts whole, without comparing each pair of lines', () => {
  const text = (word: string) => Array.from({ length: 3000 }, (_, n) => `${word}${n}`).join('\n');
  const lines = lineDiff(text('a'), text('b'));
  expect([lines[0]?.kind, lines[3000]?.kind, lines.length]).toEqual(['gone', 'new', 6000]);
});
