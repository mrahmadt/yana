import { describe, expect, it } from 'vitest';
import { applied, plain, wholeAt } from './suggestions';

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
      line: 'I am vegetarian.',
    });
    expect(applied('', 'I am vegetarian.', null)).toEqual({ text: 'I am vegetarian.', line: 'I am vegetarian.' });
  });

  it('changes the piece in place, and gives the whole line it lands in', () => {
    expect(
      applied('My name is Omar.\nI live in Riyadh. I have two children.', 'I live in Jeddah.', 'I live in Riyadh.'),
    ).toEqual({
      text: 'My name is Omar.\nI live in Jeddah. I have two children.',
      line: 'I live in Jeddah. I have two children.',
    });
    expect(applied('I live in Riyadh.', 'I live in Jeddah.', 'Riyadh')).toBeNull();
  });
});

it('compares texts as they read: spaces, case and width ignored', () => {
  expect(plain('  I AM\tvegetarian. ')).toBe(plain('i am vegetarian.'));
  expect(plain('ＡＢＣ')).toBe('abc');
});
