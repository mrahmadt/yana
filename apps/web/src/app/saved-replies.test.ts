import type { SavedReply } from '@app/contracts';
import { describe, expect, it } from 'vitest';
import { matchingReplies, replyExcerpt } from './saved-replies';

const first: SavedReply = {
  id: 'one',
  assistantId: 'nora',
  assistantName: 'Nora',
  messageId: 'one-source',
  kite: 'delta-sky',
  title: 'Friday’s launch',
  text: '## Friday’s launch\n\n1. **Test** checkout.\n2. Issue a refund.',
  savedAt: '2026-12-18T09:00:00Z',
  sources: [],
};
const other = {
  ...first,
  id: 'two',
  assistantId: 'twin',
  messageId: 'two-source',
  title: 'Packing',
  text: 'Refund the fare.',
};
const deleted = {
  ...first,
  id: 'three',
  assistantId: 'old',
  assistantName: 'Leo',
  messageId: null,
  title: 'Receipts',
  text: 'Save the booking number.',
};
const replies = [first, other, deleted];

describe('the space’s saved replies', () => {
  it('searches inside an assistant filter by ID even if names match, and can clear either filter', () => {
    expect(matchingReplies(replies, 'nora', ' REFUND ')).toEqual([first]);
    expect(matchingReplies(replies, 'nora', 'fare')).toEqual([]);
    expect(matchingReplies(replies, null, 'refund')).toEqual([first, other]);
    expect(matchingReplies(replies, 'twin', '')).toEqual([other]);
    expect(matchingReplies(replies, null, '')).toEqual(replies);
  });

  it('finds the name at save time, the title, and text beyond the displayed excerpt', () => {
    expect(matchingReplies(replies, null, 'leo')).toEqual([deleted]);
    expect(matchingReplies(replies, null, 'RECEIPTS')).toEqual([deleted]);
    const long = { ...first, text: `${'Earlier text. '.repeat(500)}ضمان الطلب` };
    expect(matchingReplies([long], null, 'ضمان')).toEqual([long]);
    expect(replyExcerpt(long, 'ضمان')).toContain('ضمان الطلب');
  });

  it('gives the first words after a heading instead of repeating the title or exposing Markdown', () => {
    expect(replyExcerpt(first, '')).toBe('Test checkout. Issue a refund.');
  });
});
