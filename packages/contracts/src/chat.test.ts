import { describe, expect, it } from 'vitest';
import { applyDelta, type ChatDelta, type ChatMessage, mergeMessages } from './chat';

const reply = (over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'r1',
  seq: 2,
  role: 'assistant',
  text: '',
  status: 'streaming',
  attempt: 1,
  error: null,
  createdAt: '2026-12-16T10:00:00.000Z',
  ...over,
});
const question: ChatMessage = { ...reply({ id: 'q1', seq: 1, text: 'Hi', status: 'complete' }), role: 'user' };
const delta = (over: Partial<ChatDelta> = {}): ChatDelta => ({
  type: 'delta',
  chatId: 'c1',
  messageId: 'r1',
  attempt: 1,
  offset: 0,
  text: '',
  ...over,
});

describe('mergeMessages', () => {
  it('adds new messages in the order of the chat', () => {
    expect(mergeMessages([reply()], [question]).map((message) => message.id)).toEqual(['q1', 'r1']);
  });

  it('keeps the longer text of a reply that is still being written', () => {
    // A chat that was loaded before some pieces arrived, and answered after them.
    const [kept] = mergeMessages([reply({ text: 'abcdef' })], [reply({ text: 'abc' })]);
    expect(kept?.text).toBe('abcdef');
    const [grown] = mergeMessages([reply({ text: 'abc' })], [reply({ text: 'abcdef' })]);
    expect(grown?.text).toBe('abcdef');
  });

  it('lets an ended reply win over the same try while it was written, in either order', () => {
    const ended = reply({ text: 'abcdef', status: 'complete' });
    expect(mergeMessages([reply({ text: 'abc' })], [ended])[0]).toEqual(ended);
    expect(mergeMessages([ended], [reply({ text: 'abc' })])[0]).toEqual(ended);
  });

  it('lets a later try win over an earlier one, in either order', () => {
    const failed = reply({ text: 'old', status: 'failed', error: 'It failed.' });
    const again = reply({ attempt: 2 });
    expect(mergeMessages([failed], [again])[0]).toEqual(again);
    expect(mergeMessages([again], [failed])[0]).toEqual(again);
  });
});

describe('applyDelta', () => {
  it('adds a piece that continues the text', () => {
    const result = applyDelta([question, reply({ text: 'abc' })], delta({ offset: 3, text: 'def' }));
    expect(result.gap).toBe(false);
    expect(result.messages[1]?.text).toBe('abcdef');
  });

  it('adds only what is new of a piece that the page partly has', () => {
    const result = applyDelta([reply({ text: 'abcd' })], delta({ offset: 3, text: 'def' }));
    expect(result.messages[0]?.text).toBe('abcdef');
    expect(applyDelta([reply({ text: 'abcdef' })], delta({ offset: 0, text: 'abc' })).messages[0]?.text).toBe('abcdef');
  });

  it('reports a gap for a piece that is ahead of the text, or of a message or a try the page does not know', () => {
    expect(applyDelta([reply({ text: 'abc' })], delta({ offset: 5, text: 'fg' }))).toEqual({
      messages: [reply({ text: 'abc' })],
      gap: true,
    });
    expect(applyDelta([question], delta({ text: 'a' })).gap).toBe(true);
    expect(applyDelta([reply()], delta({ attempt: 2, text: 'a' })).gap).toBe(true);
  });

  it('ignores a piece of an earlier try, and a piece for a reply that has ended', () => {
    const again = [reply({ attempt: 2 })];
    expect(applyDelta(again, delta({ text: 'old' }))).toEqual({ messages: again, gap: false });
    const ended = [reply({ text: 'abc', status: 'stopped' })];
    expect(applyDelta(ended, delta({ offset: 3, text: 'def' }))).toEqual({ messages: ended, gap: false });
  });
});
