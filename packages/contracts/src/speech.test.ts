import { describe, expect, it } from 'vitest';
import { speakable, speechPieces } from './speech';

describe('speakable', () => {
  it('drops the marks of Markdown and names a block of code', () => {
    const text = [
      '## Your **week**',
      '',
      '- Pay the _internet_ bill',
      '1. Call [Sara](https://example.com)',
      '> A `quote`',
      '',
      '```php',
      '<?php echo "hi"; ?>',
      '```',
      '',
      '| Day | Plan |',
      '| --- | --- |',
      '| Mon | Gym |',
      '![chart](https://example.com/a.png)',
    ].join('\n');
    expect(speakable(text)).toBe(
      [
        'Your week',
        '',
        'Pay the internet bill',
        'Call Sara',
        'A quote',
        '',
        'Code block.',
        '',
        'Day, Plan.',
        '',
        'Mon, Gym.',
      ].join('\n'),
    );
  });

  it('skips a page picture, also with brackets in its words or parentheses in its address', () => {
    expect(speakable('Look: ![A \\[big\\] plate](<https://food.example/plate%20(1).jpg>) here.')).toBe('Look:  here.');
    expect(speakable('![](<https://food.example/a.jpg>)')).toBe('');
  });

  it('reads an unclosed block of code as one block', () => {
    expect(speakable('Here:\n```\nline one\nline two')).toBe('Here:\nCode block.');
  });

  it('removes emphasis without rewriting identifiers and inline code', () => {
    expect(speakable('Use _this_ order_line_id with `__init__` and `**kwargs`.')).toBe(
      'Use this order_line_id with __init__ and **kwargs.',
    );
  });

  it('keeps Arabic and other scripts as they are', () => {
    expect(speakable('**الحمد لله** بخير')).toBe('الحمد لله بخير');
  });
});

describe('speechPieces', () => {
  it('keeps a short text whole', () => {
    expect(speechPieces('One. Two.', 100)).toEqual(['One. Two.']);
  });

  it('cuts after sentences, never above the limit', () => {
    const text = 'The first sentence is here. The second one follows it. A third one ends the text.';
    const pieces = speechPieces(text, 40);
    expect(pieces).toEqual(['The first sentence is here.', 'The second one follows it.', 'A third one ends the text.']);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(40);
  });

  it('cuts a long sentence between words, and a long word where it must', () => {
    const pieces = speechPieces(`${'word '.repeat(30)}${'x'.repeat(25)}`, 20);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(20);
    expect(pieces.join(' ').replace(/\s+/g, ' ')).toContain('word word');
    expect(pieces.join('')).toContain('x'.repeat(20));
  });

  it('gives nothing for an empty text', () => {
    expect(speechPieces('   ', 10)).toEqual([]);
  });
});
