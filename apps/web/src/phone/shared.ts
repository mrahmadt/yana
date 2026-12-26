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

export async function readShared(file: { name: string; type: string }, content: string): Promise<File> {
  const bytes = Uint8Array.from(atob(content), (character) => character.charCodeAt(0));
  const read = new File([bytes], file.name, { type: file.type });
  // A photo as an iPhone keeps it, which the models cannot read. The phone's own picker changes it by itself.
  return /^image\/hei[cf]$/.test(file.type) ? await asJpeg(read).catch(() => read) : read;
}

// As large as an iPhone lets a page draw.
const SIDE_MAX = 4096;

async function asJpeg(photo: File): Promise<File> {
  const address = URL.createObjectURL(photo);
  try {
    const picture = new Image();
    picture.src = address;
    await picture.decode();
    const scale = Math.min(1, SIDE_MAX / Math.max(picture.naturalWidth, picture.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(picture.naturalWidth * scale);
    canvas.height = Math.round(picture.naturalHeight * scale);
    canvas.getContext('2d')?.drawImage(picture, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.9));
    return blob ? new File([blob], photo.name.replace(/\.[^.]*$/, '.jpg'), { type: 'image/jpeg' }) : photo;
  } finally {
    URL.revokeObjectURL(address);
  }
}
