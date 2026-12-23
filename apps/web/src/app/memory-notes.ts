// Basic memory is one text with a note on each line. The page shows a row for each; these change one line of the text
// and leave the others as they are.

export const notesOf = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

// A note is one line, however it was typed or pasted.
export const oneLine = (text: string): string => text.trim().replace(/\s*[\r\n]+\s*/g, ' ');

export const addNote = (text: string, note: string): string => (text.trim() ? `${text.trimEnd()}\n${note}` : note);

// The text with `note` changed to `next`, or without it when `next` is null. Null: the note is not there any more.
export function changeNote(text: string, note: string, next: string | null): string | null {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((line) => line.trim() === note);
  if (at === -1) return null;
  lines.splice(at, 1, ...(next === null ? [] : [next]));
  return lines.join('\n');
}
