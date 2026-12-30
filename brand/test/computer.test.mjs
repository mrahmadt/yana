import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { pngInfo } from '../scripts/lib/png.mjs';

const image = new URL('../../apps/computers/image/', import.meta.url);

test('the background of a computer is as large as its screen', () => {
  const { width, height } = pngInfo(readFileSync(new URL('background.png', image)));
  assert.ok(readFileSync(new URL('start.sh', image), 'utf8').includes(`-geometry ${width}x${height} `));
});
