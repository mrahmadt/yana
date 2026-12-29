// What a phone's keyboard does, as keys of the computer. A phone's keyboard tells of no keys, only of the new text of
// a field, so the field's text before and after are compared.

// The field always holds this much, so that Backspace has something to delete, and the keyboard tells of it.
export const KEPT = '  ';

const KEYS = {
  Backspace: 0xff08,
  Tab: 0xff09,
  Enter: 0xff0d,
  Escape: 0xff1b,
  ArrowLeft: 0xff51,
  ArrowUp: 0xff52,
  ArrowRight: 0xff53,
  ArrowDown: 0xff54,
  ShiftLeft: 0xffe1,
  ControlLeft: 0xffe3,
};
export type ScreenKey = keyof typeof KEYS;

// A key as the screen's protocol names it.
export type Press = { keysym: number; code: string | null };

export const press = (code: ScreenKey): Press => ({ keysym: KEYS[code], code });

function pressLetter(letter: string): Press {
  if (letter === '\n') return press('Enter');
  if (letter === '\t') return press('Tab');
  const point = letter.codePointAt(0) ?? 0;
  // Latin letters and signs have their own number; every other letter has its Unicode one with this mark.
  return { keysym: point <= 0xff ? point : 0x01000000 | point, code: null };
}

// The keys that make `after` of `before`: Backspace for what went from the end, then the new letters. An automatic
// correction and Arabic or Asian input change letters that were typed already; those are deleted and typed again.
export function pressesFor(before: string, after: string): Press[] {
  const was = [...before];
  const is = [...after];
  let same = 0;
  while (same < was.length && same < is.length && was[same] === is[same]) same++;
  // Deleting into what the field always holds is one Backspace, however much of it the keyboard took.
  const typed = was.length - Math.max(same, KEPT.length);
  const deleted = same < KEPT.length && was.length >= KEPT.length ? typed + 1 : was.length - same;
  return [...Array<Press>(deleted).fill(press('Backspace')), ...is.slice(same).map(pressLetter)];
}
