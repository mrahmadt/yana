import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { appIconSvg, detailFor, ICON_SPECS, OPAQUE_KINDS } from '../../src/app-icon.mjs';
import { masterKite } from '../../src/kite.mjs';
import { CORE, INTERFACE } from '../../src/palette.mjs';
import { fmt, svgDocument } from '../../src/svg.mjs';
import { buildIco } from '../lib/ico.mjs';
import { toOpaqueRgb } from '../lib/png.mjs';

async function render(raster, { kind, size, detail }) {
  const png = await raster.svgToPng(appIconSvg({ kind, size, detail }), size, size);
  return OPAQUE_KINDS.includes(kind) ? toOpaqueRgb(png) : png;
}

const kiteOnly = (variant, size) => {
  // The kite on its own has its tail from 32 px up; the icon never has it.
  const kite = masterKite({ variant, detail: size < 32 ? detailFor(size) : 'full' });
  const scale = Math.min(100 / kite.width, 100 / kite.height) * 0.9;
  const body = `<g transform="translate(${fmt((100 - kite.width * scale) / 2)} ${fmt((100 - kite.height * scale) / 2)}) scale(${fmt(scale)})">${kite.body}</g>`;
  return svgDocument({ width: 100, height: 100, title: 'Yana kite', body });
};

// The small sizes at 1:1 and at 8×, on light and on dark, for the eye.
async function contactSheet(raster) {
  const sizes = [16, 24, 32];
  const rows = [];
  for (const [label, background, ink, mono] of [
    ['Light', CORE.cloud, INTERFACE.light['ink-muted'], 'mono-deepsky'],
    ['Dark', INTERFACE.dark.canvas, INTERFACE.dark['ink-muted'], 'mono-white'],
  ]) {
    const cells = [];
    for (const size of sizes) {
      const icon = (await render(raster, { kind: 'rounded', size, detail: undefined })).toString('base64');
      const kite = (await raster.svgToPng(kiteOnly(mono, size), size, size)).toString('base64');
      cells.push(`<figure><div class="one"><img src="data:image/png;base64,${icon}" width="${size}"><img src="data:image/png;base64,${kite}" width="${size}"></div>
<div class="big"><img src="data:image/png;base64,${icon}" width="${size * 8}"><img src="data:image/png;base64,${kite}" width="${size * 8}"></div><figcaption>${size} px</figcaption></figure>`);
    }
    rows.push(`<section style="background:${background};color:${ink}"><h2>${label}</h2>${cells.join('')}</section>`);
  }
  const html = `<!doctype html><html><head><style>
body{margin:0;font:14px system-ui,sans-serif;display:flex;flex-direction:column;min-height:100vh}section{flex:1;display:flex;gap:28px;align-items:flex-end;padding:20px 24px}
h2{font-size:14px;width:48px;margin:0 0 8px}figure{margin:0}.one,.big{display:flex;gap:10px;align-items:flex-end;margin-bottom:8px}
.big img{image-rendering:pixelated}figcaption{font-size:12px}</style></head><body>${rows.join('')}</body></html>`;
  return raster.htmlToPng(html, 1600, 760);
}

export async function run(ctx) {
  const raster = await ctx.raster();
  const groups = new Map();
  for (const spec of ICON_SPECS) {
    if (!groups.has(spec.file)) groups.set(spec.file, []);
    groups.get(spec.file).push(spec);
  }
  for (const [file, specs] of groups) {
    const out = `app-icons/${file}`;
    if (file.endsWith('.svg')) {
      await ctx.write(out, appIconSvg(specs[0]));
    } else if (file.endsWith('.png')) {
      await ctx.write(out, await render(raster, specs[0]));
    } else if (file.endsWith('.ico')) {
      await ctx.write(out, buildIco(await Promise.all(specs.map((s) => render(raster, s)))));
    } else if (file.endsWith('.icns')) {
      if (process.platform !== 'darwin') {
        console.log(`icons: kept ${out}; it needs iconutil, so rebuild it on macOS`);
        continue;
      }
      const iconset = join(ctx.kitDir, 'app-icons/macos/yana.iconset');
      try {
        for (const spec of specs)
          await ctx.write(`app-icons/macos/yana.iconset/${spec.member}`, await render(raster, spec));
        execFileSync('iconutil', ['-c', 'icns', iconset, '-o', join(ctx.kitDir, out)]);
      } finally {
        rmSync(iconset, { recursive: true, force: true });
      }
    }
  }
  await ctx.write('app-icons/inspect/small-sizes.png', await contactSheet(raster));
}
