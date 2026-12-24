import type { AssistantView, ChatView } from '@app/contracts';
import { api, chatSnapshot } from '../api';

// A chat's address names its assistant and space, so its two reads can leave beside the session and profile reads
// instead of after them. They carry the early profile read's mark, which leaves a due session renewal to the session
// request. The answers belong to whoever the early profile belongs to: all three leave with the same cookies. Each is
// used once, by a page of that person that asks for the same address.
const EARLY = { 'profile-prefetch': '1' };
const ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const CHAT_PAGE = new RegExp(`^/s/(${ID})/a/(${ID})/?$`, 'i');

export function earlyReads() {
  const answers = new Map<string, Promise<unknown>>();
  let owner: string | undefined;
  return {
    // Leaves with an early profile read. Answers of an earlier start may be another person's, so they go first.
    start(pathname: string) {
      answers.clear();
      owner = undefined;
      const [, space, assistant] = CHAT_PAGE.exec(pathname) ?? [];
      if (!space || !assistant) return;
      const chat = `/api/assistants/${assistant}/chat?spaceId=${space}`;
      const details = `/api/assistants/${assistant}`;
      answers.set(
        chat,
        chatSnapshot<ChatView>(chat, undefined, EARLY).catch(() => null),
      );
      answers.set(
        details,
        api<AssistantView>('GET', details, undefined, EARLY).catch(() => null),
      );
    },
    // The early profile belongs to this person, or to nobody that the session knows (`undefined`).
    claim(userId: string | undefined) {
      owner = userId;
      if (!userId) answers.clear();
    },
    // The early answer for `path` when it is this person's and it arrived, else the usual read.
    async take<T>(path: string, userId: string, read: () => Promise<T>): Promise<T> {
      const pending = owner === userId ? (answers.get(path) as Promise<T | null> | undefined) : undefined;
      answers.delete(path);
      return (pending && (await pending)) ?? read();
    },
  };
}

export const earlyChat = earlyReads();
