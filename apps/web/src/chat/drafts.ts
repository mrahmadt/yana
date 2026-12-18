import type { FileRef } from '../files/files';

// What the person has in an assistant's message box: the words and the file waiting to go with them (`file` is null
// while it uploads).
export type Draft = { text: string; attached: { name: string; file: FileRef | null } | null };

export const emptyDraft: Draft = { text: '', attached: null };

// Each assistant's message box while the app is open, so that visiting its Files and coming back keeps it. Not kept
// across a reload.
const drafts = new Map<string, Draft>();

export const draftOf = (assistantId: string): Draft => drafts.get(assistantId) ?? emptyDraft;

export function keepDraft(assistantId: string, draft: Draft): void {
  // A file that is still uploading is not kept: the upload belongs to the page that started it.
  const kept = { text: draft.text, attached: draft.attached?.file ? draft.attached : null };
  if (kept.text === '' && kept.attached === null) drafts.delete(assistantId);
  else drafts.set(assistantId, kept);
}

// The box after a send was refused: the words and the file of that send come back together, but only into a box that
// is still as the send left it. Anything typed or attached since stays as it is.
export function afterRefusal(now: Draft, sent: Draft): Draft {
  return now.text === '' && now.attached === null ? sent : now;
}
