import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const kit = new URL('../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, kit), 'utf8');
const loadOutlines = () => JSON.parse(read('src/outlines.json'));

test('fonts and licences are present', () => {
  for (const font of ['fonts/Gabarito-VF.ttf', 'fonts/RethinkSans-VF.ttf']) {
    assert.ok(existsSync(new URL(font, kit)), `${font} is missing`);
  }
  for (const licence of ['fonts/Gabarito-OFL.txt', 'fonts/RethinkSans-OFL.txt']) {
    assert.match(read(licence), /SIL OPEN FONT LICENSE Version 1\.1/);
  }
});

test('outlines cover every string', () => {
  const outlines = loadOutlines();
  assert.deepEqual(Object.keys(outlines), ['yana', 'Desktop', 'Cloud', 'Server', 'Assistants']);
  for (const [text, entry] of Object.entries(outlines)) {
    assert.equal(entry.glyphs.map((g) => g.char).join(''), text);
    let previousX = Number.NEGATIVE_INFINITY;
    for (const glyph of entry.glyphs) {
      assert.match(glyph.d, /^M/, `${text}/${glyph.char} has no outline`);
      assert.ok(glyph.advance > 0, `${text}/${glyph.char} has no advance`);
      assert.ok(glyph.x > previousX, `${text}/${glyph.char} is not after the glyph before it`);
      previousX = glyph.x;
    }
  }
});

test('weights are applied', () => {
  const outlines = loadOutlines();
  assert.equal(outlines.yana.font, 'Gabarito');
  assert.equal(outlines.yana.appliedWght, 800);
  for (const text of ['Desktop', 'Cloud', 'Server', 'Assistants']) {
    assert.equal(outlines[text].font, 'Rethink Sans');
    assert.equal(outlines[text].appliedWght, 600);
  }
});
