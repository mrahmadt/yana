import { type ReplyMark, stateOf } from '@app/contracts';
import { i18n } from '../i18n';

// System notifications in Yana Desktop: a reply finished, an assistant needs the person, it could not finish, or
// (`waiting`) it goes on only when the person writes. Only while the person is not looking at Yana, and only in Yana
// Desktop, which gives its pages `window.yanaShell`.

export type News = 'replied' | 'needs-you' | 'couldnt-finish' | 'waiting';

export type ShellNote = { title: string; body: string; tag: string; silent: boolean };

declare global {
  interface Window {
    // Given by Yana Desktop to the server's pages: shows a system notification; true when it was clicked (Yana is
    // then in front), false when it went away.
    yanaShell?: { notify(note: ShellNote): Promise<boolean> };
  }
}

// What changed between two marks of a reply that is worth a notification.
export function newsOf(before: ReplyMark | null, after: ReplyMark | null): Exclude<News, 'waiting'> | null {
  if (!after) return null;
  const sameReply = before?.id === after.id && before.attempt === after.attempt;
  if (sameReply && before.status === 'streaming' && after.status === 'complete') return 'replied';
  if (sameReply && before.status === 'streaming' && after.status === 'failed') return 'couldnt-finish';
  if (stateOf(after) === 'needs-you' && stateOf(before) !== 'needs-you') return 'needs-you';
  return null;
}

// The start of a reply as plain words, for the notification's second line.
export function preview(text: string, length = 140): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    // Table rules and horizontal rules, then headings, quotes and list bullets at the start of a line.
    .replace(/^[ \t|:-]+$/gm, ' ')
    .replace(/^[ \t]*(?:#{1,6}|>+|[-*+]|\d+\.)[ \t]+/gm, '')
    .replace(/\|/g, ' ')
    // Emphasis and code marks; an underscore only at the edge of a word, so snake_case stays.
    .replace(/\*+|`+|~~/g, '')
    .replace(/(^|[^\p{L}\p{N}_])_+|_+(?=[^\p{L}\p{N}_]|$)/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(plain);
  return chars.length > length
    ? `${chars
        .slice(0, length - 1)
        .join('')
        .trimEnd()}…`
    : plain;
}

export type Teller = {
  assistantId: string | null;
  spaceId: string | null;
  name: string | null;
  // The group whose chat it happened in; `name` null when the page does not know it.
  group?: { id: string; name: string | null };
  news: News;
  text?: string;
};

function words({ name, group, news, text }: Teller): { title: string; body: string } {
  const who = name ?? i18n.t('desktop.news.someone');
  const where = group && (group.name ?? i18n.t('desktop.news.someGroup'));
  switch (news) {
    case 'replied':
      return {
        title: where
          ? i18n.t('desktop.news.repliedInGroup', { name: who, group: where })
          : i18n.t('desktop.news.replied', { name: who }),
        body: preview(text ?? ''),
      };
    case 'needs-you':
      return {
        title: where
          ? i18n.t('desktop.news.needsYouInGroup', { name: who, group: where })
          : i18n.t('desktop.news.needsYou', { name: who }),
        body: i18n.t('desktop.news.needsYouText'),
      };
    case 'couldnt-finish':
      return {
        title: where
          ? i18n.t('desktop.news.couldntFinishInGroup', { name: who, group: where })
          : i18n.t('desktop.news.couldntFinish', { name: who }),
        body: i18n.t('desktop.news.couldntFinishText'),
      };
    case 'waiting':
      return { title: i18n.t('desktop.news.waiting', { name: who }), body: i18n.t('desktop.news.waitingText') };
  }
}

// Shows the notification when Yana Desktop is around and the person is elsewhere. Yana Desktop shows it itself: a
// page of a server at a plain http address (most servers at home) may not use the browser's notifications. A click
// brings Yana forward, and the page opens the chat, the assistant's or the group's.
export function tellNews(teller: Teller): void {
  const shell = typeof window === 'undefined' ? undefined : window.yanaShell;
  if (!shell || document.hasFocus()) return;
  const { assistantId, spaceId, group, news } = teller;
  // One notification per chat: a newer one replaces the older.
  const tag = group ? `yana-group-${group.id}` : `yana-${assistantId}`;
  shell
    .notify({ ...words(teller), tag, silent: news === 'replied' })
    .then((clicked) => {
      if (!clicked || !spaceId) return;
      window.history.pushState(null, '', `/s/${spaceId}/${group ? `g/${group.id}` : `a/${assistantId}`}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    })
    // A notification that could not be shown is not worth an error on the page.
    .catch(() => {});
}
