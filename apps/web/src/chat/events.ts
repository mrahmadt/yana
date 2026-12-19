import type { ChatEvent } from '@app/contracts';
import { remotePause } from '../api';
import { SseParser } from './sse';

// What happens in the person's chats, as the server tells it (GET /api/events). One stream serves every page of the
// app, for as long as something listens.

export type AccessPause = { message: string; retry(): void };

type Listener = {
  onEvent(event: ChatEvent): void;
  // The stream has begun, the first time or again: events before this moment may have been missed.
  onOpen(revision?: string): void;
  onPause?(pause: AccessPause): void;
  onAuthRequired?(): void;
};

const RETRY_MS = 2000;
// The server ends a stream after some minutes, to check the session again. The next one follows at once.
const NEXT_MS = 250;

const listeners = new Set<Listener>();
let close: (() => void) | null = null;
let open = false;

function connect(): () => void {
  let closed = false;
  // Once a stream of this subscription was open, later ones are renewals, which Yana Cloud may start on an idle channel.
  // Only a hint: the server checks every stream, and each one still begins with a refresh.
  let renewing = false;
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const later = (ms: number) => {
    if (!closed) timer = setTimeout(() => void read(), ms);
  };

  type Pause = { message: string; resetAt: number | null };
  function pause(previous: Pause) {
    const { message, resetAt } = previous;
    let waiting = true;
    const retry = () => {
      if (closed || !waiting) return;
      waiting = false;
      clearTimeout(timer);
      void read(previous);
    };
    if (resetAt !== null) {
      // A month can be longer than the largest delay a browser timer accepts.
      const schedule = () => {
        const remaining = resetAt - Date.now();
        if (remaining <= 0) retry();
        else timer = setTimeout(schedule, Math.min(remaining, 2_147_483_647));
      };
      schedule();
    }
    for (const listener of listeners) listener.onPause?.({ message, retry });
  }

  async function read(previous?: Pause): Promise<void> {
    // An unsuccessful early check does not lift a known pause or move its reset time.
    const unavailable = () => {
      if (closed) return;
      if (!previous) return later(RETRY_MS);
      const { resetAt } = previous;
      pause(resetAt !== null && resetAt <= Date.now() ? { ...previous, resetAt: Date.now() + RETRY_MS } : previous);
    };
    controller = new AbortController();
    let response: Response;
    try {
      response = await fetch('/api/events', {
        headers: { accept: 'text/event-stream', 'chat-revision': '1', ...(renewing && { 'chat-reconnect': '1' }) },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
    } catch {
      return unavailable();
    }
    if (closed) return;
    // A long pause can outlast the sign-in. Let the app check it and any two-step requirement again.
    if (response.status === 401 || response.status === 403) {
      if (close === stop) close = null;
      for (const listener of listeners) listener.onAuthRequired?.();
      return;
    }
    if (response.status === 503) {
      const data = await response.json().catch(() => null);
      if (closed) return;
      const reason = remotePause(response, data?.error);
      if (reason)
        return pause({ message: reason.message, resetAt: reason.retryMs ? Date.now() + reason.retryMs : null });
    }
    if (!response.ok || !response.body) return unavailable();
    const opened = (revision?: string) => {
      open = true;
      renewing = true;
      for (const listener of [...listeners]) listener.onOpen(revision);
    };
    // Older servers have no opening ping. A live event arriving before that ping also calls for
    // a full refresh: load the snapshot first so the feed can queue the event behind it.
    if (response.headers.get('chat-revision') !== 'ping') opened();
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    const parser = new SseParser();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done || closed) break;
        for (const data of parser.push(value)) {
          let event: ChatEvent;
          try {
            event = JSON.parse(data) as ChatEvent;
          } catch {
            if (!open) opened();
            continue;
          }
          if (!open) opened(event.type === 'ping' ? event.revision : undefined);
          if (event.type !== 'ping') for (const listener of [...listeners]) listener.onEvent(event);
        }
      }
    } catch {
      // The connection broke: the next one takes over.
    }
    if (closed) return;
    open = false;
    later(NEXT_MS);
  }

  const stop = () => {
    closed = true;
    open = false;
    clearTimeout(timer);
    controller?.abort();
  };
  void read();
  return stop;
}

// Listens until the returned function is called. A listener that joins an open stream is told so at once.
export function listenToChats(listener: Listener): () => void {
  listeners.add(listener);
  if (!close) close = connect();
  else if (open) listener.onOpen();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stopChatStream();
  };
}

// Also stop reconnecting when the admin has deliberately closed the address this tab is using.
export function stopChatStream() {
  close?.();
  close = null;
}

export const chatsStreamOpen = () => open;
