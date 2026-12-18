import { type FileView, MESSAGE_FILES_MAX } from '@app/contracts';
import type { FileRef } from '../files/files';

// A file in the message box: uploading (`file` and `error` null), ready (`file`), or refused (`error`). `key` tells
// the chips apart while they upload.
export type Attachment = { key: string; name: string; file: FileRef | null; error: string | null };

// What the person has in an assistant's message box: the words and the files waiting to go with them, in order.
export type Draft = { text: string; attached: Attachment[] };

export const emptyDraft: Draft = { text: '', attached: [] };

// Each assistant's message box while the app is open, so that visiting its Files and coming back keeps it. Not kept
// across a reload.
const drafts = new Map<string, Draft>();

export const draftOf = (assistantId: string): Draft => drafts.get(assistantId) ?? emptyDraft;

export function keepDraft(assistantId: string, draft: Draft): void {
  // Only ready files are kept: an upload belongs to the page that started it, and a refusal was already read.
  const kept = { text: draft.text, attached: draft.attached.filter((item) => item.file !== null) };
  if (kept.text === '' && kept.attached.length === 0) drafts.delete(assistantId);
  else drafts.set(assistantId, kept);
}

// The box after a send was refused: the words and the files of that send come back together, but only into a box that
// is still as the send left it. Anything typed or attached since stays as it is.
export function afterRefusal(now: Draft, sent: Draft): Draft {
  return now.text === '' && now.attached.length === 0 ? sent : now;
}

let counter = 0;
const nextKey = () => {
  counter += 1;
  return `a${counter}`;
};

// Files picked, added after those in the box, up to MESSAGE_FILES_MAX in all. `added` are the new chips, which upload;
// `left` counts the files that did not fit.
export function addPicked(
  list: Attachment[],
  names: string[],
): { attached: Attachment[]; added: Attachment[]; left: number } {
  const room = Math.max(MESSAGE_FILES_MAX - list.length, 0);
  const added = names.slice(0, room).map((name) => ({ key: nextKey(), name, file: null, error: null }));
  return { attached: [...list, ...added], added, left: names.length - added.length };
}

// A file from Files put on the message (Use in chat): once, and only while there is room.
export function addReady(list: Attachment[], file: FileRef): Attachment[] {
  if (list.some((item) => item.file?.id === file.id) || list.length >= MESSAGE_FILES_MAX) return list;
  return [...list, { key: nextKey(), name: file.name, file, error: null }];
}

// The box once an upload ended. A chip removed meanwhile stays removed; the same file twice keeps the first chip.
export function settleUpload(list: Attachment[], key: string, result: FileView | { error: string }): Attachment[] {
  if (!list.some((item) => item.key === key)) return list;
  if ('error' in result) return list.map((item) => (item.key === key ? { ...item, error: result.error } : item));
  if (list.some((item) => item.key !== key && item.file?.id === result.id))
    return list.filter((item) => item.key !== key);
  const file = { id: result.id, name: result.name, kind: result.kind };
  return list.map((item) => (item.key === key ? { ...item, name: result.name, file } : item));
}

// The ids that go with the message, in the order of the chips.
export const readyFiles = (list: Attachment[]): FileRef[] => list.flatMap((item) => (item.file ? [item.file] : []));

export const isUploading = (list: Attachment[]) => list.some((item) => item.file === null && item.error === null);

// Runs the tasks, at most `limit` at a time, in order of start.
export async function runLimited(tasks: (() => Promise<void>)[], limit = 3): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const task = tasks[next];
      next += 1;
      await task?.();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
}
