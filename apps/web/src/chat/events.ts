import type { ChatEvent } from '@app/contracts';
import { SseParser } from './sse';

// What happens in the person's chats, as the server tells it (GET /api/events). One stream serves every page of the
// app, for as long as something listens.

type Listener = {
  onEvent(event: ChatEvent): void;
  // The stream has begun, the first time or again: events before this moment may have been missed.
  onOpen(): void;
};

const RETRY_MS = 2000;
// The server ends a stream after some minutes, to check the session again. The next one follows at once.
const NEXT_MS = 250;

const listeners = new Set<Listener>();
let close: (() => void) | null = null;
let open = false;

function connect(): () => void {
  let closed = false;
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const later = (ms: number) => {
    if (!closed) timer = setTimeout(() => void read(), ms);
  };

  async function read(): Promise<void> {
    controller = new AbortController();
    let response: Response;
    try {
      response = await fetch('/api/events', {
        headers: { accept: 'text/event-stream' },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
    } catch {
      later(RETRY_MS);
      return;
    }
    if (closed) return;
    // Signed out, or two-step sign-in is needed first: the page's own requests say so. Asking again would not help;
    // the next listener, as after two-step sign-in has been set up, connects again.
    if (response.status === 401 || response.status === 403) {
      if (close === stop) close = null;
      return;
    }
    if (!response.ok || !response.body) {
      later(RETRY_MS);
      return;
    }
    open = true;
    for (const listener of [...listeners]) listener.onOpen();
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
            continue;
          }
          if (event.type !== 'ping') for (const listener of [...listeners]) listener.onEvent(event);
        }
      }
    } catch {
      // The connection broke: the next one takes over.
    }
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
    if (listeners.size === 0) {
      close?.();
      close = null;
    }
  };
}

export const chatsStreamOpen = () => open;
