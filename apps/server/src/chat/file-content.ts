import type { ImageRef, PdfRef } from '@app/ai';
import { untranslated } from '@app/text';
import type { FileOwner, FilesService } from '../files/files.service';
import { heavy } from '../files/images';
import { drawPages } from '../files/pdf';
import { earlierPicture, fileBlock, fileReference, keptPicture, pictureNotShown } from './attachments';
import type { ToolOutcome } from './tools';

// What the model gets of the files that tools read, the same in a chat's reply and in a routine's run: read as the request
// is sent, under the files' owner, so that a file deleted meanwhile becomes its line.

const BUSY_DRAWING = untranslated('Yana is busy with other files.');

// The bytes read for one reply or run, and the pages of each PDF that it wants as pictures.
export type FileBytes = {
  read?: Map<string, { data: Uint8Array; mediaType: string } | null>;
  wantedPages?: Map<string, Set<number>>;
};

export function wantPages(kept: FileBytes, pictures: ImageRef[]): void {
  kept.wantedPages ??= new Map();
  for (const picture of pictures)
    if (picture.page !== undefined)
      kept.wantedPages.set(picture.fileId, new Set([...(kept.wantedPages.get(picture.fileId) ?? []), picture.page]));
}

// A picture's resized copy, a PDF's original or a page of it drawn: read once and never kept beyond the reply or run. A
// page that could not be drawn says so.
export async function loadFile(
  files: FilesService,
  userId: string,
  owner: FileOwner,
  kept: FileBytes,
  file: ImageRef | PdfRef,
) {
  kept.read ??= new Map();
  const page = 'page' in file ? file.page : undefined;
  const key = `${file.fileId}:${'cost' in file ? 'pdf' : (page ?? 'sized')}`;
  let found = kept.read.get(key);
  const row = found === undefined ? await files.row(userId, file.fileId, owner).catch(() => null) : null;
  if (found === undefined && !row) return { text: fileReference(file.name, true), gone: true };
  if (found === undefined && row) {
    if ('cost' in file) {
      const bytes = await files.pdfBytes(row);
      found = bytes ? { data: bytes, mediaType: 'application/pdf' } : null;
    } else if (page !== undefined) {
      // The pages of this PDF that the request names, drawn together from one opened document, in the queue of heavy
      // files.
      const pages = [...new Set([page, ...(kept.wantedPages?.get(file.fileId) ?? [])])];
      const bytes = await files.pdfBytes(row);
      const drawn = bytes ? await heavy(() => drawPages(bytes, pages), BUSY_DRAWING).catch(() => null) : null;
      for (const [at, each] of pages.entries()) {
        const picture = drawn?.[at];
        if (picture) kept.read.set(`${file.fileId}:${each}`, { data: picture, mediaType: 'image/jpeg' });
      }
      found = kept.read.get(key) ?? null;
      if (!found) return { text: `[Page ${page} of ${row.name} could not be drawn as a picture.]` };
    } else {
      const copy = await files.copyOf(row, 'sized');
      found = copy ? { data: copy.bytes, mediaType: copy.type } : null;
    }
    kept.read.set(key, found);
  }
  return found ?? { text: fileReference(file.name, true), gone: true };
}

// A part of a file that file_read gave (pages of a PDF among them): its text read again now, so that what is saved holds
// where the part is, never its text. Null for another result.
export async function partOf(
  files: FilesService,
  userId: string,
  owner: FileOwner,
  kept: FileBytes,
  outcome: ToolOutcome | undefined,
): Promise<{ text: string; images: ImageRef[] } | null> {
  const read = outcome?.output as
    | { partRead?: boolean; id: string; name: string; start: number; end: number; note?: string }
    | undefined;
  if (!read?.partRead) return null;
  const row = await files.row(userId, read.id, owner).catch(() => null);
  const text = row && (await files.textOf(row).catch(() => null));
  if (!row || typeof text !== 'string') return { text: `${read.name} has since been deleted.`, images: [] };
  const end = Math.min(read.end, text.length);
  const { partRead: _, ...shown } = read as typeof read & Record<string, unknown>;
  const block = fileBlock(
    read.name,
    text.slice(read.start, end),
    end < text.length ? await files.goesOn(row, end, text.length) : undefined,
  );
  const images = outcome?.images ?? [];
  wantPages(kept, images);
  return { text: JSON.stringify({ ...shown, text: block }), images };
}

// What stands for a picture or a PDF that one request cannot carry among its newest.
export const notCarried = (file: { fileId: string; name: string; page?: number }) =>
  keptPicture(file.fileId)
    ? earlierPicture(file)
    : file.page !== undefined
      ? pictureNotShown(file.name)
      : fileReference(file.name, false, file.fileId, true);
