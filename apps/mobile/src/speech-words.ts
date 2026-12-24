// What the phone's speech service has heard: finished pieces, and the last one while it may still change.
export type Heard = { done: string; now: string };

export const nothing: Heard = { done: '', now: '' };

const join = (a: string, b: string) => [a, b.trim()].filter(Boolean).join(' ');

export function hear(heard: Heard, transcript: string, final: boolean): Heard {
  // Android can end a piece with nothing in it: what it last heard stands.
  return final ? { done: join(heard.done, transcript || heard.now), now: '' } : { ...heard, now: transcript };
}

export const wordsOf = ({ done, now }: Heard) => join(done, now);

// The language to listen for: the phone's own, or the nearest one the service has, such as en-US for en-SA. A service
// that names none (Android 12 and older) is asked for the phone's own.
export function speechLanguage(own: string, offered: string[]): string {
  const plain = (tag: string) => tag.replace(/_/g, '-').toLowerCase();
  const first = (tag: string) => plain(tag).split('-')[0];
  const same = offered.filter((tag) => first(tag) === first(own));
  return same.find((tag) => plain(tag) === plain(own)) ?? same.find((tag) => plain(tag) === 'en-us') ?? same[0] ?? own;
}
