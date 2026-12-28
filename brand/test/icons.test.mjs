import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { buildIco, readIco } from '../scripts/lib/ico.mjs';
import { pngInfo } from '../scripts/lib/png.mjs';
import { createRasterizer } from '../scripts/lib/raster.mjs';
import { detailFor, ICON_SPECS } from '../src/app-icon.mjs';
import { INTERFACE } from '../src/palette.mjs';

const kit = new URL('../', import.meta.url);
const file = (rel) => readFileSync(new URL(`app-icons/${rel}`, kit));
let raster;

before(async () => {
  raster = await createRasterizer();
});
after(async () => {
  await raster?.close();
});

test('detail by size', () => {
  assert.equal(detailFor(16), 'micro');
  assert.equal(detailFor(24), 'small');
  assert.equal(detailFor(32), 'small');
  assert.equal(detailFor(1024), 'small');
});

test('ico round trip', async () => {
  const sizes = [16, 48, 256];
  const square = (n) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>`;
  const pngs = await Promise.all(sizes.map((n) => raster.svgToPng(square(n), n, n)));
  assert.deepEqual(
    readIco(buildIco(pngs)),
    sizes.map((n) => ({ width: n, height: n })),
  );
});

test('windows and favicon ico', () => {
  assert.deepEqual(
    readIco(file('windows/yana.ico')).map((e) => e.width),
    [16, 24, 32, 48, 64, 128, 256],
  );
  assert.deepEqual(
    readIco(file('web/favicon.ico')).map((e) => e.width),
    [16, 32, 48],
  );
});

test('favicon 16 px uses micro detail', () => {
  const favicon16 = ICON_SPECS.find((s) => s.file === 'web/favicon.ico' && s.size === 16);
  assert.equal(favicon16.detail, 'micro');
  // Browsers draw favicon.svg at 16 px in a tab, ahead of the .ico, so it is the micro drawing too.
  assert.equal(ICON_SPECS.find((s) => s.file === 'web/favicon.svg').detail, 'micro');
  const svg = file('web/favicon.svg').toString();
  assert.ok(!svg.includes('class="tail"'), 'favicon.svg has a tail');
  assert.ok(!svg.includes('class="spar"'), 'favicon.svg has spars');
  assert.ok(!svg.includes('<rect'), 'favicon.svg has a tile');
  for (const spec of ICON_SPECS.filter((s) => s.file.startsWith('web/favicon'))) assert.equal(spec.detail, 'micro');
});

test('icns is valid', () => {
  assert.equal(file('macos/yana.icns').toString('latin1', 0, 4), 'icns');
  assert.ok(statSync(new URL('app-icons/macos/yana.icns', kit)).size > 50_000);
});

test('sizes and opacity', () => {
  const opaque = [
    'web/apple-touch-icon.png',
    'ios/AppIcon-1024.png',
    'android/play-store-512.png',
    'web/icon-maskable-512.png',
    'android/ic_launcher_background.png',
  ];
  const pngSpecs = ICON_SPECS.filter((s) => s.file.endsWith('.png'));
  assert.equal(pngSpecs.length, 14);
  for (const spec of pngSpecs) {
    const info = pngInfo(file(spec.file));
    assert.equal(info.width, spec.size, `${spec.file} width`);
    assert.equal(info.height, spec.size, `${spec.file} height`);
  }
  for (const rel of opaque) assert.equal(pngInfo(file(rel)).colorType, 2, `${rel} keeps an alpha channel`);
});

test('small-size sheet has no blank strip', async () => {
  const png = file('inspect/small-sizes.png');
  const { width, height } = pngInfo(png);
  const page = await raster.page(`<!doctype html><img src="data:image/png;base64,${png.toString('base64')}">`);
  const corner = await page.evaluate(
    ([w, h]) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const context = canvas.getContext('2d');
      context.drawImage(document.querySelector('img'), 0, 0);
      return Array.from(context.getImageData(0, h - 1, 1, 1).data.slice(0, 3));
    },
    [width, height],
  );
  await page.close();
  const expected = [1, 3, 5].map((i) => Number.parseInt(INTERFACE.dark.canvas.slice(i, i + 2), 16));
  for (const [i, channel] of corner.entries()) {
    assert.ok(Math.abs(channel - expected[i]) <= 2, `bottom-left pixel is ${corner}`);
  }
});

test('desktop tray icons: the micro kite, one colour for the macOS menu bar', () => {
  const tray = ICON_SPECS.filter((s) => s.file.startsWith('desktop/'));
  assert.deepEqual(
    tray.map((s) => [s.file, s.size, s.detail]),
    [
      ['desktop/trayTemplate.png', 16, 'micro'],
      ['desktop/trayTemplate@2x.png', 32, 'micro'],
      ['desktop/tray.png', 32, 'micro'],
    ],
  );
  // macOS reads a file named …Template as a shape to colour itself; it must have transparency.
  for (const rel of ['desktop/trayTemplate.png', 'desktop/trayTemplate@2x.png', 'desktop/tray.png']) {
    assert.equal(pngInfo(file(rel)).colorType, 6, `${rel} has an alpha channel`);
  }
});

test('the menu bar template is black on transparency', async () => {
  for (const rel of ['desktop/trayTemplate.png', 'desktop/trayTemplate@2x.png']) {
    const png = file(rel);
    const { width, height } = pngInfo(png);
    const page = await raster.page(`<!doctype html><img src="data:image/png;base64,${png.toString('base64')}">`);
    const coloured = await page.evaluate(
      ([w, h]) => {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const context = canvas.getContext('2d');
        context.drawImage(document.querySelector('img'), 0, 0);
        const data = context.getImageData(0, 0, w, h).data;
        let shown = 0;
        let notBlack = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] === 0) continue;
          shown += 1;
          if (data[i] || data[i + 1] || data[i + 2]) notBlack += 1;
        }
        return { shown, notBlack };
      },
      [width, height],
    );
    await page.close();
    assert.ok(coloured.shown > 0, `${rel} is empty`);
    assert.equal(coloured.notBlack, 0, `${rel} has pixels that are not black`);
  }
});
