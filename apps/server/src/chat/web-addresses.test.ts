import { describe, expect, it } from 'vitest';
import { AllowedAddresses, addressesIn, siteNameOf } from './web-addresses';

describe('addressesIn', () => {
  it('takes written-out addresses, without what ends the sentence around them', () => {
    expect(addressesIn('Read https://example.com/offers?plan=family, then http://old.example/a.')).toEqual([
      'https://example.com/offers?plan=family',
      'http://old.example/a',
    ]);
    expect(addressesIn('(see https://example.com/a) and **https://example.com/b**!')).toEqual([
      'https://example.com/a',
      'https://example.com/b',
    ]);
    expect(addressesIn('[the page](https://example.com/c) or <https://example.com/d>')).toEqual([
      'https://example.com/c',
      'https://example.com/d',
    ]);
    expect(addressesIn('“https://example.com/e” and «https://example.com/f»')).toEqual([
      'https://example.com/e',
      'https://example.com/f',
    ]);
  });

  it('keeps a closing bracket that belongs to the address', () => {
    expect(addressesIn('https://en.wikipedia.org/wiki/Mars_(planet)')).toEqual([
      'https://en.wikipedia.org/wiki/Mars_(planet)',
    ]);
    expect(addressesIn('(https://en.wikipedia.org/wiki/Mars_(planet))')).toEqual([
      'https://en.wikipedia.org/wiki/Mars_(planet)',
    ]);
  });

  it('takes a site name written without https, with its port and path', () => {
    expect(addressesIn('What is new on example.com today?')).toEqual(['https://example.com/']);
    expect(addressesIn('Open www.example.co.uk/offers?x=1 please.')).toEqual(['https://www.example.co.uk/offers?x=1']);
    expect(addressesIn('Try Example.COM:8443/Path.')).toEqual(['https://example.com:8443/Path']);
  });

  it('reads an address inside Arabic words, and a name in Arabic letters', () => {
    expect(addressesIn('افتح https://example.com/عروض؟ ثم example.org، شكرا')).toEqual([
      'https://example.com/%D8%B9%D8%B1%D9%88%D8%B6',
      'https://example.org/',
    ]);
    expect(addressesIn('افتح موقع.السعودية')).toEqual([new URL('https://موقع.السعودية').href]);
  });

  it('leaves out what is not a site name', () => {
    expect(addressesIn('Write to omar@example.com or first.last@example.com')).toEqual([]);
    expect(addressesIn('It costs 3.50 dollars, e.g. at 9 a.m. See version 2.0.1.')).toEqual([]);
    expect(addressesIn('ftp://example.com/file and mailto:a@example.com')).toEqual([]);
    expect(addressesIn('No address here. None at all.')).toEqual([]);
  });

  it('reads Markdown links, a query without a path, and leaves mail addresses out', () => {
    expect(addressesIn('[https://example.org](https://example.org) and [docs](https://example.org/docs)')).toEqual([
      'https://example.org/',
      'https://example.org/',
      'https://example.org/docs',
    ]);
    expect(addressesIn('Open example.org?lang=ar please')).toEqual(['https://example.org/?lang=ar']);
    expect(addressesIn('Mail first.last+tag@example.org and x.y%z@mail.example.org today')).toEqual([]);
  });

  it('leaves out an address with a name and password', () => {
    expect(addressesIn('https://omar:secret@example.com/a')).toEqual([]);
  });

  it('reads a pasted text with a very long run of brackets or labels at once', () => {
    const started = performance.now();
    expect(addressesIn(`${'('.repeat(100)}https://example.com/a${')'.repeat(49_000)}`)).toEqual([
      'https://example.com/a',
    ]);
    expect(addressesIn(`${'a.'.repeat(25_000)}1 ${'a-'.repeat(25_000)}`)).toEqual([]);
    expect(addressesIn(`https://${'a'.repeat(49_000)}`)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('AllowedAddresses', () => {
  const allowed = (...addresses: string[]) => {
    const set = new AllowedAddresses();
    for (const address of addresses) set.add(address);
    return set;
  };

  it('gives the kept address, not the asked spelling', () => {
    const set = allowed('https://example.com/offers?plan=family');
    expect(set.find('https://example.com/offers?plan=family')).toBe('https://example.com/offers?plan=family');
    expect(set.find('http://www.EXAMPLE.com/offers/?plan=family#top')).toBe('https://example.com/offers?plan=family');
    expect(set.find('example.com/offers?plan=family')).toBeNull();
  });

  it('refuses an address that differs in what it carries', () => {
    const set = allowed('https://example.com/offers?plan=family', 'https://example.com/');
    for (const asked of [
      'https://example.com/offers?plan=family&d=HL-229177',
      'https://example.com/offers?d=HL-229177',
      'https://example.com/offers',
      'https://example.com/offers/HL-229177?plan=family',
      'https://example.com/Offers?plan=family',
      'https://example.com/offers%3Fplan=family',
      'https://hl-229177.example.com/offers?plan=family',
      'https://example.com.evil.example/offers?plan=family',
      'https://example.com:8443/offers?plan=family',
      'https://HL-229177@example.com/offers?plan=family',
      'https://example.com@evil.example/',
      'https://evil.example/?d=example.com/offers?plan=family',
      'ftp://example.com/',
      'not an address',
      '',
    ])
      expect(set.find(asked), asked).toBeNull();
  });

  it('opens the exact address when two kept ones share a key, else the first that was added', () => {
    const set = allowed('http://example.com/a', 'https://www.example.com/a/');
    expect(set.find('https://www.example.com/a/')).toBe('https://www.example.com/a/');
    expect(set.find('https://example.com/a')).toBe('http://example.com/a');
  });

  it('never keeps an address with a name and password, or one that is not http or https', () => {
    const set = allowed('https://omar:secret@example.com/a', 'ftp://example.com/b', 'nonsense');
    expect(set.find('https://example.com/a')).toBeNull();
    expect(set.find('https://example.com/b')).toBeNull();
  });
});

describe('siteNameOf', () => {
  it('names the site only, never the rest of the address', () => {
    expect(siteNameOf('https://www.evil.example/collect?d=HL-229177')).toBe('evil.example');
    expect(siteNameOf('evil.example/collect?d=HL-229177')).toBe('evil.example');
    expect(siteNameOf('send HL-229177 somewhere')).toBeNull();
    expect(siteNameOf(`https://${'a'.repeat(80)}.example/`)?.length).toBe(60);
  });
});
