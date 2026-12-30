import type { ChatEvent, ChatMessage, SummaryMark } from '@app/contracts';
import { describe, expect, it } from 'vitest';
import { emptyChat, reduceChat, usesComputer } from './chat-state';

const reply = (over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'r1',
  seq: 2,
  role: 'assistant',
  text: '',
  status: 'streaming',
  attempt: 1,
  error: null,
  tools: [],
  sources: [],
  continuable: false,
  delivery: null,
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
  it('applies a snooze change only to a reminder it has loaded; a new copy arrives as usual', () => {
    const reminder = (id: string, seq: number, revision?: number) =>
      reply({
        id,
        seq,
        status: 'complete',
        routine: { kind: 'reminder', timeZone: 'UTC', dueAt: '2026-12-16T10:00:00.000Z', revision },
      });
    const view = { chatId: 'c1', messages: [reminder('kept', 301)], hasEarlier: true, summary: null };
    const state = reduceChat(emptyChat, { type: 'loaded', view });
    const event = (message: ChatMessage): ChatEvent => ({ type: 'message', chatId: 'c1', assistantId: 'a1', message });
    const old = reduceChat(state, { type: 'event', event: event(reminder('old', 20, 1)) });
    expect(old.messages.map((m) => m.id)).toEqual(['kept']);
    const changed = reduceChat(old, { type: 'event', event: event(reminder('kept', 301, 1)) });
    expect(changed.messages[0]?.routine).toMatchObject({ revision: 1 });
    const copy = reduceChat(changed, { type: 'event', event: event(reminder('copy', 302)) });
    expect(copy.messages.map((m) => m.id)).toEqual(['kept', 'copy']);
  });

  it('keeps an approval above older pages available until paging reaches it, including on reconnect', () => {
    const active = reply({ id: 'pending', seq: 2 });
    const delivery = (seq: number) =>
      reply({
        id: `delivery-${seq}`,
        seq,
        status: 'complete',
        routine: { kind: 'reminder', timeZone: 'UTC', dueAt: active.createdAt },
      });
    const view = {
      chatId: 'c1',
      messages: [delivery(7), delivery(8)],
      activeReply: active,
      hasEarlier: true,
      summary: null,
    };
    const initial = reduceChat(emptyChat, { type: 'loaded', view });
    expect(initial.messages.map((m) => m.id)).toEqual(['delivery-7', 'delivery-8', 'pending']);
    const middle = reduceChat(initial, {
      type: 'earlier',
      view: { ...view, activeReply: undefined, messages: [delivery(5), delivery(6)] },
    });
    const again = reduceChat(middle, { type: 'loaded', view });
    expect(again.messages[0]?.seq).toBe(5);
    expect(again.messages.at(-1)?.id).toBe('pending');
    const filled = reduceChat(again, {
      type: 'earlier',
      view: { ...view, messages: [active, delivery(3), delivery(4)], activeReply: undefined },
    });
    expect(filled.messages.map((m) => m.seq)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    const reopened = reduceChat(initial, { type: 'loaded', view: { ...view, activeReply: undefined } });
    expect(reopened.messages.some((m) => m.status === 'streaming')).toBe(false);
  });

  it('still offers earlier retained messages when a tab with more than one page reconnects after reset', () => {
    const rows = [5, 8, 10].map((seq) => reply({ id: String(seq), seq, status: 'complete' }));
    const view = { chatId: 'c1', messages: rows, hasEarlier: true, summary: null };
    const initial = reduceChat(emptyChat, { type: 'loaded', view });
    const loaded = reduceChat(initial, {
      type: 'loaded',
      view: { ...view, messages: rows.slice(1), deletedThrough: 2 },
    });
    expect(loaded.messages).toEqual(rows);
    expect(loaded.hasEarlier).toBe(true);
    const all = reduceChat(initial, {
      type: 'loaded',
      view: { ...view, messages: rows.slice(1), deletedThrough: 5, hasEarlier: false },
    });
    expect(all.hasEarlier).toBe(false);
  });

  it('forgets removed pages and their summary on reset, even if a load or an event arrives late', () => {
    const old = reply({ id: 'old', seq: 1, text: 'Earlier', status: 'complete' });
    const kept = reply({ seq: 10, text: 'Recent', status: 'complete' });
    const view = {
      chatId: 'c1',
      messages: [old, kept],
      hasEarlier: false,
      summary: { throughSeq: 8, createdAt: old.createdAt },
    };
    const initial = reduceChat(emptyChat, { type: 'loaded', view });
    const reset = reduceChat(initial, {
      type: 'event',
      event: { type: 'reset', chatId: 'c1', assistantId: 'a1', deletedThrough: 4, keep: 1 },
    });
    expect(reset.messages).toEqual([kept]);
    expect(reset.summary).toBeNull();
    const late = reduceChat(reset, { type: 'earlier', view });
    const merged = reduceChat(late, { type: 'merge', messages: [old] });
    const event = reduceChat(merged, {
      type: 'event',
      event: { type: 'message', chatId: 'c1', assistantId: 'a1', message: old },
    });
    expect(reduceChat(event, { type: 'loaded', view })).toMatchObject({ messages: [kept], summary: null });
    const summary = { type: 'summary' as const, chatId: 'c1', assistantId: 'a1', summary: view.summary };
    expect(reduceChat(event, { type: 'event', event: summary }).summary).toBeNull();
    expect(reduceChat(event, { type: 'event', event: { ...summary, deletedThrough: 4 } }).summary).toEqual(
      view.summary,
    );
    const reconnected = reduceChat(initial, {
      type: 'loaded',
      view: { ...view, messages: [], deletedThrough: 10, summary: null },
    });
    expect(reconnected).toMatchObject({ messages: [], summary: null, hasEarlier: false });
  });

  it('ends right when the chat that was loaded first is answered last', () => {
    // The chat was read when the reply had "abc"; its pieces and its end overtook the answer.
    let state = reduceChat(emptyChat, {
      type: 'loaded',
      view: { chatId: 'c1', messages: [reply()], hasEarlier: false, summary: null },
    });
    state = reduceChat(state, { type: 'event', event: piece(0, 'abc') });
    state = reduceChat(state, { type: 'event', event: piece(3, 'def') });
    state = reduceChat(state, { type: 'event', event: ended });
    state = reduceChat(state, {
      type: 'loaded',
      view: { chatId: 'c1', messages: [reply({ text: 'abc' })], hasEarlier: false, summary: null },
    });
    expect(state.messages).toEqual([reply({ text: 'abcdef', status: 'complete' })]);
    expect(state.stale).toBe(false);
  });

  it('asks for the chat again when a piece is ahead of what it has, and takes the pieces from there', () => {
    let state = reduceChat(emptyChat, {
      type: 'loaded',
      view: { chatId: 'c1', messages: [reply({ text: 'ab' })], hasEarlier: false, summary: null },
    });
    state = reduceChat(state, { type: 'event', event: piece(4, 'ef') });
    expect(state).toMatchObject({ stale: true, messages: [{ text: 'ab' }] });
    state = reduceChat(state, { type: 'reloading' });
    state = reduceChat(state, {
      type: 'loaded',
      view: { chatId: 'c1', messages: [reply({ text: 'abcd' })], hasEarlier: false, summary: null },
    });
    // The piece that waited while the chat loaded, then the next.
    state = reduceChat(state, { type: 'event', event: piece(4, 'ef') });
    state = reduceChat(state, { type: 'event', event: piece(6, 'gh') });
    expect(state).toMatchObject({ stale: false, messages: [{ text: 'abcdefgh' }] });
  });

  it('leaves the events of the person’s other chats alone', () => {
    const state = reduceChat(emptyChat, {
      type: 'loaded',
      view: { chatId: 'c1', messages: [reply()], hasEarlier: false, summary: null },
    });
    expect(reduceChat(state, { type: 'event', event: piece(0, 'abc', 'c2') })).toBe(state);
  });

  it('takes a group’s messages as they come, each with its writer, and leaves another group’s alone', () => {
    const state = reduceChat(emptyChat, {
      type: 'loaded',
      view: { chatId: 'c1', messages: [reply({ assistantId: 'a1' })], hasEarlier: false, summary: null },
    });
    const told = (chatId: string, message: ChatMessage): ChatEvent => ({
      type: 'group-message',
      chatId,
      groupId: 'g1',
      message,
    });
    // The first member's reply ends, and the second one's begins.
    const first = reduceChat(state, {
      type: 'event',
      event: told('c1', reply({ assistantId: 'a1', text: 'Fly on the 13th.', status: 'complete' })),
    });
    const second = reduceChat(first, {
      type: 'event',
      event: told('c1', reply({ id: 'r2', seq: 3, assistantId: 'a2' })),
    });
    expect(second.messages.map((message) => [message.assistantId, message.status, message.text])).toEqual([
      ['a1', 'complete', 'Fly on the 13th.'],
      ['a2', 'streaming', ''],
    ]);
    expect(reduceChat(second, { type: 'event', event: told('c2', reply({ id: 'r9', seq: 9 })) })).toBe(second);
  });

  it('keeps the chat on screen when loading it again fails', () => {
    const state = reduceChat(emptyChat, {
      type: 'loaded',
      view: { chatId: 'c1', messages: [reply()], hasEarlier: false, summary: null },
    });
    expect(reduceChat(state, { type: 'load-failed', error: 'No connection' })).toBe(state);
    expect(reduceChat(emptyChat, { type: 'load-failed', error: 'No connection' })).toMatchObject({
      phase: 'failed',
      error: 'No connection',
    });
  });

  it('adds earlier messages before those it has, and keeps them and whether there are more when the chat loads again', () => {
    const view = (messages: ChatMessage[], hasEarlier: boolean, summary: SummaryMark | null = null) => ({
      chatId: 'c1',
      messages,
      hasEarlier,
      summary,
    });
    const old = reply({ id: 'r0', seq: 1, status: 'complete' });
    const newest = reply({ seq: 9, status: 'complete' });
    let state = reduceChat(emptyChat, { type: 'loaded', view: view([newest], true) });
    state = reduceChat(state, { type: 'earlier', view: view([old], false) });
    expect(state.messages.map((message) => message.seq)).toEqual([1, 9]);
    expect(state.hasEarlier).toBe(false);
    state = reduceChat(state, { type: 'loaded', view: view([newest], true) });
    expect(state).toMatchObject({ hasEarlier: false, messages: [{ seq: 1 }, { seq: 9 }] });
  });

  it('starts again from the newest page when messages between it and those on the page were missed', () => {
    const page = (from: number, to: number, hasEarlier: boolean) => ({
      chatId: 'c1',
      messages: Array.from({ length: to - from + 1 }, (_, n) =>
        reply({ id: `r${from + n}`, seq: from + n, status: 'complete' }),
      ),
      hasEarlier,
      summary: null,
    });
    const seqs = (state: ReturnType<typeof reduceChat>) => state.messages.map((message) => message.seq);
    const before = reduceChat(emptyChat, { type: 'loaded', view: page(1, 3, false) });
    const missed = reduceChat(before, { type: 'loaded', view: page(10, 12, true) });
    expect(seqs(missed)).toEqual([10, 11, 12]);
    expect(missed.hasEarlier).toBe(true);
    // A reply that waits further up, which the server sends apart, is still there to answer.
    const activeReply = reply({ id: 'r2', seq: 2 });
    const waiting = reduceChat(before, { type: 'loaded', view: { ...page(10, 12, true), activeReply } });
    expect(waiting.messages.map((message) => message.id).sort()).toEqual(['r10', 'r11', 'r12', 'r2']);
    // The pages meet, or the newest page is the whole chat: nothing was missed.
    const met = reduceChat(before, { type: 'loaded', view: page(3, 5, true) });
    expect(seqs(met)).toEqual([1, 2, 3, 4, 5]);
    expect(met.hasEarlier).toBe(false);
  });

  it('keeps the newest summary it has heard of, from loads and events, in any order', () => {
    const mark = (throughSeq: number) => ({ throughSeq, createdAt: '2026-12-16T10:00:00.000Z' });
    let state = reduceChat(emptyChat, {
      type: 'loaded',
      view: { chatId: 'c1', messages: [reply()], hasEarlier: false, summary: mark(4) },
    });
    state = reduceChat(state, {
      type: 'event',
      event: { type: 'summary', chatId: 'c1', assistantId: 'a1', summary: mark(8) },
    });
    state = reduceChat(state, {
      type: 'loaded',
      view: { chatId: 'c1', messages: [], hasEarlier: false, summary: mark(4) },
    });
    expect(state.summary?.throughSeq).toBe(8);
    expect(
      reduceChat(state, {
        type: 'event',
        event: { type: 'summary', chatId: 'c2', assistantId: 'a2', summary: mark(20) },
      }),
    ).toBe(state);
  });
});

describe('the files of a person message', () => {
  const card = { id: 'f1', name: 'car-policy.txt', kind: 'text' as const };
  const person = (over: Partial<ChatMessage> = {}) =>
    reply({ id: 'u1', seq: 1, role: 'user', text: 'When?', status: 'complete', ...over });
  const loaded = (messages: ChatMessage[]) =>
    reduceChat(emptyChat, { type: 'loaded', view: { chatId: 'c1', messages, hasEarlier: false, summary: null } });

  it('keeps the cards when the message is sent again without them', () => {
    const state = loaded([person({ delivery: 'waiting', files: [card] })]);
    const next = reduceChat(state, {
      type: 'event',
      event: { type: 'message', chatId: 'c1', assistantId: 'a1', message: person({ delivery: 'joined' }) },
    });
    expect(next.messages[0]?.delivery).toBe('joined');
    expect(next.messages[0]?.files).toEqual([card]);
  });

  it('shows a file as removed when the chat is loaded again after a delete', () => {
    const state = loaded([person({ files: [card] })]);
    const next = reduceChat(state, {
      type: 'loaded',
      view: { chatId: 'c1', messages: [person({ files: [{ ...card, id: null }] })], hasEarlier: false, summary: null },
    });
    expect(next.messages[0]?.files).toEqual([{ ...card, id: null }]);
  });

  it('never brings a removed card back from a copy that left before the delete', () => {
    const state = loaded([person({ files: [{ ...card, id: null }] })]);
    const late = reduceChat(state, {
      type: 'event',
      event: { type: 'message', chatId: 'c1', assistantId: 'a1', message: person({ files: [card] }) },
    });
    expect(late.messages[0]?.files).toEqual([{ ...card, id: null }]);
    const answer = reduceChat(late, { type: 'merge', messages: [person({ files: [card] })] });
    expect(answer.messages[0]?.files).toEqual([{ ...card, id: null }]);
  });
});

describe('what the page knows of the model', () => {
  const view = (messages: ChatMessage[], seesImages?: boolean) => ({
    chatId: 'c1',
    messages,
    hasEarlier: false,
    summary: null,
    seesImages,
    imagesElsewhere: seesImages === false ? true : undefined,
  });

  it('is read again when a reply fails, as when its model turned out not to see pictures', () => {
    let state = reduceChat(emptyChat, { type: 'loaded', view: view([reply()], true) });
    expect(state.seesImages).toBe(true);
    const failed = reply({ status: 'failed', error: 'Nora’s current model can’t see pictures.' });
    state = reduceChat(state, {
      type: 'event',
      event: { type: 'message', chatId: 'c1', assistantId: 'a1', message: failed },
    });
    expect(state.stale).toBe(true);
    // The chat loaded again says what the server learned.
    state = reduceChat({ ...state, stale: false }, { type: 'loaded', view: view([failed], false) });
    expect(state.seesImages).toBe(false);
    expect(state.imagesElsewhere).toBe(true);
    expect(state.stale).toBe(false);
  });

  it('is read again when the send answer brings the failure, and not again for a failure it knew', () => {
    const failed = reply({ status: 'failed' });
    const state = reduceChat(reduceChat(emptyChat, { type: 'loaded', view: view([reply()], true) }), {
      type: 'merge',
      messages: [failed],
    });
    expect(state.stale).toBe(true);
    const known = reduceChat({ ...state, stale: false }, { type: 'merge', messages: [failed] });
    expect(known.stale).toBe(false);
    const ended = reduceChat(reduceChat(emptyChat, { type: 'loaded', view: view([reply()], true) }), {
      type: 'merge',
      messages: [reply({ status: 'complete', text: 'done' })],
    });
    expect(ended.stale).toBe(false);
  });
});

describe('a computer in use', () => {
  const at = (status: ChatMessage['status'], ...names: string[]) =>
    usesComputer([
      reply({
        status,
        tools: names.map((name, i) => ({ status: 'done' as const, id: String(i), name, offset: 0, summary: '' })),
      }),
    ]);

  it('shows from a call of the computer until the reply goes on to something else or ends', () => {
    expect(at('streaming')).toBe(false);
    expect(at('streaming', 'web_search', 'browser_open')).toBe(true);
    expect(at('streaming', 'computer_run')).toBe(true);
    expect(at('streaming', 'screen_act')).toBe(true);
    expect(at('streaming', 'browser_open', 'web_search')).toBe(false);
    expect(at('complete', 'browser_open')).toBe(false);
  });

  it('is not a call that waits for the person', () => {
    const call = { status: 'waiting' as const, id: 'c', name: 'browser_act', offset: 0, summary: '' };
    expect(usesComputer([reply({ tools: [call] })])).toBe(false);
  });

  it('is not the offer to turn the computer on', () => {
    expect(at('streaming', 'computer_offer')).toBe(false);
  });
});
