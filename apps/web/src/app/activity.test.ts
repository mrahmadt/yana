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
