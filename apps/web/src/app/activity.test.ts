import type { AssistantView } from '@app/contracts';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { chatSnapshot } from '../api';
import { heard, readAssistants, refreshActivity, sawReply, withEvents } from './activity';
import { sidebarQuery } from './data';

const assistant = (over: Partial<AssistantView> = {}): AssistantView => ({
  id: 'a1',
  spaceId: 's1',
  name: 'Kite',
  personality: null,
  kite: 'delta-sky',
  photo: null,
  voice: null,
  about: '',
  isMain: true,
  chatId: 'c1',
  newest: { id: 'r1', seq: 4, attempt: 1, status: 'complete' },
  read: { seq: 2, attempt: 1 },
  ...over,
});

describe('assistant activity', () => {
  it('has the phone app watch the saved places again when they change', () => {
    const call = vi.fn(async () => null);
    vi.stubGlobal('window', { yanaPhone: { call } });
    heard(new QueryClient(), { type: 'places' });
    vi.unstubAllGlobals();
    expect(call).toHaveBeenCalledExactlyOnceWith('places-changed');
  });
  it('does not mark a chat as new for an answer that the main assistant asked for', () => {
    const asked = assistant({ id: 'asked', chatId: 'c-asked', read: { seq: 4, attempt: 1 } });
    withEvents([asked]);
    heard(new QueryClient(), {
      type: 'message',
      chatId: 'c-asked',
      assistantId: 'asked',
      message: {
        id: 'm5',
        seq: 5,
        role: 'assistant',
        text: 'SV263.',
        routine: { kind: 'ask', askId: 'x', fromId: 'nora', fromName: 'Nora', task: 'Flights?' },
        status: 'complete',
        attempt: 1,
        error: null,
        tools: [],
        sources: [],
        continuable: false,
        delivery: null,
        createdAt: '2026-12-21T09:00:00Z',
      },
    });
    expect(withEvents([asked])[0]?.routineSeq ?? 0).toBe(0);
  });

  it('keeps the newest message of each chat for the side menu, and drops it with a reset', () => {
    const client = new QueryClient();
    const said = assistant({
      id: 'said',
      chatId: 'c-said',
      last: { seq: 4, role: 'assistant', text: 'Old.', at: '1' },
    });
    client.setQueryData(['assistants', 's1'], [said]);
    const last = () => client.getQueryData<AssistantView[]>(['assistants', 's1'])?.[0]?.last;
    const message = { id: 'u5', seq: 5, role: 'user' as const, text: 'Hello', status: 'complete' as const, attempt: 1 };
    const rest = { error: null, tools: [], sources: [], continuable: false, delivery: null, createdAt: '2' };
    const tell = (over: object) =>
      heard(client, {
        type: 'message',
        chatId: 'c-said',
        assistantId: 'said',
        message: { ...message, ...rest, ...over },
      });
    tell({});
    expect(last()).toEqual({ seq: 5, role: 'user', text: 'Hello', at: '2' });
    // A reply that has no words yet does not take its place; one that arrives late does not either.
    tell({ id: 'r6', seq: 6, role: 'assistant', text: '', status: 'streaming' });
    tell({ id: 'r3', seq: 3, role: 'assistant', text: 'Late.' });
    expect(last()?.text).toBe('Hello');
    tell({ id: 'r6', seq: 6, role: 'assistant', text: 'Hi.' });
    expect(last()).toMatchObject({ seq: 6, role: 'assistant', text: 'Hi.' });
    heard(client, { type: 'reset', chatId: 'c-said', assistantId: 'said', deletedThrough: 6, keep: 0 });
    expect(last()).toBeUndefined();
  });

  it('shows and clears the computer Problem mark of one assistant in the lists', () => {
    const client = new QueryClient();
    client.setQueryData(['assistants', 's1'], [assistant({ id: 'a1' }), assistant({ id: 'a2', isMain: false })]);
    heard(client, { type: 'computer', assistantId: 'a2', problem: true });
    const marks = () => client.getQueryData<AssistantView[]>(['assistants', 's1'])?.map((each) => each.computerProblem);
    expect(marks()).toEqual([undefined, true]);
    heard(client, { type: 'computer', assistantId: 'a2', problem: false });
    expect(marks()).toEqual([undefined, undefined]);
  });

  it('merges reminder reads separately and does not revive them after resetting the chat', () => {
    const old = assistant({ id: 'routine-test', routineSeq: 10, read: { seq: 2, attempt: 1, routineSeq: 10 } });
    withEvents([old]);
    const fresh = assistant({ id: old.id, routineSeq: 9, read: { seq: 4, attempt: 1 } });
    expect(withEvents([fresh])[0]).toMatchObject({ routineSeq: 10, read: { seq: 4, routineSeq: 10 } });
    withEvents([{ ...fresh, deletedThrough: 10 }]);
    expect(withEvents([old])[0]?.routineSeq).toBe(0);
  });

  it.each(['same', 'changed', undefined])(
    'checks the list still loading when the stream opens: %s',
    async (opening) => {
      const client = new QueryClient();
      const answer = Promise.withResolvers<Response>();
      const before = assistant({ id: 'waiting', name: 'Before' });
      const after = { ...before, name: 'After' };
      const requests: string[] = [];
      vi.stubGlobal('sessionStorage', { getItem: () => null });
      vi.stubGlobal('fetch', async (_path: string, options: RequestInit) => {
        requests.push(new Headers(options.headers).get('chat-revision') ?? '');
        return requests.length === 1
          ? answer.promise
          : Response.json([after], { headers: { 'chat-revision': 'changed' } });
      });
      const list = new QueryObserver(client, {
        queryKey: ['assistants', 'space'],
        ...sidebarQuery(() => readAssistants('space')),
      });
      const unsubscribe = list.subscribe(() => {});
      try {
        const refresh = refreshActivity(client, opening);
        answer.resolve(Response.json([before], { headers: { 'chat-revision': 'same' } }));
        await refresh;
        expect(list.getCurrentResult().data?.[0]?.name).toBe(opening === 'same' ? 'Before' : 'After');
        expect(requests).toEqual(opening === 'same' ? ['1'] : ['1', '1']);
        // A second renewal at the same revision must also recognize the result of a refresh.
        await refreshActivity(client, opening === 'same' ? 'same' : 'changed');
        expect(requests).toHaveLength(opening === 'same' ? 1 : 2);
      } finally {
        unsubscribe();
        vi.unstubAllGlobals();
      }
    },
  );

  it('skips current marks but refreshes unverified copies and later changes', async () => {
    const client = new QueryClient();
    const scope = { userId: 'sam', spaceId: 'work' };
    const marks = ['saved-replies', scope, 'marks'];
    const copies = ['saved-replies', scope, 'copies'];
    vi.stubGlobal('sessionStorage', { getItem: () => null });
    vi.stubGlobal('fetch', async () => Response.json([], { headers: { 'chat-revision': 'one' } }));
    try {
      await client.fetchQuery({
        queryKey: marks,
        ...sidebarQuery(() => chatSnapshot('/api/spaces/work/saved-replies/marks')),
      });
      client.setQueryData(copies, []);
      await refreshActivity(client, 'one');
      expect(client.getQueryState(marks)?.isInvalidated).toBe(false);
      expect(client.getQueryState(copies)?.isInvalidated).toBe(true);
      await refreshActivity(client, 'two');
      expect(client.getQueryState(marks)?.isInvalidated).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('drops an old reply after a reset, even if an earlier sidebar load arrives later', () => {
    const old = assistant({ id: 'reset-test' });
    withEvents([old]);
    expect(withEvents([{ ...old, newest: null, deletedThrough: 4 }])[0]?.newest).toBeNull();
    expect(withEvents([old])[0]?.newest).toBeNull();
    const next = { id: 'next', seq: 8, attempt: 1, status: 'streaming' as const };
    expect(withEvents([{ ...old, newest: next }])[0]?.newest).toEqual(next);
  });

  it('keeps what was seen when a list that left the server earlier arrives later', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['assistants', 's1'], [assistant()]);
    sawReply(queryClient, 'a1', { seq: 4, attempt: 1 });
    expect(queryClient.getQueryData<AssistantView[]>(['assistants', 's1'])?.[0]?.read).toEqual({ seq: 4, attempt: 1 });
    // The older answer, and one without the assistant (deleted meanwhile), take nothing back and bring nothing back.
    expect(withEvents([assistant()])[0]?.read).toEqual({ seq: 4, attempt: 1 });
    expect(withEvents([])).toEqual([]);
    // A newer reply in the list stays newer.
    const newer = withEvents([assistant({ newest: { id: 'r2', seq: 6, attempt: 1, status: 'streaming' } })])[0];
    expect(newer?.newest).toMatchObject({ id: 'r2', status: 'streaming' });
  });
});
