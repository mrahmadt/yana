import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { pngInfo, toOpaqueRgb } from '../scripts/lib/png.mjs';
import { createRasterizer } from '../scripts/lib/raster.mjs';
import { LOCKUP_FILES } from '../src/lockups.mjs';

const kit = new URL('../', import.meta.url);
// A square that covers a quarter of the frame, so the frame keeps transparent pixels.
const square =
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><rect width="5" height="5" fill="#E23D2E"/></svg>';
let raster;

// A 2×2 opaque RGBA PNG: row 0 unfiltered, row 1 with the Sub filter, so decoding has to undo a predictor.
function opaqueRgbaPng() {
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0);
  header.writeUInt32BE(2, 4);
  header.set([8, 6, 0, 0, 0], 8);
  // Pixels: (226,61,46) (15,46,77) / (245,165,36) (248,246,241); the Sub row stores differences from the left pixel.
  const rows = Buffer.from([0, 226, 61, 46, 255, 15, 46, 77, 255, 1, 245, 165, 36, 255, 3, 81, 205, 0]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

before(async () => {
  raster = await createRasterizer();
});
after(async () => {
  await raster?.close();
});

test('exact sizes', async () => {
  const info = pngInfo(await raster.svgToPng(square, 16, 16));
  assert.deepEqual(info, { width: 16, height: 16, colorType: 6 });
});

test('opaque conversion', async () => {
  const opaque = toOpaqueRgb(opaqueRgbaPng());
  assert.deepEqual(pngInfo(opaque), { width: 2, height: 2, colorType: 2 });
  const page = await raster.page(`<canvas width="2" height="2"></canvas>`);
  const pixels = await page.evaluate(
    async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const ctx = document.querySelector('canvas').getContext('2d');
      ctx.drawImage(img, 0, 0);
      return Array.from(ctx.getImageData(0, 0, 2, 2).data);
    },
    `data:image/png;base64,${opaque.toString('base64')}`,
  );
  await page.close();
  assert.deepEqual(pixels, [226, 61, 46, 255, 15, 46, 77, 255, 245, 165, 36, 255, 248, 246, 241, 255]);
});

test('logo PNGs', () => {
  for (const { file, layout } of LOCKUP_FILES) {
    const png = file.replace('/svg/', '/png/').replace(/\.svg$/, '.png');
    assert.ok(existsSync(new URL(png, kit)), `${png} is missing`);
    const { width, height, colorType } = pngInfo(readFileSync(new URL(png, kit)));
    assert.equal(colorType, 6, `${png} is not transparent`);
    if (layout === 'kite') assert.equal(height, 512, `${png} is ${height} px tall`);
    else assert.equal(width, 1024, `${png} is ${width} px wide`);
  }
});
