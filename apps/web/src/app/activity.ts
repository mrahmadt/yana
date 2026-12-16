import {
  type AssistantActivity,
  type AssistantView,
  type ChatEvent,
  laterRead,
  laterReply,
  type ReplyMark,
} from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { listenToChats } from '../chat/events';
import { playDone } from '../components/kite';

// The words for what an assistant is doing, which its moving kite or outline only adds to.
export const ACTIVITY_WORDS: Record<AssistantActivity, string | null> = {
  ready: null,
  working: 'Working…',
  'couldnt-finish': 'Couldn’t finish',
  paused: 'Paused',
};

// One assistant with an event of its chat: the newest reply and what was seen only move forward, so an event that
// arrives late or again (learning tells a finished reply again) changes nothing. Done plays only when this page saw
// the reply being written and then finish.
function applied(assistant: AssistantView, event: ChatEvent): AssistantView {
  if (event.type === 'read') return { ...assistant, read: laterRead(assistant.read, event.read) };
  if (event.type !== 'message') return assistant;
  const { message } = event;
  const mark: ReplyMark = { id: message.id, seq: message.seq, attempt: message.attempt, status: message.status };
  const newest = laterReply(assistant.newest, mark);
  const was = assistant.newest;
  if (
    was?.status === 'streaming' &&
    newest.status === 'complete' &&
    was.id === newest.id &&
    was.attempt === newest.attempt
  )
    playDone(assistant.id);
  return { ...assistant, chatId: assistant.chatId ?? event.chatId, newest };
}

// Keeps what each assistant is doing up to date in the assistants lists that pages have loaded, from the events of
// the person's chats, without loading the lists (and their photos) again; only when the stream starts again, since
// events may have been missed. Used once, by the app's frame.
export function useAssistantActivity() {
  const queryClient = useQueryClient();
  useEffect(
    () =>
      listenToChats({
        onOpen: () => void queryClient.invalidateQueries({ queryKey: ['assistants'] }),
        onEvent: (event) => {
          if (event.type !== 'read' && !(event.type === 'message' && event.message.role === 'assistant')) return;
          for (const [key, list] of queryClient.getQueriesData<AssistantView[]>({ queryKey: ['assistants'] })) {
            if (!list?.some((assistant) => assistant.id === event.assistantId)) continue;
            queryClient.setQueryData<AssistantView[]>(
              key,
              list.map((assistant) => (assistant.id === event.assistantId ? applied(assistant, event) : assistant)),
            );
          }
        },
      }),
    [queryClient],
  );
}
