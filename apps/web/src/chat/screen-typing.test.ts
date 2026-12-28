import { describe, expect, it } from 'vitest';
import { KEPT, press, pressesFor } from './screen-typing';

const back = press('Backspace');
const letters = (text: string) => [...text].map((each) => ({ keysym: each.codePointAt(0), code: null }));

describe('typing on a phone, as keys of the computer', () => {
  it('sends new letters', () => {
    expect(pressesFor(KEPT, `${KEPT}a`)).toEqual(letters('a'));
    expect(pressesFor(`${KEPT}caf`, `${KEPT}café`)).toEqual(letters('é'));
  });

  it('sends Arabic and emoji as whole letters', () => {
    expect(pressesFor(KEPT, `${KEPT}س😀`)).toEqual([
      { keysym: 0x01000633, code: null },
      { keysym: 0x0101f600, code: null },
    ]);
  });

  it('corrects a word that the keyboard changed', () => {
    expect(pressesFor(`${KEPT}teh`, `${KEPT}the `)).toEqual([back, back, ...letters('he ')]);
  });

  it('sends Enter and Backspace', () => {
    expect(pressesFor(`${KEPT}a`, `${KEPT}a\n`)).toEqual([press('Enter')]);
    expect(pressesFor(`${KEPT}ab`, `${KEPT}a`)).toEqual([back]);
  });

  it('sends one Backspace when nothing typed is left, however much the keyboard deletes', () => {
    expect(pressesFor(KEPT, ' ')).toEqual([back]);
    expect(pressesFor(KEPT, '')).toEqual([back]);
    expect(pressesFor(`${KEPT}ab`, '')).toEqual([back, back, back]);
  });
});
