import type { ChatEvent, ChatView } from '@app/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatSnapshot } from '../api';
import { chatFeed } from './chat-feed';
import type { ChatAction } from './chat-state';

const view: ChatView = { chatId: 'c1', messages: [], hasEarlier: false, summary: null };
const piece = (text: string): ChatEvent => ({
  type: 'delta',
  chatId: 'c1',
  messageId: 'r1',
  attempt: 1,
  offset: 0,
  text,
});

// A load whose answer the test gives when it chooses.
function setUp(loadMs?: number) {
  const answers: { resolve(view: ChatView): void; reject(error: Error): void }[] = [];
  const actions: ChatAction[] = [];
  const feed = chatFeed({
    load: () => new Promise<ChatView>((resolve, reject) => answers.push({ resolve, reject })),
    dispatch: (action) => actions.push(action),
    loadMs,
  });
  const kinds = () =>
    actions.map((action) => (action.type === 'event' ? (action.event as { text: string }).text : action.type));
  return { feed, answers, kinds };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function snapshot(revision: string) {
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  vi.stubGlobal('fetch', async () => Response.json(view, { headers: { 'chat-revision': revision } }));
  return chatSnapshot<ChatView>('/api/assistants/a/chat');
}

describe('chatFeed', () => {
  it('skips a matching load, but recovers a gap and still honors an explicit reload', async () => {
    const { feed, answers, kinds } = setUp();
    feed.load();
    answers[0]?.resolve(await snapshot('one'));
    await settled();
    feed.load('one');
    expect(answers).toHaveLength(1);
    feed.load('two');
    expect(answers).toHaveLength(2);
    feed.load();
    feed.load('two');
    answers[1]?.resolve(await snapshot('two'));
    await settled();
    expect(answers).toHaveLength(3);
    answers[2]?.resolve(view);
    await settled();
    expect(kinds()).toEqual(['loaded', 'loaded', 'loaded']);
  });

  it.each(['same', 'changed', undefined])(
    'checks a subscription while the first read is pending: %s',
    async (opening) => {
      const { feed, answers, kinds } = setUp();
      feed.load();
      feed.load(opening);
      feed.event(piece('a'));
      answers[0]?.resolve(await snapshot('same'));
      await settled();
      expect(kinds()).toEqual(['loaded', 'a']);
      expect(answers).toHaveLength(opening === 'same' ? 1 : 2);
      answers[1]?.resolve(view);
      feed.close();
    },
  );

  it('does not rely on a previous revision after a failed load', async () => {
    const { feed, answers } = setUp();
    feed.load();
    answers[0]?.resolve(await snapshot('same'));
    await settled();
    feed.load();
    feed.load('same');
    answers[1]?.reject(new Error('Lost reply'));
    await settled();
    expect(answers).toHaveLength(3);
    answers[2]?.resolve(view);
    feed.close();
  });

  it('applies an event at once when no chat is loading', () => {
    const { feed, kinds } = setUp();
    feed.event(piece('a'));
    expect(kinds()).toEqual(['a']);
  });

  it('applies the events that arrive while the chat loads after its answer, in their order', async () => {
    const { feed, answers, kinds } = setUp();
    feed.load();
    feed.event(piece('a'));
    feed.event(piece('b'));
    expect(kinds()).toEqual([]);
    answers[0]?.resolve(view);
    await settled();
    feed.event(piece('c'));
    expect(kinds()).toEqual(['loaded', 'a', 'b', 'c']);
  });

  it('runs a load that is asked for meanwhile after the one under way, and goes on when one fails', async () => {
    const { feed, answers, kinds } = setUp();
    feed.load();
    // As when the stream begins while the chat loads: what was read may be older than the stream.
    feed.load();
    feed.load();
    feed.event(piece('a'));
    expect(answers).toHaveLength(1);
    answers[0]?.reject(new Error('No connection'));
    await settled();
    // The events do not wait for the next load; it starts, once, and the events after it wait for it.
    expect(kinds()).toEqual(['load-failed', 'a']);
    expect(answers).toHaveLength(2);
    feed.event(piece('b'));
    answers[1]?.resolve(view);
    await settled();
    expect(kinds()).toEqual(['load-failed', 'a', 'loaded', 'b']);
    expect(answers).toHaveLength(2);
  });

  it('gives up a load that does not answer, so that no event waits longer than that', async () => {
    vi.useFakeTimers();
    const { feed, kinds } = setUp(1000);
    feed.load();
    feed.event(piece('a'));
    await vi.advanceTimersByTimeAsync(999);
    expect(kinds()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(kinds()).toEqual(['load-failed', 'a']);
  });

  it('says nothing once it is closed', async () => {
    const { feed, answers, kinds } = setUp();
    feed.load();
    feed.event(piece('a'));
    feed.close();
    answers[0]?.resolve(view);
    await settled();
    expect(kinds()).toEqual([]);
  });
});
