import type { ChatEvent, ChatView } from '@app/contracts';
import { errorText } from '../api';
import type { ChatAction } from './chat-state';

// How long a chat may take to load before the page stops waiting for it.
const LOAD_MS = 20_000;

// Keeps what a page knows of a chat in step with the server: it loads the chat and applies the events of the stream.
// Events that arrive while the chat loads wait for the answer and are applied after it: the answer may be older than
// they are, and applied before it they would leave gaps. A load that does not answer is given up, so that the events
// never wait for long.
export function chatFeed(options: { load(): Promise<ChatView>; dispatch(action: ChatAction): void; loadMs?: number }) {
  let open = true;
  let loading = 0;
  const waiting: ChatEvent[] = [];

  async function load(): Promise<void> {
    loading += 1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slow = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('Yana took too long to answer. Check your connection.')),
        options.loadMs ?? LOAD_MS,
      );
    });
    try {
      const view = await Promise.race([options.load(), slow]);
      if (open) options.dispatch({ type: 'loaded', view });
    } catch (error) {
      if (open) options.dispatch({ type: 'load-failed', error: errorText(error) });
    } finally {
      clearTimeout(timer);
      loading -= 1;
      if (open && loading === 0) for (const event of waiting.splice(0)) options.dispatch({ type: 'event', event });
    }
  }

  return {
    load: () => void load(),
    event(event: ChatEvent) {
      if (loading > 0) waiting.push(event);
      else options.dispatch({ type: 'event', event });
    },
    close() {
      open = false;
    },
  };
}
