import type { AssistantView, ChatMessage, GroupView, ToolCall } from '@app/contracts';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Teller } from '../desktop/news';

const told: Teller[] = [];
vi.mock('../desktop/news', async (original) => ({
  ...(await original<typeof import('../desktop/news')>()),
  tellNews: (teller: Teller) => told.push(teller),
}));
const groups = [{ id: 'g1', spaceId: 's1', name: 'Trip planning' }] as GroupView[];
vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  api: () => Promise.resolve(groups),
}));
const { heard, readGroups, withEvents } = await import('./activity');

const message = (over: Partial<ChatMessage>): ChatMessage => ({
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
  assistantId: 'nora',
  createdAt: '2026-12-23T09:00:00Z',
  ...over,
});

describe('what Yana Desktop is asked to tell', () => {
  const client = new QueryClient();
  const inGroup = (over: Partial<ChatMessage>) =>
    heard(client, { type: 'group-message', chatId: 'cg', groupId: 'g1', message: message(over) });
  const call = (over: Partial<ToolCall>, messageId: string, attempt = 1) =>
    heard(client, {
      type: 'tool',
      chatId: 'cg',
      messageId,
      attempt,
      call: { id: 't1', name: 'x', offset: 0, ...over } as ToolCall,
    });
  beforeEach(async () => {
    await readGroups('s1');
    client.setQueryData(
      ['assistants', 's1'],
      [
        {
          id: 'nora',
          spaceId: 's1',
          name: 'Nora',
          kite: 'delta-sky',
          photo: null,
          chatId: 'c-nora',
          newest: null,
          read: { seq: 0, attempt: 0 },
        },
      ],
    );
  });
  afterEach(() => {
    told.length = 0;
  });

  it('tells each member’s finished reply in a group once, also when they write at once', () => {
    inGroup({ id: 'r1' });
    inGroup({ id: 'r2', seq: 3, assistantId: 'gone' });
    inGroup({ id: 'r1', status: 'complete', text: 'One.' });
    inGroup({ id: 'r2', seq: 3, assistantId: 'gone', status: 'complete', text: 'Two.' });
    inGroup({ id: 'r1', status: 'complete', text: 'One.' });
    const group = { id: 'g1', name: 'Trip planning' };
    const picture = expect.stringMatching(/delta-sky|^data:image\/svg/);
    expect(told).toEqual([
      { assistantId: 'nora', spaceId: 's1', name: 'Nora', group, news: 'replied', text: 'One.', picture },
      { assistantId: 'gone', spaceId: 's1', name: null, group, news: 'replied', text: 'Two.' },
    ]);
  });

  it('tells a group reply that needs the person, and one that failed; not a stopped one or the person’s own', () => {
    inGroup({ id: 'r3' });
    call({ status: 'waiting' }, 'r3');
    call({ status: 'waiting' }, 'r3');
    inGroup({ id: 'r3', status: 'failed' });
    inGroup({ id: 'r4' });
    inGroup({ id: 'r4', status: 'stopped' });
    inGroup({ id: 'u1', role: 'user', status: 'complete', text: 'Hi' });
    expect(told.map(({ news }) => news)).toEqual(['needs-you', 'couldnt-finish']);
  });

  it('tells a second try of a group reply, and each time it needs the person', () => {
    inGroup({ id: 'r5' });
    inGroup({ id: 'r5', status: 'failed' });
    inGroup({ id: 'r5', attempt: 2 });
    call({ status: 'waiting' }, 'r5', 1);
    call({ status: 'waiting' }, 'r5', 2);
    call({ status: 'running', approval: { id: 'p1', action: 'Send', decision: 'allowed' } }, 'r5', 2);
    call({ status: 'waiting' }, 'r5', 2);
    inGroup({ id: 'r5', attempt: 2, status: 'complete', text: 'Done.' });
    expect(told.map(({ news }) => news)).toEqual(['couldnt-finish', 'needs-you', 'needs-you', 'replied']);
  });

  it('tells a video that came in a group, or could not be made, and a job after which the member waits', () => {
    const routine = (id: string, over: object) =>
      inGroup({ id, status: 'complete', text: 'A kite.', routine: { videoId: id, name: 'kite', ...over } as never });
    routine('v1', { kind: 'video' });
    routine('v2', { kind: 'video', failed: 'Refused' });
    routine('j1', { kind: 'job' });
    routine('j2', { kind: 'job', waits: true });
    expect(told.map(({ news }) => news)).toEqual(['replied', 'couldnt-finish', 'waiting']);
  });
  it('tells a reminder and a routine’s card in a group once, not when they are snoozed or answered', () => {
    const routine = (id: string, kind: string, over: object, status?: string) =>
      inGroup({
        id,
        status: 'complete',
        text: 'Pack',
        routine: { kind, ...over } as never,
        tools: status ? [{ id: 't1', name: 'x', offset: 0, status } as ToolCall] : [],
      });
    routine('m1', 'reminder', {});
    routine('m1', 'reminder', { revision: 1 });
    routine('m2', 'asks', {}, 'waiting');
    routine('m2', 'asks', {}, 'done');
    routine('m3', 'work', {});
    routine('m4', 'failure', { paused: false });
    routine('m5', 'failure', { paused: true });
    expect(told).toMatchObject([
      { news: 'reminder', messageId: 'm1' },
      { news: 'needs-you' },
      { news: 'result', messageId: 'm3', text: 'Pack' },
      { news: 'couldnt-finish' },
    ]);
  });
  it('tells of a group the page does not know, in the space of the one who wrote', () => {
    for (const status of ['streaming', 'complete'] as const)
      heard(client, { type: 'group-message', chatId: 'cx', groupId: 'gx', message: message({ id: 'r6', status }) });
    expect(told).toMatchObject([{ name: 'Nora', spaceId: 's1', group: { id: 'gx', name: null }, news: 'replied' }]);
  });

  it('tells a reminder once, not when it is snoozed, and again when it is sent again', () => {
    const reminder = (seq: number, over: { revision?: number; snoozed?: boolean } = {}) =>
      heard(client, {
        type: 'message',
        chatId: 'c-ada',
        assistantId: 'ada',
        message: message({
          id: `m${seq}`,
          seq,
          status: 'complete',
          text: 'Buy milk',
          routine: { kind: 'reminder', dueAt: '2026-12-24T09:00:00Z', timeZone: 'UTC', ...over },
        }),
      });
    reminder(5);
    reminder(5);
    reminder(5, { revision: 1 });
    reminder(5, { revision: 2 });
    expect(told).toMatchObject([{ assistantId: 'ada', news: 'reminder', text: 'Buy milk' }]);
    reminder(6, { snoozed: true });
    expect(told).toHaveLength(2);
  });

  it('tells a routine’s result once, and a failure only when it paused the routine', () => {
    const came = (seq: number, routine: object, text = '') =>
      heard(client, {
        type: 'message',
        chatId: 'c-eve',
        assistantId: 'eve',
        message: message({ id: `w${seq}`, seq, status: 'complete', text, routine: routine as never }),
      });
    came(5, { kind: 'work', name: 'Prices' }, 'The price dropped.');
    came(5, { kind: 'work', name: 'Prices' }, 'The price dropped.');
    came(6, { kind: 'failure', paused: false });
    came(7, { kind: 'failure', paused: true });
    came(7, { kind: 'failure', paused: true });
    came(8, { kind: 'account', name: 'Notes', needs: 'key' });
    came(8, { kind: 'account', name: 'Notes', needs: 'key' });
    expect(told).toMatchObject([
      { assistantId: 'eve', news: 'result', text: 'The price dropped.', messageId: 'w5' },
      { assistantId: 'eve', news: 'couldnt-finish' },
      { assistantId: 'eve', news: 'needs-you' },
    ]);
  });

  it('tells once that an assistant waits for the person after job upon job, not of a job it answers', () => {
    const job = { kind: 'job' as const, jobId: 'j', command: 'make', exitCode: 0, output: '', startedAt: '1' };
    const ended = (seq: number, waits?: true) =>
      heard(client, {
        type: 'message',
        chatId: 'c-nora',
        assistantId: 'nora',
        message: message({ id: `n${seq}`, seq, status: 'complete', routine: { ...job, ...(waits && { waits }) } }),
      });
    ended(20);
    ended(22, true);
    ended(22, true);
    expect(told).toMatchObject([{ assistantId: 'nora', spaceId: 's1', name: 'Nora', news: 'waiting' }]);
    // A list that was loaded with the notice already shows it.
    withEvents(
      client.getQueryData<AssistantView[]>(['assistants', 's1'])?.map((a) => ({ ...a, routineSeq: 24 })) ?? [],
    );
    ended(24, true);
    expect(told).toHaveLength(1);
  });
});
