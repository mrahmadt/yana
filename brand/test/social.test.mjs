import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { pngInfo } from '../scripts/lib/png.mjs';
import { README_BUTTONS, SOCIAL } from '../src/social.mjs';

const kit = new URL('../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, kit), 'utf8');

test('sizes', () => {
  assert.deepEqual(
    SOCIAL.map((s) => s.name),
    ['og-image', 'readme-banner-light', 'readme-banner-dark', 'social-preview', 'docs-header', 'slide-title', 'avatar'],
  );
  for (const { name, width, height } of [...SOCIAL, ...README_BUTTONS]) {
    const file = new URL(`social/${name}.png`, kit);
    assert.ok(existsSync(file), `${name}.png is missing`);
    const info = pngInfo(readFileSync(file));
    assert.deepEqual([info.width, info.height], [width, height], name);
  }
});

test('self-contained sources', () => {
  for (const { name } of SOCIAL) {
    const html = read(`social/${name}.html`);
    assert.ok(html.includes('@font-face') && html.includes('base64'), `${name}.html does not embed its fonts`);
    assert.doesNotMatch(html, /(src|href)=["']https?:|url\(["']?https?:/, `${name}.html loads from the network`);
  }
});

test('lines are verbatim', () => {
  const og = read('social/og-image.html');
  assert.ok(og.includes('It flies on its own. You hold the string.'));
  assert.ok(og.includes('Assistants that do real work, and ask before anything big.'));
  assert.ok(read('social/social-preview.html').includes('You hold the string.'));
});
