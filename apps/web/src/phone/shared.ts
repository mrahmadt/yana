import type { SharedItem } from './bridge';

// What another app shared to Yana (share-page.tsx), on its way to the message box of the chat that the person chose.

export const SHARE_PATH = '/share';

export type Shared = { text: string; files: File[] };

let waiting: (Shared & { ownerId: string }) | null = null;

export const giveShared = (ownerId: string, shared: Shared) => {
  waiting = { ...shared, ownerId };
};

// Once, and only for the chat it was meant for.
export function takeShared(ownerId: string | undefined): Shared | null {
  const given = waiting;
  waiting = null;
  return given && given.ownerId === ownerId ? given : null;
}

// The texts and links as one text. An app may share a page's words with its link in them, and the link by itself too.
export function sharedText(items: SharedItem[]): string {
  const texts = items.flatMap((item) => ('text' in item ? [item.text.trim()] : []));
  return texts
    .filter((text, index) => text && !texts.some((other, at) => at !== index && other !== text && other.includes(text)))
    .filter((text, index, all) => all.indexOf(text) === index)
    .join('\n');
}

export function readShared(file: { name: string; type: string }, content: string): File {
  const bytes = Uint8Array.from(atob(content), (character) => character.charCodeAt(0));
  return new File([bytes], file.name, { type: file.type });
}
