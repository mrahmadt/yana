import { describe, expect, it } from 'vitest';
import { addNote, changeNote, notesOf, oneLine } from './memory-notes';

const text = 'Maya is allergic to peanuts.\n\n  Bins go out on Wednesday.\r\nMaya is allergic to peanuts.';

describe('Basic memory as rows', () => {
  it('shows a note for each line that holds one', () => {
    expect(notesOf(text)).toEqual([
      'Maya is allergic to peanuts.',
      'Bins go out on Wednesday.',
      'Maya is allergic to peanuts.',
    ]);
    expect(notesOf(' \n ')).toEqual([]);
  });

  it('adds a note at the end', () => {
    expect(addNote('', 'One')).toBe('One');
    expect(addNote('One\n', 'Two')).toBe('One\nTwo');
  });

  it('changes or removes one line and keeps the rest', () => {
    expect(changeNote('One\n\nTwo\nThree', 'Two', '2')).toBe('One\n\n2\nThree');
    expect(changeNote('One\nTwo', 'One', null)).toBe('Two');
    expect(changeNote(text, 'Bins go out on Wednesday.', null)).not.toContain('Bins');
  });

  it('says when the note is gone', () => {
    expect(changeNote('One', 'Two', '2')).toBeNull();
  });

  it('makes one line of what was pasted', () => {
    expect(oneLine(' a\n  b\r\nc ')).toBe('a b c');
  });
});
