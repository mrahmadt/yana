import type { ChatMessage, ChatReset, ChatView, ResetPreview, SnoozeChoice } from '@app/contracts';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { api, chatSnapshot, errorText } from '../api';
import { chatFeed } from './chat-feed';
import { emptyChat, reduceChat } from './chat-state';
import { chatsStreamOpen, listenToChats } from './events';
import { onFileRemoved } from './removed-files';

// The chat with one assistant, or a group's (`group`, with the group's id): its messages, kept up to date while the
// page is open, and what the person can do in it.
// Key its owner by user, space and assistant or group so a different chat starts from nothing.
export function useChat(assistantId: string, spaceId: string, group = false) {
  const [state, dispatch] = useReducer(reduceChat, emptyChat);
  const [busy, setBusy] = useState(false);
  // Why the last send, stop or try again did not work.
  const [problem, setProblem] = useState<string | null>(null);
  const reload = useRef<() => void>(() => {});
  const path = group ? `/api/groups/${assistantId}/chat` : `/api/assistants/${assistantId}/chat?spaceId=${spaceId}`;

  useEffect(() => {
    const feed = chatFeed({ load: () => chatSnapshot<ChatView>(path), dispatch });
    reload.current = feed.load;
    const stop = listenToChats({ onOpen: feed.load, onEvent: feed.event });
    // Show the chat without waiting for the stream. On open, reload if that read might have missed changes.
    if (!chatsStreamOpen()) feed.load();
    return () => {
      feed.close();
      stop();
    };
  }, [path]);

  // A file deleted elsewhere on this page shows removed at once, in every message loaded.
  useEffect(() => onFileRemoved((fileId) => dispatch({ type: 'file-removed', fileId })), []);

  useEffect(() => {
    if (!state.stale) return;
    dispatch({ type: 'reloading' });
    reload.current();
  }, [state.stale]);

  const { chatId } = state;
  // Apply a successful reset immediately even while the events stream is reconnecting.
  const reset = useCallback(
    async (preview: ResetPreview) => {
      const event = await api<ChatReset>('POST', `/api/chats/${chatId}/reset-messages`, { ...preview, confirm: true });
      dispatch({ type: 'event', event });
      setProblem(null);
    },
    [chatId],
  );
  // One request of the person's at a time. Its answer is merged with what the events say.
  const act = useCallback(async (request: () => Promise<(ChatMessage | null)[]>): Promise<boolean> => {
    setBusy(true);
    setProblem(null);
    try {
      const messages = await request();
      dispatch({ type: 'merge', messages: messages.filter((message) => message !== null) });
      return true;
    } catch (error) {
      setProblem(errorText(error));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const send = useCallback(
    // `files`: the ids of the files that go with the message, from the assistant's Files. `replyTo`, in a group's
    // chat: the reply that the message answers.
    (text: string, files: string[] = [], replyTo?: string) =>
      act(async () => {
        // `reply` is null when the message waits for a reply that is being written.
        const sent = await api<{ message: ChatMessage; reply: ChatMessage | null }>(
          'POST',
          `/api/chats/${chatId}/messages`,
          { text, ...(files.length > 0 && { files }), ...(replyTo && { replyTo }) },
        );
        return [sent.message, sent.reply];
      }),
    [act, chatId],
  );
  const stop = useCallback(
    (message: ChatMessage) =>
      act(async () => {
        const path = `/api/chats/${chatId}/messages/${message.id}/stop`;
        const stopped = await api<{ message: ChatMessage | null }>('POST', path, { attempt: message.attempt });
        // The reply was not being written any more: the chat says how it ended.
        if (!stopped.message) reload.current();
        return [stopped.message];
      }),
    [act, chatId],
  );
  const keepGoing = useCallback(
    (message: ChatMessage) =>
      act(async () => {
        const path = `/api/chats/${chatId}/messages/${message.id}/continue`;
        return [(await api<{ reply: ChatMessage }>('POST', path, { attempt: message.attempt })).reply];
      }),
    [act, chatId],
  );
  // `choice` null cancels the snooze.
  const snooze = useCallback(
    (message: ChatMessage, choice: SnoozeChoice | null) =>
      act(async () => {
        const path = `/api/chats/${chatId}/messages/${message.id}/snooze`;
        const answer = await api<{ message: ChatMessage }>(
          choice ? 'POST' : 'DELETE',
          path,
          choice ? { choice } : undefined,
        );
        return [answer.message];
      }),
    [act, chatId],
  );
  const retry = useCallback(
    (message: ChatMessage) =>
      act(async () => {
        const path = `/api/chats/${chatId}/messages/${message.id}/retry`;
        return [(await api<{ reply: ChatMessage }>('POST', path, { attempt: message.attempt })).reply];
      }),
    [act, chatId],
  );

  // The messages before the oldest the page has.
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const oldest = state.messages.find((message) => message.id !== state.outsidePage)?.seq;
  const earlier = useCallback(async () => {
    if (oldest === undefined) return;
    setLoadingEarlier(true);
    setProblem(null);
    try {
      dispatch({
        type: 'earlier',
        view: await api<ChatView>('GET', `${path}${group ? '?' : '&'}before=${oldest}`),
      });
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setLoadingEarlier(false);
    }
  }, [path, group, oldest]);

  // Reads the chat again, as after a file of its messages was deleted elsewhere.
  const reloadChat = useCallback(() => reload.current(), []);
  // A message as the server answered it, as after an About you card was answered.
  const take = useCallback((message: ChatMessage) => dispatch({ type: 'merge', messages: [message] }), []);

  return {
    ...state,
    busy,
    problem,
    send,
    stop,
    retry,
    keepGoing,
    snooze,
    reset,
    earlier,
    loadingEarlier,
    reload: reloadChat,
    take,
  };
}
