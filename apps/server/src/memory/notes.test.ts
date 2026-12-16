import { describe, expect, it } from 'vitest';
import { charsOf, editNotes, NOTES_MAX_CHARS, noteEntries, notesUsed } from './notes';

const NOTES = 'Lives in Riyadh\nPrefers short answers\nWrites in Arabic and English';

describe('editNotes', () => {
  it('adds a fact as the last line, trimmed', () => {
    expect(editNotes(NOTES, { content: '  Has two cats \n' })).toEqual({
      ok: true,
      content: `${NOTES}\nHas two cats`,
      change: 'added',
      note: 'Has two cats',
      before: null,
    });
    // The blank lines at the end of the notes go, and an old_text that is blank counts as none.
    expect(editNotes('Lives in Riyadh\n\n  \n', { content: 'Has two cats', oldText: ' \n' })).toEqual({
      ok: true,
      content: 'Lives in Riyadh\nHas two cats',
      change: 'added',
      note: 'Has two cats',
      before: null,
    });
    expect(editNotes('', { content: 'Has two cats' })).toEqual({
      ok: true,
      content: 'Has two cats',
      change: 'added',
      note: 'Has two cats',
      before: null,
    });
  });

  it('keeps a fact that is a note already', () => {
    const spaced = 'Lives in Riyadh\n  Prefers short answers \nWrites in Arabic and English';
    expect(editNotes(spaced, { content: ' Prefers short answers' })).toEqual({
      ok: true,
      content: spaced,
      change: 'kept',
      note: 'Prefers short answers',
      before: null,
    });
    // A run of two lines is kept as well, but not two lines that do not follow each other, nor a part of a line.
    expect(editNotes(spaced, { content: 'Prefers short answers\nWrites in Arabic and English' })).toEqual({
      ok: true,
      content: spaced,
      change: 'kept',
      note: 'Prefers short answers\nWrites in Arabic and English',
      before: null,
    });
    expect(editNotes(spaced, { content: 'Lives in Riyadh\nWrites in Arabic and English' })).toMatchObject({
      ok: true,
      change: 'added',
    });
    expect(editNotes(spaced, { content: 'Prefers short' })).toMatchObject({ ok: true, change: 'added' });
    // A blank fact has nothing to add.
    expect(editNotes(spaced, { content: ' \n ' })).toEqual({
      ok: true,
      content: spaced,
      change: 'kept',
      note: null,
      before: null,
    });
  });

  it('changes the one note that old_text touches, and says what it was', () => {
    expect(editNotes(NOTES, { content: ' Prefers detailed answers ', oldText: 'short answers' })).toEqual({
      ok: true,
      content: 'Lives in Riyadh\nPrefers detailed answers\nWrites in Arabic and English',
      change: 'changed',
      note: 'Prefers detailed answers',
      before: 'Prefers short answers',
    });
    // A note that says the fact already is kept as it is.
    expect(editNotes(NOTES, { content: 'Prefers short answers', oldText: 'short' })).toEqual({
      ok: true,
      content: NOTES,
      change: 'kept',
      note: 'Prefers short answers',
      before: 'Prefers short answers',
    });
  });

  it('removes the note that old_text touches when the content is empty', () => {
    expect(editNotes(NOTES, { content: '', oldText: 'Riyadh' })).toEqual({
      ok: true,
      content: 'Prefers short answers\nWrites in Arabic and English',
      change: 'removed',
      note: null,
      before: 'Lives in Riyadh',
    });
    expect(editNotes(NOTES, { content: ' \n ', oldText: 'Arabic and English' })).toEqual({
      ok: true,
      content: 'Lives in Riyadh\nPrefers short answers',
      change: 'removed',
      note: null,
      before: 'Writes in Arabic and English',
    });
    expect(editNotes('Lives in Riyadh', { content: '', oldText: 'Lives in Riyadh' })).toEqual({
      ok: true,
      content: '',
      change: 'removed',
      note: null,
      before: 'Lives in Riyadh',
    });
  });

  it('refuses old_text that matches no note, and lists every note', () => {
    const notes = '\nLives in Riyadh\n\n  Prefers short answers\n';
    expect(noteEntries(notes)).toEqual(['Lives in Riyadh', '  Prefers short answers']);
    expect(editNotes(notes, { content: 'Lives in Jeddah', oldText: 'Dammam' })).toEqual({
      ok: false,
      code: 'no_match',
      entries: ['Lives in Riyadh', '  Prefers short answers'],
    });
    // old_text is matched as it is written, capitals and all.
    expect(editNotes(notes, { content: 'Lives in Jeddah', oldText: 'riyadh' })).toMatchObject({
      ok: false,
      code: 'no_match',
    });
  });

  it('refuses old_text that matches more than one note, and lists those notes', () => {
    const notes = 'Prefers short answers\nLives in Riyadh\nPrefers tea to coffee';
    expect(editNotes(notes, { content: 'Prefers green tea', oldText: 'Prefers' })).toEqual({
      ok: false,
      code: 'many_matches',
      entries: ['Prefers short answers', 'Prefers tea to coffee'],
    });
  });

  it('counts two places in one note as one match', () => {
    const notes = 'Drinks tea in the morning and tea at night\nLives in Riyadh';
    expect(editNotes(notes, { content: 'Drinks coffee', oldText: 'tea' })).toEqual({
      ok: true,
      content: 'Drinks coffee\nLives in Riyadh',
      change: 'changed',
      note: 'Drinks coffee',
      before: 'Drinks tea in the morning and tea at night',
    });
  });

  it('changes every line that old_text spans', () => {
    const notes = 'Lives in Riyadh\nWorks at a bank,\nas a teller\nPrefers tea';
    expect(editNotes(notes, { content: 'Works at a bank as a teller', oldText: 'bank,\nas a' })).toEqual({
      ok: true,
      content: 'Lives in Riyadh\nWorks at a bank as a teller\nPrefers tea',
      change: 'changed',
      note: 'Works at a bank as a teller',
      before: 'Works at a bank,\nas a teller',
    });
  });

  it('refuses to grow notes past 4096 characters, and lets any change shrink them', () => {
    // An Arabic letter is one character, as an English one is: 4,000 letters, a line end and 90 more make 4,091
    // characters, and 100 more would make 4,101.
    const arabic = 'ع'.repeat(4000);
    expect(editNotes(arabic, { content: 'ب'.repeat(90) })).toEqual({
      ok: true,
      content: `${arabic}\n${'ب'.repeat(90)}`,
      change: 'added',
      note: 'ب'.repeat(90),
      before: null,
    });
    expect(editNotes(arabic, { content: 'ب'.repeat(100) })).toEqual({
      ok: false,
      code: 'notes_full',
      entries: [arabic],
    });
    // Notes that the person grew to 6,000 characters: 17 notes of 352 characters, and 16 line ends.
    const notes = Array.from({ length: 17 }, (_, n) => `Note ${String(n).padStart(2, '0')}: ${'x'.repeat(343)}`);
    const grown = notes.join('\n');
    expect(charsOf(grown)).toBe(6000);
    expect(editNotes(grown, { content: '', oldText: 'Note 03:' })).toEqual({
      ok: true,
      content: [...notes.slice(0, 3), ...notes.slice(4)].join('\n'),
      change: 'removed',
      note: null,
      before: notes[3],
    });
    expect(editNotes(grown, { content: 'Note 05: short', oldText: 'Note 05:' })).toEqual({
      ok: true,
      content: [...notes.slice(0, 5), 'Note 05: short', ...notes.slice(6)].join('\n'),
      change: 'changed',
      note: 'Note 05: short',
      before: notes[5],
    });
    // A new note, or a change that makes a note longer, would grow them.
    expect(editNotes(grown, { content: 'Note 17: new' })).toEqual({ ok: false, code: 'notes_full', entries: notes });
    expect(editNotes(grown, { content: `${notes[5]} and more`, oldText: 'Note 05:' })).toEqual({
      ok: false,
      code: 'notes_full',
      entries: notes,
    });
  });

  it('takes Windows line ends for line ends', () => {
    expect(
      editNotes('Lives in Riyadh\r\nWorks at a bank\r\nPrefers tea', {
        content: 'Works in Jeddah',
        oldText: 'Riyadh\r\nWorks',
      }),
    ).toEqual({
      ok: true,
      content: 'Works in Jeddah\nPrefers tea',
      change: 'changed',
      note: 'Works in Jeddah',
      before: 'Lives in Riyadh\nWorks at a bank',
    });
    // A lone carriage return ends a line as well.
    expect(editNotes('Lives in Riyadh\rPrefers tea', { content: 'Prefers tea\r\n' })).toEqual({
      ok: true,
      content: 'Lives in Riyadh\rPrefers tea',
      change: 'kept',
      note: 'Prefers tea',
      before: null,
    });
    expect(editNotes('Lives in Riyadh\r\n', { content: 'Prefers tea\rto coffee' })).toEqual({
      ok: true,
      content: 'Lives in Riyadh\nPrefers tea\nto coffee',
      change: 'added',
      note: 'Prefers tea\nto coffee',
      before: null,
    });
  });

  it('counts characters as a person does', () => {
    expect(charsOf('ب')).toBe(1);
    expect(charsOf('😀')).toBe(1);
    expect(notesUsed('ab')).toBe('2 of 4096 characters');
    expect(NOTES_MAX_CHARS).toBe(4096);
    // An emoji is two units of a JavaScript string, and still one character of the notes: 4,000 of them, a line end
    // and 95 more fill the notes exactly.
    const emoji = '😀'.repeat(4000);
    expect(editNotes(emoji, { content: '😀'.repeat(95) })).toMatchObject({ ok: true, change: 'added' });
    expect(editNotes(emoji, { content: '😀'.repeat(96) })).toMatchObject({ ok: false, code: 'notes_full' });
  });
});
