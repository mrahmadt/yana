import { describe, expect, it } from 'vitest';
import { rawTokens } from './size';
import { chunksOf, summarySystem } from './summary';

const cost = (text: string) => rawTokens(text) * 2;

it('keeps the limits of the evidence and the remaining work when summarizing corrections', () => {
  for (const group of [undefined, 'Team']) {
    const text = summarySystem('Kite', 'Sam', 2000, group);
    expect(text).toContain('unconfirmed actions');
    expect(text).toContain('constraints that still apply');
    expect(text).toContain('calendar dates');
  }
});

describe('chunksOf', () => {
  it('fills each piece as far as it goes, and never cuts a character in two', () => {
    // One character more at a time, as plain as it gets.
    const plainly = (text: string, budget: number) => {
      const pieces = [''];
      for (const char of text) {
        const piece = pieces.at(-1) ?? '';
        if (piece && cost(piece + char) > budget) pieces.push(char);
        else pieces[pieces.length - 1] = piece + char;
      }
      return pieces;
    };
    for (const text of ['word '.repeat(60), 'عربي '.repeat(60), '😀'.repeat(60), 'a😀ب'.repeat(60), 'short'])
      for (const budget of [2, 4, 6, 14, 50]) expect(chunksOf(text, budget, cost)).toEqual(plainly(text, budget));
  });

  it('counts a long text a few times, not once for every character', () => {
    let counts = 0;
    const text = 'عربي '.repeat(40_000);
    const pieces = chunksOf(text, 10_000, (part) => {
      counts += 1;
      return cost(part);
    });
    expect(pieces.join('')).toBe(text);
    expect(counts).toBeLessThan(1_000);
  });
});
