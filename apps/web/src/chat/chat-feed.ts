import type { ChatEvent, ChatView } from '@app/contracts';
import { errorText } from '../api';
import type { ChatAction } from './chat-state';

// How long a chat may take to load before the page stops waiting for it.
const LOAD_MS = 20_000;

// Keeps what a page knows of a chat in step with the server: it loads the chat and applies the events of the stream.
// Events that arrive while the chat loads wait for the answer and are applied after it: the answer may be older than
// they are, and applied before it they would leave gaps. One load runs at a time; a load that is asked for meanwhile
// runs after it. A load that does not answer is given up, so no event waits longer than that.
export function chatFeed(options: { load(): Promise<ChatView>; dispatch(action: ChatAction): void; loadMs?: number }) {
  let open = true;
  let loading = false;
  let again = false;
  const waiting: ChatEvent[] = [];

  async function load(): Promise<void> {
    if (loading) {
      again = true;
      return;
    }
    loading = true;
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
      loading = false;
      if (open) {
        for (const event of waiting.splice(0)) options.dispatch({ type: 'event', event });
        if (again) {
          again = false;
          void load();
        }
      }
    }
  }

  return {
    load: () => void load(),
    event(event: ChatEvent) {
      if (loading) waiting.push(event);
      else options.dispatch({ type: 'event', event });
    },
    close() {
      open = false;
    },
  };
}
