import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { pngInfo } from '../scripts/lib/png.mjs';
import { createRasterizer } from '../scripts/lib/raster.mjs';
import * as assistants from '../src/assistants.mjs';
import { allowedKites, assistantSvg, COLOURS, defaultKite, SHAPES } from '../src/assistants.mjs';
import { INTERFACE } from '../src/palette.mjs';

const kit = new URL('../', import.meta.url);
const isExcluded = ({ shape, colour }) => shape === 'diamond' && (colour === 'saffron' || colour === 'red');
const eyeCount = (svg) => svg.match(/class="eye"/g)?.length ?? 0;
const firstEyeY = (svg) => Number(/class="eye"[^>]*cy="([\d.]+)"/.exec(svg)?.[1]);

test('shapes and colours', () => {
  assert.deepEqual(SHAPES, ['diamond', 'delta', 'rokkaku', 'sled', 'round', 'edo']);
  assert.deepEqual(COLOURS, ['saffron', 'red', 'meadow', 'sky', 'rose', 'cloud']);
});

test('allowed kites', () => {
  const kites = allowedKites();
  assert.equal(kites.length, 34);
  assert.ok(!kites.some(isExcluded), 'a kite looks like the master kite');
});

test('default kite', () => {
  assert.deepEqual(defaultKite('abc'), defaultKite('abc'));
  const counts = new Map();
  for (let i = 0; i < 10_000; i++) {
    const kite = defaultKite(`assistant-${i}`);
    assert.ok(!isExcluded(kite), `assistant-${i} got the master kite`);
    const key = `${kite.shape}-${kite.colour}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  assert.equal(counts.size, 34, 'not every allowed kite is reachable');
  const mean = 10_000 / 34;
  for (const [key, count] of counts) assert.ok(count <= 2 * mean, `${key} appears ${count} times`);
});

test('faces and tails', () => {
  assert.ok(!assistantSvg({ shape: 'delta', colour: 'sky', size: 24 }).includes('class="tail"'));
  assert.ok(assistantSvg({ shape: 'delta', colour: 'sky', size: 48 }).includes('class="tail"'));
  for (const expression of ['open', 'up', 'happy', 'closed']) {
    const svg = assistantSvg({ shape: 'rokkaku', colour: 'saffron', size: 256, expression });
    assert.equal(eyeCount(svg), 2, `${expression} does not have two eyes`);
  }
  // No line crosses a face: the spars show as folds between two tones.
  assert.ok(!assistantSvg({ shape: 'rokkaku', colour: 'saffron', size: 256 }).includes('class="spar"'));
  const open = assistantSvg({ shape: 'rokkaku', colour: 'saffron', size: 256, expression: 'open' });
  const up = assistantSvg({ shape: 'rokkaku', colour: 'saffron', size: 256, expression: 'up' });
  assert.ok(firstEyeY(up) < firstEyeY(open), 'looking up does not raise the eyes');
  for (const { shape, colour } of allowedKites()) {
    for (const size of [24, 256]) {
      assert.ok(!assistantSvg({ shape, colour, size }).includes('rotate('), `${shape}-${colour} is tilted`);
    }
  }
});

test('files', () => {
  const list = (dir) => readdirSync(new URL(`assistants/${dir}/`, kit)).filter((f) => !f.startsWith('.'));
  assert.equal(list('svg').length, 34);
  assert.equal(list('svg-small').length, 34);
  let pngs = 0;
  for (const size of [24, 32, 48, 64, 128, 256]) {
    for (const name of list(`png/${size}`)) {
      const info = pngInfo(readFileSync(new URL(`assistants/png/${size}/${name}`, kit)));
      assert.deepEqual([info.width, info.height], [size, size], `${size}/${name}`);
      pngs++;
    }
  }
  assert.equal(pngs, 204);
  const small = list('png-small');
  assert.equal(small.length, 34);
  for (const name of small) {
    const info = pngInfo(readFileSync(new URL(`assistants/png-small/${name}`, kit)));
    assert.deepEqual([info.width, info.height], [256, 256], `png-small/${name}`);
  }
});

test('overview sits in the middle of its image', async () => {
  const png = readFileSync(new URL('assistants/overview.png', kit));
  const { width, height } = pngInfo(png);
  const raster = await createRasterizer();
  try {
    const page = await raster.page(`<!doctype html><img src="data:image/png;base64,${png.toString('base64')}">`);
    const background = [1, 3, 5].map((i) => Number.parseInt(INTERFACE.light.canvas.slice(i, i + 2), 16));
    const box = await page.evaluate(
      ([w, h, bg]) => {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const context = canvas.getContext('2d');
        context.drawImage(document.querySelector('img'), 0, 0);
        const { data } = context.getImageData(0, 0, w, h);
        let [left, top, right, bottom] = [w, h, -1, -1];
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            if (bg.some((value, c) => Math.abs(data[i + c] - value) > 8)) {
              left = Math.min(left, x);
              right = Math.max(right, x);
              top = Math.min(top, y);
              bottom = Math.max(bottom, y);
            }
          }
        }
        return { left, top, right: w - 1 - right, bottom: h - 1 - bottom };
      },
      [width, height, background],
    );
    assert.ok(Math.abs(box.left - box.right) <= 24, `margins left ${box.left}, right ${box.right}`);
    assert.ok(Math.abs(box.top - box.bottom) <= 24, `margins top ${box.top}, bottom ${box.bottom}`);
  } finally {
    await raster.close();
  }
});

test('default kite hash is FNV-1a over UTF-8, with no Node-only API', () => {
  const { fnv1a32 } = assistants;
  assert.equal(typeof fnv1a32, 'function', 'fnv1a32 is not exported');
  // The published FNV-1a vectors, then two ids outside ASCII, which pin the UTF-8 encoding.
  const vectors = { '': 0x811c9dc5, a: 0xe40c292c, foobar: 0xbf9cf968, é: 0x1e9de8c1, 'Noor-نور': 0x1d1b9463 };
  for (const [text, hash] of Object.entries(vectors)) assert.equal(fnv1a32(text), hash, `fnv1a32(${text})`);
  // The product runs this rule in the browser and on the phone, which have no Buffer and no node: modules.
  const source = readFileSync(new URL('src/assistants.mjs', kit), 'utf8');
  assert.doesNotMatch(source, /\bBuffer\b|from 'node:/);
});

// Hands each kite to the browser, which knows what a path covers.
async function inBrowser(svgs, fn) {
  const raster = await createRasterizer();
  try {
    const page = await raster.page(`<!doctype html><body>${svgs.join('')}</body>`);
    return await page.evaluate(fn);
  } finally {
    await raster.close();
  }
}

test('no fold touches an eye, and both eyes sit on the sail, in every expression', async () => {
  const kites = SHAPES.flatMap((shape) =>
    assistants.EXPRESSIONS.flatMap((expression) => [24, 256].map((size) => ({ shape, expression, size }))),
  );
  const eyes = await inBrowser(
    kites.map((kite) => assistantSvg({ ...kite, colour: 'cloud' })),
    () =>
      Array.from(document.querySelectorAll('body > svg'), (svg) => {
        const [sail, lit] = [svg.querySelector('.sail'), svg.querySelector('.lit')];
        const toSail = sail.getCTM().inverse().multiply(svg.querySelector('.eye').getCTM());
        return Array.from(svg.querySelectorAll('.eye'), (eye) => {
          // Points around the eye, 4 units outside its edge.
          const reach = (Number(eye.getAttribute('stroke-width')) || 0) / 2 + 4;
          const length = eye.getTotalLength();
          const tones = new Set();
          let onSail = true;
          for (let i = 0; i <= 24; i++) {
            const { x, y } = eye.getPointAtLength((i / 24) * length);
            for (let a = 0; a < 2 * Math.PI; a += Math.PI / 8) {
              const point = new DOMPoint(x + reach * Math.cos(a), y + reach * Math.sin(a)).matrixTransform(toSail);
              onSail &&= sail.isPointInFill(point);
              tones.add(lit.isPointInFill(point));
            }
          }
          return { onSail, tones: tones.size };
        });
      }),
  );
  for (const [i, pair] of eyes.entries()) {
    const name = Object.values(kites[i]).join(' ');
    assert.equal(pair.length, 2, `${name} has ${pair.length} eyes`);
    for (const eye of pair) assert.deepEqual(eye, { onSail: true, tones: 1 }, name);
  }
});

test('sail, tail and bridle stay inside the tile', async () => {
  const kites = SHAPES.flatMap((shape) => [24, 256].map((size) => ({ shape, size })));
  const rooms = await inBrowser(
    kites.map((kite) => assistantSvg({ ...kite, colour: 'cloud' })),
    () =>
      Array.from(document.querySelectorAll('body > svg'), (svg) => {
        let room = Number.POSITIVE_INFINITY;
        for (const part of svg.querySelectorAll('.sail, .tail, .bow, .bridle')) {
          const toTile = svg.getCTM().inverse().multiply(part.getCTM());
          const half = (Number(part.getAttribute('stroke-width')) || 0) / 2;
          for (let i = 0; i <= 200; i++) {
            const { x, y } = part.getPointAtLength((i / 200) * part.getTotalLength()).matrixTransform(toTile);
            // How far inside the tile the point is: a 256 square with corners of radius 56.
            const [qx, qy] = [Math.abs(x - 128) - 72, Math.abs(y - 128) - 72];
            const inside = 56 - Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - Math.min(Math.max(qx, qy), 0);
            room = Math.min(room, inside - half);
          }
        }
        return room;
      }),
  );
  for (const [i, room] of rooms.entries()) {
    // The portrait keeps 12 units and the small picture 30, less rounding.
    assert.ok(room >= (kites[i].size < 48 ? 29.9 : 11.9), `${Object.values(kites[i]).join(' ')} leaves ${room.toFixed(1)} units`);
  }
});
