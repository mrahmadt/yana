import { IMAGE_TYPES } from '../files/files';
import { i18n } from '../i18n';
import { formatDate, withoutMarks } from '../i18n/format';

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

// The name of a picture pasted into the message box: "Pasted image Dec 18, 2026 3:04 PM.png".
export function pastedName(type: string, now: Date): string {
  const name = i18n.t('files.pastedName', {
    date: formatDate(now, { dateStyle: 'medium' }),
    time: formatDate(now, { timeStyle: 'short' }),
    ext: EXTENSIONS[type] ?? 'png',
  });
  // A Spanish time ends in a period of its own ("3:04 p.m."), which the one of the extension replaces.
  return withoutMarks(name).replace(/\.+(?=\.\w+$)/, '');
}

// What a paste into the message box does: its pictures become files of the message, and its text, if any, goes into
// the box as usual (only a paste of pictures alone is kept from the box).
export function readPaste(files: File[], text: string, now: Date): { images: File[]; keepFromBox: boolean } {
  const images = pastedImages(files, now);
  return { images, keepFromBox: images.length > 0 && text === '' };
}

// The pictures on the clipboard, named for the box; anything else there (text) is left to the box. Two pictures
// pasted at once keep their order, with a number after the first.
export function pastedImages(files: File[], now: Date): File[] {
  return files
    .filter((file) => IMAGE_TYPES.includes(file.type))
    .map((file, index) => {
      const name = pastedName(file.type, now);
      const named = index === 0 ? name : name.replace(/(\.[a-z]+)$/, ` ${index + 1}$1`);
      return new File([file], named, { type: file.type, lastModified: now.getTime() });
    });
}
