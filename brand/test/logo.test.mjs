import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { masterKite } from '../src/kite.mjs';
import { LOCKUP_FILES } from '../src/lockups.mjs';
import { MONO } from '../src/palette.mjs';
import { TRACKING_EM, wordmarkGlyphs } from '../src/wordmark.mjs';

const kit = new URL('../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, kit), 'utf8');
const outlines = JSON.parse(read('src/outlines.json'));
const monoColour = { 'mono-deepsky': MONO.deepSky, 'mono-white': MONO.white, 'mono-black': MONO.black };
const sameLockup = (a, b) => a.layout === b.layout && a.descriptor === b.descriptor && a.detail === b.detail;

test('every kite detail comes in every variant', () => {
  // The book sends people to the small kite below 32 px and to the micro kite at 16 px, in colour or in one colour.
  for (const detail of ['small', 'micro']) {
    for (const variant of ['color-light', 'color-dark', 'mono-deepsky', 'mono-white', 'mono-black']) {
      const file = `logo/svg/yana-kite-${detail}-${variant}.svg`;
      assert.ok(
        LOCKUP_FILES.some((entry) => entry.file === file),
        `${file} is not in the kit`,
      );
    }
  }
  const micro = read('logo/svg/yana-kite-micro-color-light.svg');
  assert.ok(!micro.includes('class="spar"') && !micro.includes('class="tail"'), 'the micro kite has spars or a tail');
});

test('all logo files exist', () => {
  assert.equal(LOCKUP_FILES.length, 39);
  for (const { file } of LOCKUP_FILES) {
    assert.ok(existsSync(new URL(file, kit)), `${file} is missing`);
    const svg = read(file);
    assert.match(svg, /<svg[^>]*viewBox="/, `${file} has no viewBox`);
    assert.match(svg, /<title>[^<]+<\/title>/, `${file} has no title`);
  }
});

test('logos are pure vector', () => {
  for (const { file } of LOCKUP_FILES) {
    const svg = read(file);
    for (const banned of ['<text', 'Gradient', 'filter', '<image', 'shadow']) {
      assert.ok(!svg.includes(banned), `${file} contains ${banned}`);
    }
  }
});

test('the master kite leans left and has no face', () => {
  for (const { file, layout } of LOCKUP_FILES) {
    const svg = read(file);
    if (layout !== 'wordmark') assert.ok(svg.includes('rotate(-14 40 62)'), `${file} kite is not turned -14°`);
    assert.ok(!svg.includes('class="eye"'), `${file} gives the master kite a face`);
  }
});

test('mono uses one colour', () => {
  for (const { file, variant } of LOCKUP_FILES.filter((entry) => entry.variant.startsWith('mono-'))) {
    const colours = new Set(
      read(file)
        .match(/#[0-9A-Fa-f]{6}\b/g)
        .map((hex) => hex.toUpperCase()),
    );
    assert.deepEqual([...colours], [monoColour[variant]], `${file} uses ${[...colours].join(', ')}`);
  }
});

test('every lockup has a dark variant', () => {
  for (const light of LOCKUP_FILES.filter((entry) => entry.variant === 'color-light')) {
    assert.ok(
      LOCKUP_FILES.some((entry) => entry.variant === 'color-dark' && sameLockup(entry, light)),
      `${light.file} has no dark variant`,
    );
  }
});

test('detail levels', () => {
  const full = masterKite({ variant: 'color-light', detail: 'full' }).body;
  const small = masterKite({ variant: 'color-light', detail: 'small' }).body;
  const micro = masterKite({ variant: 'color-light', detail: 'micro' }).body;
  assert.ok(full.includes('class="tail"') && full.includes('class="spar"'));
  assert.ok(!small.includes('class="tail"') && small.includes('class="spar"'));
  assert.ok(!micro.includes('class="tail"') && !micro.includes('class="spar"'));
});

test('tracking', () => {
  const glyphs = wordmarkGlyphs();
  const raw = outlines.yana.glyphs.at(-1);
  const shift = 3 * TRACKING_EM * outlines.yana.unitsPerEm;
  assert.ok(Math.abs(glyphs.paths.at(-1).x - (raw.x + shift)) < 0.01);
  assert.ok(Math.abs(glyphs.width - (raw.x + shift + raw.advance)) < 0.5);
  const moves = glyphs.paths.map((p) => p.d.match(/M/g).length).reduce((a, b) => a + b, 0);
  assert.ok(moves >= 4, `only ${moves} subpaths`);
});

test('the compact lockup has no tail', () => {
  for (const variant of ['color-light', 'color-dark']) {
    assert.ok(!read(`logo/svg/yana-compact-${variant}.svg`).includes('class="tail"'), `${variant} has a tail`);
  }
});
