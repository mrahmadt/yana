import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { pngInfo } from '../scripts/lib/png.mjs';

const kit = new URL('../', import.meta.url);
// The names that the AI may choose, as the contracts list them.
const source = readFileSync(new URL('../packages/contracts/src/ideas.ts', kit), 'utf8');
const list = source.match(/IDEA_PICTURES = \[([^\]]+)\]/)?.[1] ?? '';
const names = [...list.matchAll(/'([a-z]+)'/g)].map((found) => found[1]);

test('every idea picture has a name, and every name its picture', () => {
  assert.ok(names.length > 50 && names.includes('idea'), 'the names were not read from the contracts');
  const files = readdirSync(new URL('ideas/', kit)).sort();
  assert.deepEqual(files, names.map((name) => `${name}.png`).sort());
});

test('idea pictures are 256 pixels with transparency', () => {
  for (const name of names) {
    const info = pngInfo(readFileSync(new URL(`ideas/${name}.png`, kit)));
    assert.deepEqual(info, { width: 256, height: 256, colorType: 6 }, name);
  }
});
