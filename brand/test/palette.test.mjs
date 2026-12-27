import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { contrastRatio, deltaE76 } from '../src/contrast.mjs';
import {
  CONTRAST_PAIRS,
  CORE,
  INTERFACE,
  KITE_COLOURS,
  KITE_EYES,
  KITE_TILE,
  KITE_TONES,
  SAFFRON_STRONG,
  TYPE_SCALE,
} from '../src/palette.mjs';

const kit = new URL('../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, kit), 'utf8');
const kebab = (key) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

test('contrast math', () => {
  assert.ok(Math.abs(contrastRatio('#000000', '#FFFFFF') - 21) < 0.01);
  assert.ok(Math.abs(contrastRatio('#777777', '#FFFFFF') - 4.48) < 0.01);
  assert.equal(contrastRatio('#0F2E4D', '#F5A524'), contrastRatio('#F5A524', '#0F2E4D'));
});

test('core colours match the spec', () => {
  assert.deepEqual(CORE, {
    saffron: '#F5A524',
    deepSky: '#0F2E4D',
    kiteRed: '#E23D2E',
    cloud: '#F8F6F1',
    leaf: '#2F8F5B',
  });
});

test('every pair meets its target', () => {
  const labels = CONTRAST_PAIRS.map((p) => p.label);
  for (const label of ['tile: red on tile', 'eyes on red', 'tile: red, second tone on tile', 'eyes on red, second tone']) {
    assert.ok(labels.includes(label), `missing pair: ${label}`);
  }
  for (const { label, fg, bg, min } of CONTRAST_PAIRS) {
    const ratio = contrastRatio(fg, bg);
    assert.ok(ratio >= min, `${label}: ${ratio.toFixed(2)} is below ${min}`);
  }
  assert.ok(contrastRatio(SAFFRON_STRONG, '#FFFFFF') >= 4.5, 'saffron strong is too pale for text on white');
});

test('screen error colours are distinct from kite red', () => {
  assert.ok(deltaE76(INTERFACE.light.danger, CORE.kiteRed) >= 20);
  assert.ok(deltaE76(INTERFACE.dark.danger, CORE.kiteRed) >= 20);
});

test('tokens match the palette and hold no screen colours', () => {
  const tokens = JSON.parse(read('tokens/tokens.json'));
  assert.deepEqual(tokens.color, { core: CORE, saffronStrong: SAFFRON_STRONG });
  assert.equal(tokens.kite.tile, KITE_TILE);
  assert.equal(tokens.kite.eyes, KITE_EYES);
  assert.deepEqual(tokens.kite.colours, KITE_COLOURS);
  assert.deepEqual(tokens.type, TYPE_SCALE);

  const css = read('tokens/tokens.css').toLowerCase();
  for (const [key, value] of Object.entries(CORE)) {
    assert.ok(css.includes(`--yana-core-${kebab(key)}: ${value.toLowerCase()};`), `tokens.css lacks ${key}`);
  }
  for (const property of css.match(/--[\w-]+(?=\s*:)/g)) {
    assert.match(property, /^--yana-(core|kite|font|saffron-strong)/, `${property} is not a brand token`);
  }
});

test('palette is the single source of colour', () => {
  const files = [];
  for (const dir of ['src', 'scripts']) {
    for (const entry of readdirSync(new URL(`${dir}/`, kit), { recursive: true })) {
      const rel = `${dir}/${entry}`;
      if (/\.(mjs|html)$/.test(rel) && rel !== 'src/palette.mjs') files.push(rel);
    }
  }
  for (const rel of files) {
    assert.doesNotMatch(read(rel), /#[0-9a-fA-F]{6}\b/, `${rel} hard-codes a colour`);
  }
});

test('every kite is folded in its own colour and one more', () => {
  assert.deepEqual(Object.keys(KITE_TONES), Object.keys(KITE_COLOURS));
  for (const [name, { lit, shade }] of Object.entries(KITE_TONES)) {
    assert.notEqual(lit, shade, name);
    assert.ok([lit, shade].includes(KITE_COLOURS[name]), `${name} lost its own colour`);
  }
});

test('each core colour is written once', () => {
  // Roles that use a core colour name it through CORE, so changing a core value reaches all of them.
  const source = read('src/palette.mjs').toLowerCase();
  for (const [name, hex] of Object.entries(CORE)) {
    const count = source.split(hex.toLowerCase()).length - 1;
    assert.equal(count, 1, `${name} (${hex}) is written ${count} times in palette.mjs`);
  }
  assert.equal(KITE_COLOURS.saffron, CORE.saffron);
  assert.equal(KITE_COLOURS.red, CORE.kiteRed);
  assert.equal(KITE_COLOURS.cloud, CORE.cloud);
});
