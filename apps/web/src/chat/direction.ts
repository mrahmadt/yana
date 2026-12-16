// The letters of the scripts written right to left: Hebrew, Arabic, Syriac, Thaana, NKo, Samaritan, Mandaic and their
// supplements and presentation forms, and the right-to-left scripts outside the Basic Multilingual Plane.
const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
const LETTER = /\p{L}/u;

// The share of its words from which a text reads right to left.
const RIGHT_TO_LEFT_SHARE = 0.3;

// The direction of a text, by its words: right to left once about a third of them are in a right-to-left script, so
// that an Arabic sentence full of English terms ("ما الفرق بين React Server Components و Client Components؟") reads
// right to left, and an English one that quotes an Arabic word ("The Arabic word for book is كتاب.") left to right.
// Words count, not letters, because English terms are long and Arabic words short; and not the first letter alone,
// which is what `dir="auto"` goes by. A word is in the script of its first letter. No letters at all (digits, emoji):
// no direction, and the text follows what is around it. Ported from the archive (`apps/web/src/lib/direction.ts`).
export function textDirection(text: string): 'ltr' | 'rtl' | undefined {
  let words = 0;
  let rightToLeft = 0;
  for (const word of text.split(/\s+/u)) {
    // Letters only: Arabic-Indic digits, Arabic punctuation and vowel marks sit in the same blocks but decide nothing.
    const letter = [...word].find((char) => LETTER.test(char));
    if (letter === undefined) continue;
    words += 1;
    if (RIGHT_TO_LEFT.test(letter)) rightToLeft += 1;
  }
  if (words === 0) return undefined;
  return rightToLeft / words >= RIGHT_TO_LEFT_SHARE ? 'rtl' : 'ltr';
}

// The `dir` of an element that holds or takes text that a person or an assistant wrote: the direction of its words,
// or what the browser makes of it when it has no letters yet.
export function dirOf(text: string): 'ltr' | 'rtl' | 'auto' {
  return textDirection(text) ?? 'auto';
}
