import {
  type AssistantActivity,
  type AssistantView,
  type ChatEvent,
  laterRead,
  laterReply,
  type ReadMark,
  type ReplyMark,
} from '@app/contracts';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { type AccessPause, listenToChats } from '../chat/events';
import { playDone } from '../components/kite';
import { useSession } from '../hooks';
import { i18n } from '../i18n';

// The words for what an assistant is doing, which its moving kite or outline only adds to. `state`: the same, as one
// item of a list of states (the sidebar's names for screen readers).
const ACTIVITY_KEYS = {
  working: 'working',
  'couldnt-finish': 'couldntFinish',
  paused: 'paused',
} as const satisfies Partial<Record<AssistantActivity, string>>;
export function activityWords(activity: AssistantActivity): string | null {
  return activity === 'ready' ? null : i18n.t(`activity.${ACTIVITY_KEYS[activity]}`);
}
export function activityState(activity: AssistantActivity): string | null {
  return activity === 'ready' ? null : i18n.t(`sidebar.state.${ACTIVITY_KEYS[activity]}`);
}

// What the events have said of each assistant since the page opened. A list that is loaded is merged with it, so an
// answer that left the server before an event arrived does not take the event back.
const known = new Map<string, Pick<AssistantView, 'chatId' | 'newest' | 'read'>>();

// One assistant with what is known of it: the newest reply and what was seen only move forward, so an event that
// arrives late or again (learning tells a finished reply again) changes nothing.
function withKnown(assistant: AssistantView): AssistantView {
  const seen = known.get(assistant.id);
  if (!seen) return assistant;
  return {
    ...assistant,
    chatId: assistant.chatId ?? seen.chatId,
    newest: seen.newest ? laterReply(assistant.newest, seen.newest) : assistant.newest,
    read: laterRead(assistant.read, seen.read),
  };
}

// A list of assistants as the server gave it, with what the events have said since; what the list has that is newer
// is kept as known too, so that a later event is compared with it. Its members are the server's.
export function withEvents(list: AssistantView[]): AssistantView[] {
  return list.map((assistant) => {
    const merged = withKnown(assistant);
    learn(merged.id, { chatId: merged.chatId, newest: merged.newest ?? undefined, read: merged.read });
    return merged;
  });
}

function learn(assistantId: string, change: Partial<Pick<AssistantView, 'chatId' | 'newest' | 'read'>>) {
  const seen = known.get(assistantId) ?? { chatId: null, newest: null, read: { seq: 0, attempt: 0 } };
  known.set(assistantId, {
    chatId: seen.chatId ?? change.chatId ?? null,
    newest: change.newest ? laterReply(seen.newest, change.newest) : seen.newest,
    read: change.read ? laterRead(seen.read, change.read) : seen.read,
  });
}

// Puts what is known of an assistant into the lists that pages have loaded, without loading them again.
function update(queryClient: QueryClient, assistantId: string) {
  for (const [key, list] of queryClient.getQueriesData<AssistantView[]>({ queryKey: ['assistants'] })) {
    if (!list?.some((assistant) => assistant.id === assistantId)) continue;
    queryClient.setQueryData<AssistantView[]>(
      key,
      list.map((assistant) => (assistant.id === assistantId ? withKnown(assistant) : assistant)),
    );
  }
}

// The person saw a reply, as the server answered when the chat said so.
export function sawReply(queryClient: QueryClient, assistantId: string, read: ReadMark) {
  learn(assistantId, { read });
  update(queryClient, assistantId);
}

function heard(queryClient: QueryClient, event: ChatEvent) {
  if (event.type === 'read') {
    learn(event.assistantId, { chatId: event.chatId, read: event.read });
  } else if (event.type === 'message' && event.message.role === 'assistant') {
    const { message } = event;
    // Try again can replace a saved answer under the same message ID.
    if (message.attempt > 1 && message.status === 'streaming' && !message.text)
      void queryClient.invalidateQueries({ queryKey: ['saved-replies'] });
    const mark: ReplyMark = { id: message.id, seq: message.seq, attempt: message.attempt, status: message.status };
    const was = known.get(event.assistantId)?.newest ?? listed(queryClient, event.assistantId)?.newest ?? null;
    learn(event.assistantId, { chatId: event.chatId, newest: mark });
    const now = known.get(event.assistantId)?.newest;
    // Done plays only when this page saw the reply being written and then finish.
    if (was?.status === 'streaming' && now?.status === 'complete' && was.id === now.id && was.attempt === now.attempt)
      playDone(event.assistantId);
  } else return;
  update(queryClient, event.assistantId);
}

function listed(queryClient: QueryClient, assistantId: string): AssistantView | undefined {
  for (const [, list] of queryClient.getQueriesData<AssistantView[]>({ queryKey: ['assistants'] })) {
    const found = list?.find((assistant) => assistant.id === assistantId);
    if (found) return found;
  }
  return undefined;
}

// Keeps what each assistant is doing up to date from the events of the person's chats, without loading the lists
// (and their photos) again; only when the stream starts again, since events may have been missed. Rendered once, by
// the app's frame, once the person is let in.
export function ActivityFeed({ onPause }: { onPause: (pause: AccessPause | null) => void }) {
  const queryClient = useQueryClient();
  const { refetch } = useSession();
  useEffect(
    () =>
      listenToChats({
        onOpen: () => {
          onPause(null);
          void queryClient.invalidateQueries({ queryKey: ['assistants'] });
          void queryClient.invalidateQueries({ queryKey: ['saved-replies'] });
        },
        onPause,
        onAuthRequired: () => {
          onPause(null);
          void refetch();
          void queryClient.invalidateQueries({ queryKey: ['me'] });
        },
        onEvent: (event) => heard(queryClient, event),
      }),
    [queryClient, onPause, refetch],
  );
  return null;
}
