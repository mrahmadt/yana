import { readFileSync } from 'node:fs';
import { LOOKS } from '@app/contracts';
import { defaultLook, looks } from '@app/design/tokens';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LOOK_KEY, savedLook, showLook } from './look';

const kept = new Map<string, string>();
const marks = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => kept.set(key, value),
  removeItem: (key: string) => kept.delete(key),
};
const document = {
  documentElement: {
    getAttribute: (name: string) => marks.get(name) ?? null,
    setAttribute: (name: string, value: string) => marks.set(name, value),
    removeAttribute: (name: string) => marks.delete(name),
  },
};

beforeEach(() => {
  kept.clear();
  marks.clear();
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('document', document);
});
afterEach(() => vi.unstubAllGlobals());

it('has the looks of the design standard, Yana’s own first', () => {
  expect([...LOOKS].sort()).toEqual(Object.keys(looks).sort());
  expect(LOOKS[0]).toBe(defaultLook);
});

it('keeps a look and puts it on the page, and Yana’s own leaves no mark', () => {
  expect(savedLook()).toBe('sky');
  showLook('navy');
  expect([savedLook(), marks.get('data-look')]).toEqual(['navy', 'navy']);
  showLook('sky');
  expect([savedLook(), kept.size, marks.size]).toEqual(['sky', 0, 0]);
});

it('changes a page whose browser has the look already, from another tab', () => {
  kept.set(LOOK_KEY, 'navy');
  showLook('navy');
  expect(marks.get('data-look')).toBe('navy');
});

it('is on the page before the first paint, and a look that is gone is not', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const script = page.match(/<title>[\s\S]*?<script>([\s\S]*?)<\/script>/)?.[1] ?? '';
  const start = (look: string) => {
    marks.clear();
    kept.set(LOOK_KEY, look);
    new Function('localStorage', 'document', script)(localStorage, document);
    return marks.get('data-look');
  };
  for (const look of LOOKS) expect(start(look)).toBe(look === defaultLook ? undefined : look);
  expect(start('gone')).toBeUndefined();
});
