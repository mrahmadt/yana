import type { SavedReply } from '@app/contracts';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { matchingReplies, removeSavedReply, replyBody, replyExcerpt } from './saved-replies';

const first: SavedReply = {
  id: 'one',
  assistantId: 'nora',
  assistantName: 'Nora',
  groupName: null,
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

  it('matches visible phrases across emphasis and links and shows matches in code', () => {
    const code = { ...first, text: 'See [Friday’s](https://example.test) plan.\n\n```ts\nconst order_id = 10;\n```' };
    expect(matchingReplies([first], null, 'Test checkout')).toEqual([first]);
    expect(matchingReplies([code], null, 'Friday’s plan')).toEqual([code]);
    expect(matchingReplies([code], null, 'order_id')).toEqual([code]);
    expect(replyExcerpt(code, 'order_id')).toContain('const order_id = 10;');
  });

  it('uses the formatted heading once and preserves an indented code block below it', () => {
    const reply = { ...first, text: '## **Friday’s launch**\n\n    total = 1' };
    expect(replyBody(reply)).toBe('\n    total = 1');
    expect(replyExcerpt(reply, '')).not.toContain('Friday’s launch');
    const numbered = { ...first, text: '## 1. Friday’s launch\n\nThe first phase.' };
    expect(replyBody(numbered)).toBe(numbered.text);
  });

  it('keeps literal codes searchable in a heading or in the body of a saved reply', () => {
    const text = '## Use `SUMMER_20_OFF`\n\nSet `DISCOUNT_CODE_ID` to the code above.';
    const copy = { ...deleted, title: 'Use SUMMER20OFF', text };
    // A title that changed the code must never replace the original heading in the reader.
    expect(replyBody(copy)).toBe(text);
    expect(matchingReplies([copy], null, 'SUMMER_20_OFF')).toEqual([copy]);
    expect(replyExcerpt(copy, 'discount_code_id')).toContain('DISCOUNT_CODE_ID');
  });

  it.each(['first load', 'refresh'])('keeps newer saves when a removal interrupts the list’s %s', async (load) => {
    const client = new QueryClient();
    const scope = { userId: 'sam', spaceId: 'work' };
    const queryKey = ['saved-replies', scope, 'copies'];
    // The open list may already have an older result that predates the second save.
    if (load === 'refresh') client.setQueryData(queryKey, [first]);
    const old = Promise.withResolvers<SavedReply[]>();
    let initial = true;
    const list = new QueryObserver(client, {
      queryKey,
      queryFn: async () => {
        if (!initial) return [other];
        initial = false;
        return old.promise;
      },
    });
    const unsubscribe = list.subscribe(() => {});
    vi.stubGlobal('sessionStorage', { getItem: () => null });
    vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
    try {
      await removeSavedReply(client, scope, first.id);
      old.resolve([first, other]);
      await vi.waitFor(() => expect(list.getCurrentResult().data).toEqual([other]));
    } finally {
      unsubscribe();
      vi.unstubAllGlobals();
    }
  });
});
