import { describe, expect, it } from 'vitest';
import { alreadyIn, applied, makesSecret, plain, wholeAt } from './suggestions';

describe('the piece a change replaces', () => {
  const about = 'My name is Omar.\nI live in Riyadh. I work as a pharmacist.\nI have two children';

  it('is a whole line or a whole sentence', () => {
    expect(wholeAt(about, 'My name is Omar.')).toBe(0);
    expect(wholeAt(about, 'I live in Riyadh.')).toBe(about.indexOf('I live'));
    expect(wholeAt(about, 'I work as a pharmacist.')).toBe(about.indexOf('I work'));
    expect(wholeAt(about, 'I have two children')).toBe(about.indexOf('I have'));
    expect(wholeAt(about, '  I live in Riyadh.  ')).toBe(about.indexOf('I live'));
  });

  it('is refused when it is a part of a sentence, found twice, or not there', () => {
    expect(wholeAt(about, 'Riyadh')).toBeNull();
    expect(wholeAt(about, 'I live in Riyadh')).toBeNull();
    expect(wholeAt(about, 'name is Omar.')).toBeNull();
    expect(wholeAt(about, 'I have two')).toBeNull();
    expect(wholeAt('I run.\nI run.', 'I run.')).toBeNull();
    expect(wholeAt(about, 'I live in Jeddah.')).toBeNull();
    expect(wholeAt(about, '   ')).toBeNull();
  });

  it('ends an Arabic sentence at its question mark', () => {
    expect(wholeAt('أين أسكن؟ أسكن في الرياض.', 'أسكن في الرياض.')).toBe(10);
  });
});

describe('About you with a suggestion in it', () => {
  it('adds on a new line at the end, after any trailing space', () => {
    expect(applied('I live in Riyadh.  \n\n', 'I am vegetarian.', null)).toEqual({
      text: 'I live in Riyadh.\nI am vegetarian.',
      near: 'I live in Riyadh.\nI am vegetarian.',
      nearBefore: 'I live in Riyadh.\n',
    });
    expect(applied('', 'I am vegetarian.', null)?.text).toBe('I am vegetarian.');
  });

  it('changes the piece in place, and gives the lines around it with and without the change', () => {
    expect(
      applied(
        'My name is Omar.\nI live in Riyadh. I have two children.\nI eat fish.\nI run.',
        'I live in Jeddah.',
        'I live in Riyadh.',
      ),
    ).toEqual({
      text: 'My name is Omar.\nI live in Jeddah. I have two children.\nI eat fish.\nI run.',
      near: 'My name is Omar.\nI live in Jeddah. I have two children.\nI eat fish.',
      nearBefore: 'My name is Omar.\nI live in Riyadh. I have two children.\nI eat fish.',
    });
    expect(applied('I live in Riyadh.', 'I live in Jeddah.', 'Riyadh')).toBeNull();
  });

  it('refuses a piece across two lines, which would take the line between', () => {
    const about = 'I live in Riyadh.\nI have two children.';
    expect(wholeAt(about, 'I live in Riyadh.\nI have two children.')).toBeNull();
    expect(applied(about, 'I live in Jeddah.', 'I live in Riyadh.\nI have two children.')).toBeNull();
  });
});

describe('a secret where the suggestion lands', () => {
  it('is found with the line before it, and only when the suggestion makes it', () => {
    const added = applied('My name is Omar.\nDoor PIN:', '4471', null);
    expect(added && makesSecret(added)).toBe(true);
    const plainLine = applied('My name is Omar.\nDoor PIN:', 'I am vegetarian.', null);
    expect(plainLine && makesSecret(plainLine)).toBe(false);
    // A code the person wrote themselves does not block a line beside it.
    const beside = applied('Door PIN: 4471', 'I am vegetarian.', null);
    expect(beside && makesSecret(beside)).toBe(false);
  });
});

describe('already in About you', () => {
  it('is a whole line or sentence, spaces, case and the closing mark ignored', () => {
    expect(alreadyIn('My name is Omar.\nI eat fish. I run.', '  i EAT fish ')).toBe(true);
    expect(alreadyIn('My name is Omar.\nI eat fish. I run.', 'I run.')).toBe(true);
    expect(alreadyIn('My name is Omar.', 'My name is Omar and I run.')).toBe(false);
  });

  it('is never a part of a longer sentence, which may say the opposite', () => {
    expect(alreadyIn('لا أعيش في الرياض.', 'أعيش في الرياض.')).toBe(false);
    expect(alreadyIn('I do not live in Riyadh.', 'live in Riyadh.')).toBe(false);
  });
});

it('compares texts as they read: spaces, case and width ignored', () => {
  expect(plain('  I AM\tvegetarian. ')).toBe(plain('i am vegetarian.'));
  expect(plain('ＡＢＣ')).toBe('abc');
});
