import { z } from 'zod';

// An assistant's files, within one person's account.

// The largest file, in bytes of the original.
export const FILE_MAX_BYTES = 10 * 1024 * 1024;
// The most of a file's text that a preview shows.
export const PREVIEW_MAX_CHARS = 200_000;

// Word, Excel and PowerPoint files (.docx, .xlsx, .pptx): kept as they came, with their text beside them.
export const OFFICE_KINDS = ['word', 'excel', 'powerpoint'] as const;
export type OfficeKind = (typeof OFFICE_KINDS)[number];

// For the icon and the preview. An image is a JPEG, PNG, WebP or GIF picture, and a pdf a PDF, known by their bytes. A video is
// an MP4 that an assistant made.
export type FileKind = 'text' | 'markdown' | 'csv' | 'json' | 'code' | 'image' | 'pdf' | 'video' | OfficeKind;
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
};

// The longest description.
export const FILE_DESCRIPTION_MAX = 300;
// A change of a file, as the person makes it in Files: each field is optional. An empty description clears it; an
// empty folder takes the file out of its folder; `keep` answers the card of unused files.
export const FILE_FOLDER_MAX = 40;
export const FileUpdateSchema = z.object({
  description: z.string().trim().max(FILE_DESCRIPTION_MAX, 'At most 300 characters').optional(),
  name: z.string().trim().min(1, 'Write a name').max(255, 'At most 255 characters').optional(),
  folder: z
    .string()
    .trim()
    .max(FILE_FOLDER_MAX, 'At most 40 characters')
    .refine((folder) => !/[/\\\n]/.test(folder), 'A folder name has no / or line break')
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

// What Files tells the person in an assistant's chat: its files reached 100 MB, or which it has not used for 3 months.
export type FileNotice =
  | { id: string; kind: 'storage'; createdAt: string }
  | { id: string; kind: 'unused'; createdAt: string; files: (FileView & { lastUsedAt: string | null })[] };

// A file's text for its preview: at most PREVIEW_MAX_CHARS of it.
export type FileText = { id: string; name: string; kind: FileKind; text: string; truncated: boolean };

// A file on a person's message, as its card shows it. `id` is null once the file was deleted.
export type MessageFile = { id: string | null; name: string; kind: FileKind };
