import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { appIconSvg, ICON_SPECS } from '../src/app-icon.mjs';
import { allowedKites, assistantSvg, EXPRESSIONS, SAMPLE_KITE } from '../src/assistants.mjs';
import { LOCKUP_FILES, lockup } from '../src/lockups.mjs';
import { motionSvg, outlineSvg, STATES } from '../src/motion.mjs';

const kit = new URL('../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, kit), 'utf8');

// The SVGs that the build writes straight from src/ must be what src/ draws now, so a source changed without a rebuild
// fails here.
test('generated SVGs are up to date', () => {
  const expected = new Map();
  for (const entry of LOCKUP_FILES) expected.set(entry.file, lockup(entry));
  for (const spec of ICON_SPECS.filter(({ file }) => file.endsWith('.svg'))) {
    expected.set(`app-icons/${spec.file}`, appIconSvg(spec));
  }
  for (const { shape, colour } of allowedKites()) {
    expected.set(`assistants/svg/${shape}-${colour}.svg`, assistantSvg({ shape, colour, size: 256 }));
    expected.set(`assistants/svg-small/${shape}-${colour}.svg`, assistantSvg({ shape, colour, size: 24 }));
  }
  for (const expression of EXPRESSIONS) {
    expected.set(`assistants/expressions/${expression}.svg`, assistantSvg({ ...SAMPLE_KITE, size: 256, expression }));
  }
  for (const state of STATES) {
    expected.set(`motion/${state}.svg`, motionSvg({ ...SAMPLE_KITE, state }));
    expected.set(`motion/${state}-still.svg`, motionSvg({ ...SAMPLE_KITE, state, still: true }));
    expected.set('motion/working-outline.svg', outlineSvg());
    expected.set('motion/working-outline-still.svg', outlineSvg({ still: true }));
  }
  const stale = [...expected].filter(([file, svg]) => read(file) !== svg).map(([file]) => file);
  assert.deepEqual(stale, [], 'out of date: run node brand/scripts/build.mjs');
});
