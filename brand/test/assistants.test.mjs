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

// Points along a spar or an eye, each with the half-width of its stroke or the radius of its dot. A curved spar becomes
// short straight pieces.
function sparSegments(svg) {
  const d = /class="spar" d="([^"]+)"/.exec(svg)[1];
  const segments = [];
  let at = [0, 0];
  for (const [, command, value] of d.matchAll(/([MVHQ])\s*([\d.\s]+)/g)) {
    const numbers = value.trim().split(/\s+/).map(Number);
    if (command === 'M') at = numbers;
    else if (command === 'Q') {
      const [x1, y1, x2, y2] = numbers;
      for (let t = 0.05; t <= 1.0001; t += 0.05) {
        const u = 1 - t;
        const to = [u * u * at[0] + 2 * u * t * x1 + t * t * x2, u * u * at[1] + 2 * u * t * y1 + t * t * y2];
        segments.push([at, to]);
        at = to;
      }
    } else {
      const to = command === 'V' ? [at[0], numbers[0]] : [numbers[0], at[1]];
      segments.push([at, to]);
      at = to;
    }
  }
  return segments;
}

function eyeShapes(svg) {
  const shapes = [];
  for (const [, cx, cy, r] of svg.matchAll(/class="eye" cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g)) {
    shapes.push({ points: [[Number(cx), Number(cy)]], radius: Number(r) });
  }
  for (const [, d] of svg.matchAll(/<path class="eye" d="([^"]+)"/g)) {
    const n = d.match(/-?[\d.]+/g).map(Number);
    const quadratic = d.includes('Q');
    const points = [];
    for (let t = 0; t <= 1.0001; t += 0.05) {
      if (quadratic) {
        const [x0, y0, x1, y1, x2, y2] = n;
        const u = 1 - t;
        points.push([u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2]);
      } else {
        const [x0, y0, x1] = n;
        points.push([x0 + (x1 - x0) * t, y0]);
      }
    }
    shapes.push({ points, radius: 3 });
  }
  return shapes;
}

function distanceToSegment([px, py], [[ax, ay], [bx, by]]) {
  const [dx, dy] = [bx - ax, by - ay];
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

test('eyes clear the spars in every expression', () => {
  const { EXPRESSIONS } = assistants;
  for (const shape of SHAPES) {
    for (const expression of EXPRESSIONS) {
      const svg = assistantSvg({ shape, colour: 'cloud', size: 256, expression });
      const spars = sparSegments(svg);
      const eyes = eyeShapes(svg);
      assert.equal(eyes.length, 2, `${shape} ${expression} has ${eyes.length} eyes`);
      for (const eye of eyes) {
        const gap = Math.min(
          ...eye.points.flatMap((point) => spars.map((spar) => distanceToSegment(point, spar) - eye.radius - 2)),
        );
        assert.ok(gap >= 4, `${shape} ${expression}: an eye is ${gap.toFixed(1)} units from a spar`);
      }
    }
  }
});
