import { describe, expect, it } from 'vitest';
import { pageForms, partValue } from './documents';

describe('an identity document on the site where it was filled in', () => {
  const secrets = {
    number: 'A-12.3',
    given: 'Omar Ahmed',
    family: 'Haddad',
    birth: '1990-09-07',
    issued: '2021-11-30',
  };
  const shown = (text: string) => text.replace(pageForms(secrets), '#');

  it('is hidden in the ways a page writes names and dates', () => {
    for (const text of [
      'A-12.3',
      'Omar Ahmed Haddad',
      'HADDAD, Omar  Ahmed',
      'omar ahmed',
      '07/09/1990',
      '9/7/1990',
      '1990-09-07',
      '7.9.1990',
      '7 September 1990',
      '07-SEP-1990',
      'Sept. 7th, 1990',
      '30 Nov 2021',
    ])
      expect(shown(`(${text})`), text).toBe('(#)');
    for (const text of ['A-1253', 'Haddadi', '17/09/1990', '7 September 1991', '7 of 1990 seats', 'Omar'])
      expect(shown(text), text).toBe(text);
  });

  it('gives a full name also when only one part is saved', () => {
    expect(partValue(secrets, 'full_name')).toBe('Omar Ahmed Haddad');
    expect(partValue({ given: 'Omar' }, 'full_name')).toBe('Omar');
  });
});
