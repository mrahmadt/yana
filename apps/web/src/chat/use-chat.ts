import type { ChatMessage, ChatReset, ChatView, ResetPreview, SnoozeChoice } from '@app/contracts';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { api, chatSnapshot, errorText } from '../api';
import { earlyChat } from '../app/early';
import { chatFeed } from './chat-feed';
import { emptyChat, reduceChat } from './chat-state';
import { chatsStreamOpen, listenToChats } from './events';
import { onFileRemoved } from './removed-files';

// The chat with one assistant, or a group's (`group`, with the group's id): its messages, kept up to date while the
// page is open, and what the person can do in it.
// Key its owner by user, space and assistant or group so a different chat starts from nothing.
export function useChat(assistantId: string, spaceId: string, userId: string, group = false) {
  const [state, dispatch] = useReducer(reduceChat, emptyChat);
  const [busy, setBusy] = useState(false);
  // Why the last send, stop or try again did not work.
  const [problem, setProblem] = useState<string | null>(null);
  const reload = useRef<() => void>(() => {});
  const path = group ? `/api/groups/${assistantId}/chat` : `/api/assistants/${assistantId}/chat?spaceId=${spaceId}`;

  useEffect(() => {
    // The first load may already be on its way: it left with the session and profile reads.
    const load = () => earlyChat.take(path, userId, () => chatSnapshot<ChatView>(path));
    const feed = chatFeed({ load, dispatch });
    reload.current = feed.load;
    const stop = listenToChats({ onOpen: feed.load, onEvent: feed.event });
    // Show the chat without waiting for the stream. On open, reload if that read might have missed changes.
    if (!chatsStreamOpen()) feed.load();
    return () => {
      feed.close();
      stop();
    };
  }, [path, userId]);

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
    // `ideas`: the ideas of the Ideas page whose message this is.
    (text: string, files: string[] = [], replyTo?: string, ideas: string[] = []) =>
      act(async () => {
        // `reply` is null when the message waits for a reply that is being written.
        const sent = await api<{ message: ChatMessage; reply: ChatMessage | null }>(
          'POST',
          `/api/chats/${chatId}/messages`,
          { text, ...(files.length > 0 && { files }), ...(replyTo && { replyTo }), ...(ideas.length > 0 && { ideas }) },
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
  // One page of them, or as many as it takes to have the message `seq`, shown together. Nothing changes once they are
  // no longer `wanted`.
  const loadBack = useCallback(
    async (seq?: number, wanted: () => boolean = () => true) => {
      const pages: ChatMessage[] = [];
      let before = oldest;
      while (before !== undefined && (seq === undefined || before > seq)) {
        const view = await api<ChatView>('GET', `${path}${group ? '?' : '&'}before=${before}`);
        if (!wanted()) return;
        pages.unshift(...view.messages);
        before = view.messages[0]?.seq;
        if (seq !== undefined && before !== undefined && before > seq && view.hasEarlier) continue;
        // Messages deleted while the pages were read stay out.
        const messages = pages.filter((message) => message.seq > (view.deletedThrough ?? 0));
        dispatch({ type: 'earlier', view: { ...view, messages } });
        return;
      }
    },
    [path, group, oldest],
  );
  const earlier = useCallback(async () => {
    setLoadingEarlier(true);
    setProblem(null);
    try {
      await loadBack();
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setLoadingEarlier(false);
    }
  }, [loadBack]);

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
    loadBack,
    loadingEarlier,
    reload: reloadChat,
    take,
  };
}
