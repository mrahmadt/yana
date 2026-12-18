import { z } from 'zod';

// An assistant's files, within one person's account.

// The largest file, in bytes of the original.
export const FILE_MAX_BYTES = 10 * 1024 * 1024;
// The most of a file's text that a preview shows.
export const PREVIEW_MAX_CHARS = 200_000;

// For the icon and the preview.
export type FileKind = 'text' | 'markdown' | 'csv' | 'json' | 'code';

export type FileView = {
  id: string;
  name: string;
  kind: FileKind;
  size: number;
  createdAt: string;
  // What the person wrote about it, and when it was last used; null when none.
  description: string | null;
  lastUsedAt: string | null;
};

// The longest description.
export const FILE_DESCRIPTION_MAX = 300;
// A file's description, as the person writes it: empty clears it.
export const FileDescriptionSchema = z.object({
  description: z.string().trim().max(FILE_DESCRIPTION_MAX, 'At most 300 characters'),
});

// A file's text for its preview: at most PREVIEW_MAX_CHARS of it.
export type FileText = { id: string; name: string; kind: FileKind; text: string; truncated: boolean };

// A file on a person's message, as its card shows it. `id` is null once the file was deleted.
export type MessageFile = { id: string | null; name: string; kind: FileKind };
