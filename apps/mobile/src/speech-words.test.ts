import { expect, it } from 'vitest';
import { hear, nothing, speechLanguage, wordsOf } from './speech-words';

it('puts the pieces of a long dictation together, also the one not finished', () => {
  let heard = hear(nothing, 'Buy', false);
  heard = hear(heard, 'Buy milk.', true);
  heard = hear(heard, ' And call', false);
  expect(wordsOf(heard)).toBe('Buy milk. And call');
  // iOS ends with an empty piece.
  expect(wordsOf(hear(hear(heard, ' And call Sara.', true), '', true))).toBe('Buy milk. And call Sara.');
  // Android's last piece can come empty after words.
  expect(wordsOf(hear(heard, '', true))).toBe('Buy milk. And call');
  expect(wordsOf(nothing)).toBe('');
});

it("listens for the phone's language, or the nearest one", () => {
  const offered = ['ar-EG', 'ar-SA', 'en-GB', 'en-US'];
  expect(speechLanguage('ar-SA', offered)).toBe('ar-SA');
  expect(speechLanguage('en_SA', offered)).toBe('en-US');
  expect(speechLanguage('ar', offered)).toBe('ar-EG');
  expect(speechLanguage('nl-NL', offered)).toBe('nl-NL');
  expect(speechLanguage('en-SA', [])).toBe('en-SA');
});
