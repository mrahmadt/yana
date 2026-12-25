import { problem } from '@app/text';
import { z } from 'zod';

// An assistant's files, within one person's account.

// The largest file that a person adds, and the largest that Yana reads, in bytes of the original.
export const FILE_MAX_BYTES = 10 * 1024 * 1024;
// The largest file that an assistant saves from its computer.
export const SAVED_MAX_BYTES = 100 * 1024 * 1024;
// The most of a file's text that a preview shows.
export const PREVIEW_MAX_CHARS = 200_000;
// Of an HTML file, which is shown as its page and holds its pictures.
export const PAGE_MAX_CHARS = 2_000_000;

// Word, Excel and PowerPoint files (.docx, .xlsx, .pptx): kept as they came, with their text beside them.
export const OFFICE_KINDS = ['word', 'excel', 'powerpoint'] as const;
export type OfficeKind = (typeof OFFICE_KINDS)[number];

// For the icon and the preview. An image is a JPEG, PNG, WebP or GIF picture, and a pdf a PDF, known by their bytes. A video is
// an MP4 that an assistant made. `other`: a file from an assistant's computer that Yana keeps without reading it, as a ZIP,
// one with a password, or a text that is too large; it is only downloaded.
export type FileKind = 'text' | 'markdown' | 'csv' | 'json' | 'code' | 'image' | 'pdf' | 'video' | 'other' | OfficeKind;
// Whether an assistant can open a file on its computer: 'off' when it could once its computer is turned on.
export type ComputerUse = 'yes' | 'off' | 'no';
// The `error` of an upload that was refused, but would be taken with the assistant's computer on.
export const COMPUTER_OFF = 'computer-off';
// Kinds that Yana keeps without reading them: an assistant opens such a file only on its computer.
export const isUnreadable = (kind: string) => kind === 'other' || kind === 'video';
export const isOffice = (kind: string): kind is OfficeKind => (OFFICE_KINDS as readonly string[]).includes(kind);

export type FileView = {
  id: string;
  name: string;
  kind: FileKind;
  size: number;
  createdAt: string;
  // Its folder, null for none.
  folder: string | null;
  // What the person wrote about it, and when it was last used; null when none.
  description: string | null;
  lastUsedAt: string | null;
  // A picture: the size of its resized copy (`/api/files/:id/sized`) in pixels; null for text.
  width?: number | null;
  height?: number | null;
  // Who wrote the description: the person, or the assistant (shown as "Written by {{name}}"); null without one.
  descriptionBy?: 'person' | 'assistant' | null;
  // A PDF: how many pages it has (`/api/files/:id/view` opens it, `/thumbnail` shows page 1); null for other files.
  pages?: number | null;
  // The number of its content now, from 1, and whether another version of it is kept (`/api/files/:id/versions`).
  version?: number;
  changed?: boolean;
};

// A file in the list of a whole space, with whose it is: an assistant's or a group's, one of the two.
export type SpaceFileView = FileView & { assistantId: string | null; groupId: string | null };

// A version of a file: `original`, the content that the person added; `changedAt` and `changedBy` (a name), when and
// by which assistant it was written over the one before it; `restoredAt`, when the person went back to it.
export type FileVersion = {
  version: number;
  name: string;
  kind: FileKind;
  size: number;
  original: boolean;
  changedAt: string | null;
  changedBy: string | null;
  restoredAt: string | null;
};
// The version a file has now, and the other one that is kept, once an assistant changed it.
export type FileVersions = { id: string; now: FileVersion; kept: FileVersion | null };
// Goes back to the kept version, by its number: a page that shows an older state of the file changes nothing.
export const FileRestoreSchema = z.object({ version: z.number().int().min(1) });

// The longest description.
export const FILE_DESCRIPTION_MAX = 300;
// A change of a file, as the person makes it in Files: each field is optional. An empty description clears it; an
// empty folder takes the file out of its folder; `keep` answers the card of unused files.
export const FILE_FOLDER_MAX = 40;
export const FileUpdateSchema = z.object({
  description: z
    .string()
    .trim()
    .max(FILE_DESCRIPTION_MAX, problem('validation.atMostCharacters', { count: FILE_DESCRIPTION_MAX }))
    .optional(),
  name: z
    .string()
    .trim()
    .min(1, problem('validation.writeName'))
    .max(255, problem('validation.atMostCharacters', { count: 255 }))
    .optional(),
  folder: z
    .string()
    .trim()
    .max(FILE_FOLDER_MAX, problem('validation.atMostCharacters', { count: FILE_FOLDER_MAX }))
    .refine((folder) => !/[/\\\n]/.test(folder), problem('validation.folderName'))
    .optional(),
  keep: z.literal(true).optional(),
});

// The most files on one message.
export const MESSAGE_FILES_MAX = 10;
// The most pictures on one message.
export const MESSAGE_IMAGES_MAX = 8;

// Whether an assistant describes new files, and the models it sends them to, by their names: `text` for a text's start,
// `pictures` for pictures and scans; null where it has none that can. `model`: the same as `text`, kept for a while for
// pages of before.
// `assistant`: for a group's files, the member that writes the descriptions (the first that describes files).
export type DescribingView = {
  on: boolean;
  text: string | null;
  pictures: string | null;
  assistant?: { id: string; name: string };
};

// What Files tells the person in an assistant's chat: its files reached 1 GB, or which it has not used for 3 months.
export type FileNotice =
  | { id: string; kind: 'storage'; createdAt: string }
  | { id: string; kind: 'unused'; createdAt: string; files: (FileView & { lastUsedAt: string | null })[] };

// A file's text for its preview: at most PREVIEW_MAX_CHARS of it.
export type FileText = { id: string; name: string; kind: FileKind; text: string; truncated: boolean };

// A file on a person's message or of a reply's call, as its card shows it. `id` is null once the file was deleted.
// `version`: the content that it opens. `was`: the file has another content now; this one is `earlier` or, after a
// Restore, `undone`; one that is `gone` is no longer kept, and the card opens the present one.
export type MessageFile = {
  id: string | null;
  name: string;
  kind: FileKind;
  version?: number;
  was?: 'earlier' | 'undone' | 'gone';
};
