// The web addresses that a reply may open: those the person wrote in the chat, those a search returned and those a
// page read ended at. The model's own address only picks one of them.

// The longest address that a page read takes.
const MAX_ADDRESS = 2048;

// An address as it is kept: http or https, without a name and password, without its fragment. Null for anything else.
function kept(raw: string): string | null {
  const url = raw.length > MAX_ADDRESS ? null : URL.parse(raw);
  if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password)
    return null;
  url.hash = '';
  return url.href;
}

// What two spellings of one address share: the host without `www.` (with its port when it is not the default), the
// path without one slash at its end, and the query as it is. http and https count as the same.
function keyOf(address: string): string {
  const url = new URL(address);
  return `${url.host.replace(/^www\./, '')}${url.pathname.replace(/\/$/, '')}${url.search}`;
}

const NOT_IN_ADDRESS = '\\s<>"\'`“”‘’«»';
const WRITTEN = new RegExp(`https?://[^${NOT_IN_ADDRESS}]+`, 'giu');
// A mail address, which holds a site name that the person did not give as a page.
// From the start of a word only, so that a long word without @ is read once.
const MAIL = /(?<![^\s<>()[\]"'`“”‘’«»])[^\s@<>()[\]"'`“”‘’«»]+@[^\s@<>()[\]"'`“”‘’«»]+/gu;
// A site name without http: labels joined by dots that end in letters (or an xn-- label), then a port and a path. Not
// a part of a mail address or of a longer word.
const BARE = new RegExp(
  '(?<![\\p{L}\\p{N}@/.:_-])' +
    '(?:[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]{0,61}[\\p{L}\\p{N}])?\\.)+(?:xn--[a-z0-9-]{1,59}|\\p{L}{2,24})' +
    '(?![\\p{L}\\p{N}@_-])' +
    `(?::\\d{1,5})?(?:[/?][^${NOT_IN_ADDRESS}]*)?`,
  'giu',
);
const ENDS_A_SENTENCE = '.,;:!?*…،؛؟';
const CLOSES: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

// Without what ends the sentence around an address, and without a closing bracket that it holds no opening one for.
// One pass over the text: a pasted text can hold a very long run of brackets.
function withoutEnding(address: string): string {
  const counts: Record<string, number> = {};
  for (const character of address) if ('()[]{}'.includes(character)) counts[character] = (counts[character] ?? 0) + 1;
  let end = address.length;
  for (; end > 0; end -= 1) {
    const last = address[end - 1] ?? '';
    const opening = CLOSES[last];
    if (ENDS_A_SENTENCE.includes(last)) continue;
    if (!opening || (counts[last] ?? 0) <= (counts[opening] ?? 0)) break;
    counts[last] = (counts[last] ?? 0) - 1;
  }
  return address.slice(0, end);
}

// The addresses in what a person wrote, as they are kept: those written out, and site names without http, which get
// https.
export function addressesIn(text: string): string[] {
  const found: string[] = [];
  // A Markdown link, [words](address), ends one address where the next begins.
  const rest = text
    .replaceAll('](', '] (')
    .replace(WRITTEN, (address) => {
      found.push(withoutEnding(address));
      return ' ';
    })
    .replace(MAIL, ' ');
  for (const [name] of rest.matchAll(BARE)) found.push(`https://${withoutEnding(name)}`);
  return found.map(kept).filter((address) => address !== null);
}

// The site of an address the model asked for, for the line the page shows: never the rest of the address, which can
// hold what the model was told to send. Null when it names no site.
export function siteNameOf(asked: string): string | null {
  const address = kept(asked) ?? kept(`https://${asked}`);
  if (address === null) return null;
  const name = new URL(address).hostname.replace(/^www\./, '');
  return name.length > 60 ? `${name.slice(0, 59)}…` : name;
}

// The addresses a reply may open. `find` gives the one that an asked address picks, as it was kept: what is opened is
// never the spelling that the model wrote.
export class AllowedAddresses {
  private readonly byKey = new Map<string, string[]>();

  add(raw: string): void {
    const address = kept(raw);
    if (address === null) return;
    const same = this.byKey.get(keyOf(address));
    if (!same) this.byKey.set(keyOf(address), [address]);
    else if (!same.includes(address)) same.push(address);
  }

  // The exact address when it is kept, else the first kept one with the same key; null when none has it, and for
  // anything but a full http or https address.
  find(asked: string): string | null {
    const address = kept(asked);
    const same = address === null ? undefined : this.byKey.get(keyOf(address));
    if (address === null || !same) return null;
    return same.includes(address) ? address : (same[0] ?? null);
  }
}
