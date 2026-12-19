import type { ChatEvent, ChatView } from '@app/contracts';
import { errorText, snapshotRevision } from '../api';
import { i18n } from '../i18n';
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
  let revision: string | undefined;
  // true means a required reload. A stream opening with a revision can wait for the current read
  // and check its result, but must never cancel an explicit reload or a missing-event recovery.
  let again: boolean | string = false;
  const waiting: ChatEvent[] = [];

  async function load(opening?: string): Promise<void> {
    if (loading) {
      if (again !== true) again = opening || true;
      return;
    }
    if (opening && revision === opening) return;
    revision = undefined;
    loading = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slow = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(i18n.t('chat.tooSlow'))), options.loadMs ?? LOAD_MS);
    });
    try {
      const view = await Promise.race([options.load(), slow]);
      revision = snapshotRevision(view);
      if (open) options.dispatch({ type: 'loaded', view });
    } catch (error) {
      if (open) options.dispatch({ type: 'load-failed', error: errorText(error) });
    } finally {
      clearTimeout(timer);
      loading = false;
      if (open) {
        for (const event of waiting.splice(0)) options.dispatch({ type: 'event', event });
        if (again) {
          const next = again;
          again = false;
          void load(next === true ? undefined : next);
        }
      }
    }
  }

  return {
    load: (opening?: string) => void load(opening),
    event(event: ChatEvent) {
      if (loading) waiting.push(event);
      else options.dispatch({ type: 'event', event });
    },
    close() {
      open = false;
    },
  };
}
