import type { ChatEvent, ChatMessage } from '@app/contracts';
import { describe, expect, it } from 'vitest';
import { emptyChat, reduceChat } from './chat-state';

const reply = (over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'r1',
  seq: 2,
  role: 'assistant',
  text: '',
  status: 'streaming',
  attempt: 1,
  error: null,
  tools: [],
  createdAt: '2026-12-16T10:00:00.000Z',
  ...over,
});
const piece = (offset: number, text: string, chatId = 'c1'): ChatEvent => ({
  type: 'delta',
  chatId,
  messageId: 'r1',
  attempt: 1,
  offset,
  text,
});
const ended: ChatEvent = {
  type: 'message',
  chatId: 'c1',
  assistantId: 'a1',
  message: reply({ text: 'abcdef', status: 'complete' }),
};

describe('reduceChat', () => {
  it('ends right when the chat that was loaded first is answered last', () => {
    // The chat was read when the reply had "abc"; its pieces and its end overtook the answer.
    let state = reduceChat(emptyChat, { type: 'loaded', view: { chatId: 'c1', messages: [reply()] } });
    state = reduceChat(state, { type: 'event', event: piece(0, 'abc') });
    state = reduceChat(state, { type: 'event', event: piece(3, 'def') });
    state = reduceChat(state, { type: 'event', event: ended });
    state = reduceChat(state, { type: 'loaded', view: { chatId: 'c1', messages: [reply({ text: 'abc' })] } });
    expect(state.messages).toEqual([reply({ text: 'abcdef', status: 'complete' })]);
    expect(state.stale).toBe(false);
  });

  it('asks for the chat again when a piece is ahead of what it has, and takes the pieces from there', () => {
    let state = reduceChat(emptyChat, { type: 'loaded', view: { chatId: 'c1', messages: [reply({ text: 'ab' })] } });
    state = reduceChat(state, { type: 'event', event: piece(4, 'ef') });
    expect(state).toMatchObject({ stale: true, messages: [{ text: 'ab' }] });
    state = reduceChat(state, { type: 'reloading' });
    state = reduceChat(state, { type: 'loaded', view: { chatId: 'c1', messages: [reply({ text: 'abcd' })] } });
    // The piece that waited while the chat loaded, then the next.
    state = reduceChat(state, { type: 'event', event: piece(4, 'ef') });
    state = reduceChat(state, { type: 'event', event: piece(6, 'gh') });
    expect(state).toMatchObject({ stale: false, messages: [{ text: 'abcdefgh' }] });
  });

  it('leaves the events of the person’s other chats alone', () => {
    const state = reduceChat(emptyChat, { type: 'loaded', view: { chatId: 'c1', messages: [reply()] } });
    expect(reduceChat(state, { type: 'event', event: piece(0, 'abc', 'c2') })).toBe(state);
  });

  it('keeps the chat on screen when loading it again fails', () => {
    const state = reduceChat(emptyChat, { type: 'loaded', view: { chatId: 'c1', messages: [reply()] } });
    expect(reduceChat(state, { type: 'load-failed', error: 'No connection' })).toBe(state);
    expect(reduceChat(emptyChat, { type: 'load-failed', error: 'No connection' })).toMatchObject({
      phase: 'failed',
      error: 'No connection',
    });
  });
});
