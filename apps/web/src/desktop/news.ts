import { type NotificationKind, preview } from '@app/contracts';
import { i18n } from '../i18n';
import { isolate } from '../i18n/format';
import type { DirectPin } from '../phone/bridge';

// System notifications in Yana Desktop: a reply finished, an assistant needs the person, it could not finish,
// (`waiting`) it goes on only when the person writes, a reminder arrived, or a routine has a result. Only while the person is not looking at
// Yana, and only in Yana Desktop, which gives its pages `window.yanaShell`.

// New ideas are told on phones only.
export type News = Exclude<NotificationKind, 'ideas'>;

// `icon`: the assistant's picture, a PNG as a data URL. An older Yana Desktop ignores it.
export type ShellNote = { title: string; body: string; tag: string; silent: boolean; icon?: string };

declare global {
  interface Window {
    // Given by Yana Desktop to the server's pages: shows a system notification; true when it was clicked (Yana is
    // then in front), false when it went away.
    // `direct`: the same as the phone app's call (phone/bridge.ts): it always answers, once the certificate is accepted.
    // An older Yana Desktop does not have it.
    yanaShell?: {
      notify(note: ShellNote): Promise<boolean>;
      direct?(pin: DirectPin | null): Promise<null>;
    };
  }
}

export type Teller = {
  assistantId: string | null;
  spaceId: string | null;
  name: string | null;
  // The group whose chat it happened in; `name` null when the page does not know it.
  group?: { id: string; name: string | null };
  news: News;
  text?: string;
  // The message of a reminder or a result.
  messageId?: string;
  // The address of the assistant's picture: its photo, or its kite.
  picture?: string;
};

function title({ name, group, news }: Teller): string {
  const who = isolate(name ?? i18n.t('desktop.news.someone'));
  if (news === 'waiting') return i18n.t('desktop.news.waiting', { name: who });
  if (news === 'reminder' || news === 'result') return i18n.t(`desktop.news.${news}`, { name: who });
  const key = ({ replied: 'replied', 'needs-you': 'needsYou', 'couldnt-finish': 'couldntFinish' } as const)[news];
  if (!group) return i18n.t(`desktop.news.${key}`, { name: who });
  if (group.name === null) return i18n.t(`desktop.news.${key}InSomeGroup`, { name: who });
  return i18n.t(`desktop.news.${key}InGroup`, { name: who, group: isolate(group.name) });
}

function body({ news, text }: Teller): string {
  if (news === 'replied' || news === 'reminder' || news === 'result') return preview(text ?? '');
  if (news === 'needs-you') return i18n.t('desktop.news.needsYouText');
  return i18n.t(news === 'waiting' ? 'desktop.news.waitingText' : 'desktop.news.couldntFinishText');
}

const ICON_SIZE = 256;

// The picture as Yana Desktop takes one; undefined when it cannot be drawn.
async function iconOf(picture: string): Promise<string | undefined> {
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = picture;
    });
    const canvas = document.createElement('canvas');
    canvas.width = ICON_SIZE;
    canvas.height = ICON_SIZE;
    canvas.getContext('2d')?.drawImage(image, 0, 0, ICON_SIZE, ICON_SIZE);
    return canvas.toDataURL('image/png');
  } catch {
    return undefined;
  }
}

// Shows the notification when Yana Desktop is around and the person is elsewhere. Yana Desktop shows it itself: a
// page of a server at a plain http address (most servers at home) may not use the browser's notifications. A click
// brings Yana forward, and the page opens the chat, the assistant's or the group's. `off`: what the person turned off
// in Settings.
export async function tellNews(teller: Teller, off: readonly NotificationKind[] = []): Promise<void> {
  const shell = typeof window === 'undefined' ? undefined : window.yanaShell;
  if (!shell || off.includes(teller.news) || document.hasFocus()) return;
  const { assistantId, spaceId, group, news } = teller;
  // One notification per chat: a newer one replaces the older. A reminder and a result keep their own, as nothing after them tells them.
  const chat = group ? `group-${group.id}` : assistantId;
  const tag = `yana-${teller.messageId ?? chat}`;
  const note = { title: title(teller), body: body(teller), tag, silent: news === 'replied' };
  const icon = teller.picture && (await iconOf(teller.picture));
  try {
    const clicked = await shell.notify({ ...note, ...(icon && { icon }) });
    if (!clicked || !spaceId) return;
    window.history.pushState(null, '', `/s/${spaceId}/${group ? `g/${group.id}` : `a/${assistantId}`}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  } catch {
    // A notification that could not be shown is not worth an error on the page.
  }
}
