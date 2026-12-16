import type { ChatEvent, ChatMessage, ChatView } from '@app/contracts';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { api, errorText } from '../api';
import { emptyChat, reduceChat } from './chat-state';
import { chatsStreamOpen, listenToChats } from './events';

// The chat with one assistant: its messages, kept up to date while the page is open, and what the person can do in it.
// Mount it with the assistant's id as `key`, so that another assistant starts from nothing.
export function useChat(assistantId: string) {
  const [state, dispatch] = useReducer(reduceChat, emptyChat);
  const [busy, setBusy] = useState(false);
  // Why the last send, stop or try again did not work.
  const [problem, setProblem] = useState<string | null>(null);
  const reload = useRef<() => void>(() => {});

  useEffect(() => {
    let active = true;
    let loading = 0;
    // Events that arrive while the chat loads are applied after it: the answer may be older than they are.
    const waiting: ChatEvent[] = [];
    const load = async () => {
      loading += 1;
      try {
        const view = await api<ChatView>('GET', `/api/assistants/${assistantId}/chat`);
        if (active) dispatch({ type: 'loaded', view });
      } catch (error) {
        if (active) dispatch({ type: 'load-failed', error: errorText(error) });
      } finally {
        loading -= 1;
        if (active && loading === 0) for (const event of waiting.splice(0)) dispatch({ type: 'event', event });
      }
    };
    reload.current = () => void load();
    const stop = listenToChats({
      // Whatever happened before the stream began is in the chat that is loaded now.
      onOpen: () => void load(),
      onEvent: (event) => {
        if (loading > 0) waiting.push(event);
        else dispatch({ type: 'event', event });
      },
    });
    // The chat shows without waiting for the stream; when the stream begins, the chat is loaded once more.
    if (!chatsStreamOpen()) void load();
    return () => {
      active = false;
      stop();
    };
  }, [assistantId]);

  useEffect(() => {
    if (!state.stale) return;
    dispatch({ type: 'reloading' });
    reload.current();
  }, [state.stale]);

  const { chatId } = state;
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
    (text: string) =>
      act(async () => {
        const sent = await api<{ message: ChatMessage; reply: ChatMessage }>('POST', `/api/chats/${chatId}/messages`, {
          text,
        });
        return [sent.message, sent.reply];
      }),
    [act, chatId],
  );
  const stop = useCallback(
    (message: ChatMessage) =>
      act(async () => {
        const path = `/api/chats/${chatId}/messages/${message.id}/stop`;
        return [(await api<{ message: ChatMessage | null }>('POST', path)).message];
      }),
    [act, chatId],
  );
  const retry = useCallback(
    (message: ChatMessage) =>
      act(async () => {
        const path = `/api/chats/${chatId}/messages/${message.id}/retry`;
        return [(await api<{ reply: ChatMessage }>('POST', path)).reply];
      }),
    [act, chatId],
  );

  return { ...state, busy, problem, send, stop, retry };
}
