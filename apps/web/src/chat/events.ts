import type { ChatEvent } from '@app/contracts';
import { remotePause } from '../api';
import { ANSWER_MS, directFailed, directWay, followDirect, heardDirect, sendDirect, type Way } from '../direct';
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
// The server writes at least every 20 seconds. A direct stream that is silent for longer than two of them has lost the
// server, as when the phone left the house.
const SILENT_MS = 45_000;

const PATH = '/api/events';

const listeners = new Set<Listener>();
let close: (() => void) | null = null;
let open = false;

function connect(): () => void {
  let closed = false;
  // Once a stream of this subscription was open, later ones are renewals, which Yana Cloud may start on an idle channel.
  // Only a hint: the server checks every stream, and each one still begins with a refresh.
  let renewing = false;
  // The stream that is open or being opened, and the direct way when it takes that.
  let controller: AbortController | undefined;
  let way: Way | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const later = (ms: number) => {
    controller = undefined;
    if (!closed) timer = setTimeout(() => void read(), ms);
  };

  type Pause = { message: string; resetAt: number | null };
  function pause(previous: Pause) {
    const { message, resetAt } = previous;
    controller = undefined;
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
    const own = new AbortController();
    controller = own;
    const over = () => closed || controller !== own;
    const direct = directWay(PATH);
    way = direct;
    let silence: ReturnType<typeof setTimeout> | undefined;
    const endAfter = (ms: number) => {
      clearTimeout(silence);
      if (direct) silence = setTimeout(() => own.abort(), ms);
    };
    // Turning the direct way off opens the next stream by itself (`follow`), unless a newer check has passed meanwhile.
    const lost = (used: Way) => {
      clearTimeout(silence);
      if (over()) return;
      open = false;
      directFailed(used);
      if (!over()) later(NEXT_MS);
    };
    const init: RequestInit = {
      headers: { accept: 'text/event-stream', 'chat-revision': '1', ...(renewing && { 'chat-reconnect': '1' }) },
      cache: 'no-store',
      signal: own.signal,
    };
    let response: Response;
    endAfter(ANSWER_MS);
    try {
      response = await (direct ? sendDirect(direct, PATH, init) : fetch(PATH, { ...init, credentials: 'same-origin' }));
    } catch {
      if (direct) return lost(direct);
      return over() ? undefined : unavailable();
    }
    if (over()) return clearTimeout(silence);
    // Only the page's own address tells whether the person is still signed in, or why there is no stream.
    if (direct && !(response.ok && response.body)) return lost(direct);
    // A long pause can outlast the sign-in. Let the app check it and any two-step requirement again.
    if (response.status === 401 || response.status === 403) {
      stop();
      if (close === stop) close = null;
      for (const listener of listeners) listener.onAuthRequired?.();
      return;
    }
    if (response.status === 503) {
      const data = await response.json().catch(() => null);
      if (over()) return;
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
        endAfter(SILENT_MS);
        const { value, done } = await reader.read();
        if (done || over()) break;
        if (direct) heardDirect();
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
      if (direct) return lost(direct);
    }
    clearTimeout(silence);
    if (over()) return;
    open = false;
    later(NEXT_MS);
  }

  // The direct way turned on or off: the stream moves at once. The next one begins with a refresh, as after any break.
  const follow = () => {
    if (!controller || Boolean(directWay(PATH)) === Boolean(way)) return;
    open = false;
    controller.abort();
    void read();
  };
  const unfollow = followDirect(follow);

  const stop = () => {
    closed = true;
    open = false;
    unfollow();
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
