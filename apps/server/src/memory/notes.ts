// An assistant's notes about its person: the rules by which remember changes them. Ported from the archive
// (`apps/api/src/memory/notes.ts`), with its tests. The notes are lines of text, one fact to a line. Their size is
// counted in code points, so that a note in Arabic takes as much of the room as one in English.

// The most characters that the assistant may grow its notes to. It may still shrink notes that are longer.
export const NOTES_MAX_CHARS = 4096;

// The length of a text in characters, as a person counts them: an emoji is one, where string.length counts it as two.
export function charsOf(text: string): number {
  return [...text].length;
}

// How full the notes are, as the instructions and remember tell the assistant.
export function notesUsed(content: string): string {
  return `${charsOf(content)} of ${NOTES_MAX_CHARS} characters`;
}

// A carriage return ends a line, alone or before a line feed, as a line feed does.
const withLineFeeds = (text: string) => text.replace(/\r\n?/g, '\n');
const isBlank = (line: string) => line.trim() === '';

// The notes, one for each line that is not blank, as they are written.
export function noteEntries(content: string): string[] {
  return withLineFeeds(content)
    .split('\n')
    .filter((line) => !isBlank(line));
}

// What a call to remember did to the notes: it added the fact as a note, kept it as a note that was there already,
// changed the note that old_text touched, or removed it.
export type NoteChange = {
  change: 'added' | 'kept' | 'changed' | 'removed';
  // The note as it is now; null once removed, and for a blank fact, which keeps nothing.
  note: string | null;
  // The lines that old_text touched, as they were; null without old_text.
  before: string | null;
};

// The notes after an edit, with what it changed, or why it was refused: old_text matches no note, or more than one, or
// the edit would grow the notes past NOTES_MAX_CHARS. A refusal lists the notes that the assistant can choose from.
export type NotesEdit =
  | ({ ok: true; content: string } & NoteChange)
  | { ok: false; code: 'no_match' | 'many_matches' | 'notes_full'; entries: string[] };

// Whether the lines hold the lines of a run one after another, each compared trimmed.
function holdsRun(lines: string[], run: string[]): boolean {
  const trimmed = lines.map((line) => line.trim());
  const wanted = run.map((line) => line.trim());
  return trimmed.some((_, start) => wanted.every((line, offset) => trimmed[start + offset] === line));
}

// The lines that each place where `text` occurs in the notes touches, from the first to the last, each run of lines
// once. Places may overlap, so that a text that could be read two ways is found both ways.
function placesOf(notes: string, text: string): Array<{ first: number; last: number }> {
  const span = text.split('\n').length - 1;
  const firsts: number[] = [];
  let line = 0;
  let counted = 0;
  for (let at = notes.indexOf(text); at !== -1; at = notes.indexOf(text, at + 1)) {
    line += notes.slice(counted, at).split('\n').length - 1;
    counted = at;
    if (firsts.at(-1) !== line) {
      firsts.push(line);
    }
  }
  return firsts.map((first) => ({ first, last: first + span }));
}

// The edit, unless it would grow the notes past NOTES_MAX_CHARS: a result over the limit that has more characters than
// the notes had is refused, with every note. A change that does not grow them always goes through, so that the assistant
// can tidy notes that are longer.
function unlessFull(current: string, content: string, change: NoteChange): NotesEdit {
  const chars = charsOf(content);
  if (chars > NOTES_MAX_CHARS && chars > charsOf(current)) {
    return { ok: false, code: 'notes_full', entries: noteEntries(current) };
  }
  return { ok: true, content, ...change };
}

// The notes after remember saves `content` as a fact, or, with `oldText`, changes or removes the note that it touches.
// A carriage return ends a line, in the notes and in the edit, and the fact is the content trimmed, as is old_text.
// - Without old_text, or with a blank one, a fact that is a line of the notes already, or a run of their lines, compared
//   trimmed, is kept, and the notes stay as they are. Any other fact becomes their last line, after their trailing blank
//   lines. A blank fact has nothing to add, and keeps the notes as they are.
// - With old_text, each place where it occurs touches the lines that it spans, and places that touch the same lines
//   count once. None is no_match, with every note, and more than one is many_matches, with the lines that each touches.
//   One has its lines become the fact (changed, or kept when they say the fact already), or taken out when the fact is
//   empty (removed).
export function editNotes(current: string, edit: { content: string; oldText?: string }): NotesEdit {
  const notes = withLineFeeds(current);
  const lines = notes.split('\n');
  const fact = withLineFeeds(edit.content).trim();
  const oldText = withLineFeeds(edit.oldText ?? '').trim();
  if (oldText === '') {
    if (fact === '' || holdsRun(lines, fact.split('\n'))) {
      return { ok: true, content: current, change: 'kept', note: fact === '' ? null : fact, before: null };
    }
    const lastNote = lines.findLastIndex((line) => !isBlank(line));
    return unlessFull(current, [...lines.slice(0, lastNote + 1), fact].join('\n'), {
      change: 'added',
      note: fact,
      before: null,
    });
  }
  const places = placesOf(notes, oldText);
  const linesOfPlace = ({ first, last }: { first: number; last: number }) => lines.slice(first, last + 1);
  const [place, ...others] = places;
  if (place === undefined) {
    return { ok: false, code: 'no_match', entries: noteEntries(current) };
  }
  if (others.length > 0) {
    return { ok: false, code: 'many_matches', entries: places.map((each) => linesOfPlace(each).join('\n')) };
  }
  const touched = linesOfPlace(place);
  const before = touched.join('\n');
  const replaced = (by: string[]) => [...lines.slice(0, place.first), ...by, ...lines.slice(place.last + 1)].join('\n');
  if (fact === '') {
    return unlessFull(current, replaced([]), { change: 'removed', note: null, before });
  }
  const factLines = fact.split('\n');
  if (touched.length === factLines.length && holdsRun(touched, factLines)) {
    return { ok: true, content: current, change: 'kept', note: fact, before };
  }
  return unlessFull(current, replaced([fact]), { change: 'changed', note: fact, before });
}
