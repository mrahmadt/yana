import type { AssistantView } from '@app/contracts';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { sawReply, withEvents } from './activity';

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
  it('merges reminder reads separately and does not revive them after resetting the chat', () => {
    const old = assistant({ id: 'routine-test', routineSeq: 10, read: { seq: 2, attempt: 1, routineSeq: 10 } });
    withEvents([old]);
    const fresh = assistant({ id: old.id, routineSeq: 9, read: { seq: 4, attempt: 1 } });
    expect(withEvents([fresh])[0]).toMatchObject({ routineSeq: 10, read: { seq: 4, routineSeq: 10 } });
    withEvents([{ ...fresh, deletedThrough: 10 }]);
    expect(withEvents([old])[0]?.routineSeq).toBe(0);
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
