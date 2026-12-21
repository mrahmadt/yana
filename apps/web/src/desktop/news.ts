import { type ReplyMark, stateOf } from '@app/contracts';
import { i18n } from '../i18n';

// System notifications in Yana Desktop: a reply finished, an assistant needs the person, or it could not finish. Only
// while the person is not looking at Yana, and only in Yana Desktop, which gives its pages `window.yanaShell`.

export type News = 'replied' | 'needs-you' | 'couldnt-finish';

export type ShellNote = { title: string; body: string; tag: string; silent: boolean };

declare global {
  interface Window {
    // Given by Yana Desktop to the server's pages: shows a system notification; true when it was clicked (Yana is
    // then in front), false when it went away.
    yanaShell?: { notify(note: ShellNote): Promise<boolean> };
  }
}

// What changed between two marks of an assistant's newest reply that is worth a notification.
export function newsOf(before: ReplyMark | null, after: ReplyMark | null): News | null {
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
  assistantId: string;
  spaceId: string | null;
  name: string | null;
  news: News;
  text?: string;
};

// Shows the notification when Yana Desktop is around and the person is elsewhere. Yana Desktop shows it itself: a
// page of a server at a plain http address (most servers at home) may not use the browser's notifications. A click
// brings Yana forward, and the page opens the assistant's chat.
export function tellNews({ assistantId, spaceId, name, news, text }: Teller): void {
  const shell = typeof window === 'undefined' ? undefined : window.yanaShell;
  if (!shell || document.hasFocus()) return;
  const who = name ?? i18n.t('desktop.news.someone');
  const title =
    news === 'replied'
      ? i18n.t('desktop.news.replied', { name: who })
      : news === 'needs-you'
        ? i18n.t('desktop.news.needsYou', { name: who })
        : i18n.t('desktop.news.couldntFinish', { name: who });
  const body =
    news === 'replied'
      ? preview(text ?? '')
      : news === 'needs-you'
        ? i18n.t('desktop.news.needsYouText')
        : i18n.t('desktop.news.couldntFinishText');
  // One notification per assistant: a newer one replaces the older.
  shell
    .notify({ title, body, tag: `yana-${assistantId}`, silent: news === 'replied' })
    .then((clicked) => {
      if (!clicked || !spaceId) return;
      window.history.pushState(null, '', `/s/${spaceId}/a/${assistantId}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    })
    // A notification that could not be shown is not worth an error on the page.
    .catch(() => {});
}
