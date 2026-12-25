import { describe, expect, it } from 'vitest';
import {
  activityOf,
  applyDelta,
  applyTool,
  askedIn,
  type ChatDelta,
  type ChatMessage,
  isUnread,
  laterRead,
  laterReply,
  mentionSpans,
  mentionsIn,
  mergeMessages,
  needsYouOf,
  type ReplyMark,
  stateOf,
  type ToolCall,
} from './chat';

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
  it('takes the reminder copy with the higher snooze revision, in either order', () => {
    const reminder = (revision: number | undefined, snoozedUntil: string | null) =>
      reply({
        text: 'Water the plants',
        status: 'complete',
        routine: { kind: 'reminder', dueAt: '2026-12-16T10:00:00.000Z', timeZone: 'UTC', revision, snoozedUntil },
      });
    const snoozed = reminder(1, '2026-12-16T11:00:00.000Z');
    const cancelled = reminder(2, null);
    expect(mergeMessages([reminder(undefined, null)], [snoozed])[0]).toEqual(snoozed);
    expect(mergeMessages([snoozed], [cancelled])[0]).toEqual(cancelled);
    expect(mergeMessages([cancelled], [snoozed])[0]).toEqual(cancelled);
  });

  it('keeps an ended background ask ended, whichever copy comes last', () => {
    const line = (state: 'running' | 'stopped') =>
      reply({
        status: 'complete',
        tools: [
          {
            id: 't1',
            name: 'ask_assistant',
            offset: 0,
            status: 'done',
            summary: 'Asked Travel in the background',
            ask: { assistantId: 'a1', name: 'Travel', background: { id: 'w:t1', state } },
          },
        ],
      });
    const state = (messages: ChatMessage[]) => messages[0]?.tools[0]?.ask?.background?.state;
    expect(state(mergeMessages([line('running')], [line('stopped')]))).toBe('stopped');
    expect(state(mergeMessages([line('stopped')], [line('running')]))).toBe('stopped');
  });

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

describe('mergeMessages with an ended reply', () => {
  it('keeps the decision on a work proposal across late events and additional memory lines', () => {
    const offer: ToolCall = {
      id: 'offer',
      name: 'routine',
      offset: 0,
      status: 'done',
      summary: 'Review',
      proposal: {
        id: 'card',
        assistantId: 'a',
        timeZone: 'UTC',
        after: {
          name: null,
          message: 'News',
          schedule: { date: '2099-01-01', time: '08:00', repeat: null, next: ['2099-01-01T08:00:00.000Z'] },
          onlyWhenNeeded: false,
          endAfterReport: false,
          paused: false,
          done: false,
        },
      },
    };
    const resolved: ToolCall = {
      ...offer,
      summary: 'Saved',
      proposal: offer.proposal && { ...offer.proposal, decision: 'saved', routineId: 'task' },
    };
    const added: ToolCall = { id: 'l1', name: 'learned', offset: 0, status: 'done', summary: 'Remembered' };
    const ended = (...tools: ToolCall[]) => reply({ status: 'complete', tools });
    for (const [a, b] of [
      [ended(offer), ended(resolved)],
      [ended(resolved), ended(offer)],
      [ended(offer, added), ended(resolved)],
      [ended(resolved), ended(offer, added)],
    ] as const) {
      const [message] = mergeMessages([a], [b]);
      expect(message?.tools[0]).toEqual(resolved);
      expect(message?.tools.length).toBe(Math.max(a.tools.length, b.tools.length));
    }
  });

  it('takes the copy of an ended reply that has more calls, in either order', () => {
    const ended = reply({ text: 'Hi', status: 'complete' });
    const learned = reply({
      text: 'Hi',
      status: 'complete',
      tools: [{ id: 'l1', name: 'learned', offset: 2, status: 'done', summary: 'Remembered: x' }],
    });
    expect(mergeMessages([ended], [learned])[0]).toEqual(learned);
    expect(mergeMessages([learned], [ended])[0]).toEqual(learned);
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

const call = (over: Partial<ToolCall> = {}): ToolCall => ({
  id: 't1',
  name: 'remember',
  offset: 0,
  status: 'running',
  summary: 'Saving to memory…',
  ...over,
});
const toolEvent = (over: Partial<ToolCall> = {}, attempt = 1) =>
  ({ type: 'tool', chatId: 'c1', messageId: 'r1', attempt, call: call(over) }) as const;

describe('applyTool', () => {
  it('adds a call, and brings it up to date, but never back to running', () => {
    let messages = applyTool([reply({ text: 'abc' })], toolEvent({ offset: 3 })).messages;
    expect(messages[0]?.tools).toEqual([call({ offset: 3 })]);
    const done = call({ offset: 3, status: 'done', summary: 'Saved to memory: x' });
    messages = applyTool(messages, toolEvent(done)).messages;
    messages = applyTool(messages, toolEvent({ offset: 3 })).messages;
    expect(messages[0]?.tools).toEqual([done]);
  });

  it('keeps two calls at the same place in the order they were made', () => {
    let messages = applyTool([reply()], toolEvent({ id: 't1' })).messages;
    messages = applyTool(messages, toolEvent({ id: 't2' })).messages;
    expect(messages[0]?.tools.map((item) => item.id)).toEqual(['t1', 't2']);
  });

  it('reports a gap for a call past the text, or of a try the page does not know, and ignores an earlier try', () => {
    expect(applyTool([reply({ text: 'ab' })], toolEvent({ offset: 3 })).gap).toBe(true);
    expect(applyTool([reply()], toolEvent({}, 2)).gap).toBe(true);
    const again = [reply({ attempt: 2 })];
    expect(applyTool(again, toolEvent({}, 1))).toEqual({ messages: again, gap: false });
  });
});

describe('mergeMessages with tool calls', () => {
  it('keeps the calls of both copies of a reply that is still being written, whichever has more text', () => {
    const loaded = reply({ text: 'abc', tools: [call({ status: 'done', summary: 'Saved' })] });
    const live = reply({ text: 'abcdef', tools: [call(), call({ id: 't2', offset: 6 })] });
    const [merged] = mergeMessages([live], [loaded]);
    expect(merged?.text).toBe('abcdef');
    expect(merged?.tools).toEqual([call({ status: 'done', summary: 'Saved' }), call({ id: 't2', offset: 6 })]);
  });
  it('never takes a call back to waiting for approval once it was answered', () => {
    const approval = { id: 'a1', action: 'run a practice action' };
    const waiting = reply({ text: 'a', tools: [call({ status: 'waiting', approval })] });
    const allowed = reply({ text: 'a', tools: [call({ approval })] });
    expect(mergeMessages([waiting], [allowed])[0]?.tools).toEqual([call({ approval })]);
    expect(mergeMessages([allowed], [waiting])[0]?.tools).toEqual([call({ approval })]);
    // A call shown as running before its card arrived gives way to the card.
    expect(mergeMessages([reply({ text: 'a', tools: [call()] })], [waiting])[0]?.tools).toEqual(waiting.tools);
  });
});

describe('assistant activity and unread', () => {
  const mark = (seq: number, attempt: number, status: ReplyMark['status']): ReplyMark => ({
    id: `m${seq}`,
    seq,
    attempt,
    status,
  });

  it('reads the activity from the newest reply', () => {
    expect(activityOf(null)).toBe('ready');
    expect(activityOf(mark(2, 1, 'streaming'))).toBe('working');
    expect(activityOf(mark(2, 1, 'complete'))).toBe('ready');
    expect(activityOf(mark(2, 1, 'failed'))).toBe('couldnt-finish');
    expect(activityOf(mark(2, 1, 'stopped'))).toBe('paused');
  });

  it('says Needs you, over Working, while a call of the streaming reply waits for approval', () => {
    expect(stateOf({ ...mark(2, 1, 'streaming'), needsYou: true })).toBe('needs-you');
    expect(stateOf(mark(2, 1, 'streaming'))).toBe('working');
    expect(stateOf({ ...mark(2, 1, 'stopped'), needsYou: true })).toBe('paused');
    const waiting = { status: 'waiting' as const, id: 'c', name: 'practice_action', offset: 0, summary: '' };
    expect(needsYouOf({ status: 'streaming', tools: [waiting] })).toBe(true);
    expect(needsYouOf({ status: 'stopped', tools: [waiting] })).toBe(false);
    expect(needsYouOf({ status: 'streaming', tools: [{ ...waiting, status: 'running' }] })).toBe(false);
  });

  it('shows Needs you while a routine asks, and only moves its card on', () => {
    expect(stateOf(mark(2, 1, 'complete'), true)).toBe('needs-you');
    const card = (status: ToolCall['status']) =>
      reply({
        status: 'complete',
        routine: { kind: 'asks', routineId: 'r', runId: 'u', name: null, timeZone: 'UTC' },
        tools: [{ id: 'c', name: 'vault_request', offset: 0, summary: '', status, approval: { id: 'a', action: '' } }],
      });
    const statusOf = (messages: ChatMessage[]) => messages[0]?.tools[0]?.status;
    expect(statusOf(mergeMessages([card('waiting')], [card('running')]))).toBe('running');
    expect(statusOf(mergeMessages([card('running')], [card('waiting')]))).toBe('running');
    expect(statusOf(mergeMessages([card('running')], [card('done')]))).toBe('done');
  });

  it('never lets an older reply, an older try or a repeated event go back', () => {
    const done = mark(4, 1, 'complete');
    expect(laterReply(done, mark(2, 1, 'streaming'))).toBe(done);
    expect(laterReply(done, mark(4, 1, 'streaming'))).toBe(done);
    expect(laterReply(mark(4, 1, 'failed'), mark(4, 2, 'streaming'))).toEqual(mark(4, 2, 'streaming'));
    expect(laterReply(mark(4, 2, 'streaming'), mark(4, 1, 'failed'))).toEqual(mark(4, 2, 'streaming'));
    expect(laterReply(mark(4, 1, 'streaming'), done)).toBe(done);
    expect(laterReply(null, done)).toBe(done);
    expect(laterRead({ seq: 4, attempt: 2 }, { seq: 4, attempt: 1 })).toEqual({ seq: 4, attempt: 2 });
  });

  it('counts an ended reply after the last one seen, and a later try of a seen one', () => {
    expect(isUnread(null, { seq: 0, attempt: 0 })).toBe(false);
    expect(isUnread(mark(4, 1, 'complete'), { seq: 2, attempt: 1 })).toBe(true);
    expect(isUnread(mark(4, 1, 'complete'), { seq: 4, attempt: 1 })).toBe(false);
    expect(isUnread(mark(4, 2, 'complete'), { seq: 4, attempt: 1 })).toBe(true);
    expect(isUnread(mark(4, 1, 'failed'), { seq: 2, attempt: 1 })).toBe(true);
    expect(isUnread(mark(4, 1, 'stopped'), { seq: 2, attempt: 1 })).toBe(false);
    expect(isUnread(mark(4, 1, 'streaming'), { seq: 2, attempt: 1 })).toBe(false);
  });
});

describe('mergeMessages and Keep going', () => {
  it('keeps the copy without Keep going, in either order, within one try', () => {
    const offered = reply({ status: 'complete', text: 'Part one', continuable: true });
    const taken = { ...offered, continuable: false };
    expect(mergeMessages([offered], [taken])[0]?.continuable).toBe(false);
    expect(mergeMessages([taken], [offered])[0]?.continuable).toBe(false);
  });
});

describe('mergeMessages and messages that wait', () => {
  it('lets a waiting message only stop waiting, in either order', () => {
    const waiting = { ...question, id: 'q2', seq: 3, delivery: 'waiting' as const };
    const joined = { ...waiting, delivery: 'joined' as const };
    const answered = { ...waiting, delivery: null };
    expect(mergeMessages([waiting], [joined])[0]?.delivery).toBe('joined');
    expect(mergeMessages([joined], [waiting])[0]?.delivery).toBe('joined');
    expect(mergeMessages([answered], [waiting])[0]?.delivery).toBeNull();
  });
});

describe('mergeMessages and a message answered after it waited', () => {
  it('keeps it answered in either order', () => {
    const waiting = { ...question, id: 'q3', seq: 4, delivery: 'waiting' as const };
    const answered = { ...waiting, delivery: null };
    expect(mergeMessages([waiting], [answered])[0]?.delivery).toBeNull();
    expect(mergeMessages([answered], [waiting])[0]?.delivery).toBeNull();
  });
});

describe('askedIn', () => {
  const labels = ['Nora', 'Travel', 'Money'];

  it('gives the members a message asks, with every member for @everyone at its place', () => {
    expect(askedIn('@Travel and @nora, please', labels)).toEqual([1, 0]);
    expect(askedIn('What do you think, @Everyone?', labels)).toEqual([0, 1, 2]);
    expect(askedIn('@Money first, then @everyone. And @Travel?', labels)).toEqual([2, 0, 1]);
    expect(askedIn('Hello everyone, write to all@everyone.example', labels)).toEqual([]);
  });

  it('takes a member called everyone as that member', () => {
    expect(askedIn('@everyone hello', ['Nora', 'Everyone'])).toEqual([1]);
  });
});

describe('mentionSpans', () => {
  it('says where each name starts and ends, every time it is named', () => {
    expect(mentionSpans('@nora, ask @Travel (2) or @Nora', ['Nora', 'Travel', 'Travel (2)'])).toEqual([
      { index: 0, from: 0, to: 5 },
      { index: 2, from: 11, to: 22 },
      { index: 0, from: 26, to: 31 },
    ]);
  });
});

describe('mentionsIn', () => {
  const labels = ['Nora', 'Travel', 'Travel (2)', 'مها'];

  it('finds the names anywhere in the message, in the order named, each once', () => {
    expect(mentionsIn('@Travel find a flight, and @nora check my calendar. @Travel, the 14th.', labels)).toEqual([
      1, 0,
    ]);
    expect(mentionsIn('What do you think, @Nora?', labels)).toEqual([0]);
    expect(mentionsIn('(@Travel) and @مها، من فضلك', labels)).toEqual([1, 3]);
  });

  it('takes the longest name that fits', () => {
    expect(mentionsIn('@Travel (2) what about trains?', labels)).toEqual([2]);
    expect(mentionsIn('@Travel (3) what about trains?', labels)).toEqual([1]);
  });

  it('leaves out a name inside a longer word, an address and a name that is no member', () => {
    expect(mentionsIn('@Traveler and @Noras', labels)).toEqual([]);
    expect(mentionsIn('Write to me@nora.example or omar@Travel', labels)).toEqual([]);
    expect(mentionsIn('@Money and @ Nora', labels)).toEqual([]);
    expect(mentionsIn('No names here', labels)).toEqual([]);
  });
});
