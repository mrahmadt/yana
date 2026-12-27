import { allowedKites, assistantSvg, COLOURS, EXPRESSIONS, SAMPLE_KITE, SHAPES } from '../../src/assistants.mjs';
import { INTERFACE } from '../../src/palette.mjs';

const SIZES = [24, 32, 48, 64, 128, 256];

// Every shape in every colour at 64 px and at 24 px, for the eye.
function overviewHtml(cells) {
  const header = COLOURS.map((c) => `<th>${c}</th>`).join('');
  const rows = SHAPES.map((shape) => {
    const tds = COLOURS.map((colour) => {
      const cell = cells.get(`${shape}-${colour}`);
      if (!cell) return '<td class="none">logo only</td>';
      return `<td><img src="data:image/png;base64,${cell[64]}" width="64"><img src="data:image/png;base64,${cell[24]}" width="24"></td>`;
    }).join('');
    return `<tr><th>${shape}</th>${tds}</tr>`;
  }).join('');
  return `<!doctype html><html><head><style>
html,body{height:100%}
body{margin:0;display:flex;align-items:center;justify-content:center;background:${INTERFACE.light.canvas};color:${INTERFACE.light['ink-muted']};font:13px system-ui,sans-serif}
table{border-collapse:separate;border-spacing:14px 10px}th{font-weight:600;text-align:left}
td img{vertical-align:bottom}td img+img{margin-left:10px}.none{font-size:12px}</style></head>
<body><table><tr><th></th>${header}</tr>${rows}</table></body></html>`;
}

export async function run(ctx) {
  const raster = await ctx.raster();
  const cells = new Map();
  for (const { shape, colour } of allowedKites()) {
    const name = `${shape}-${colour}`;
    const full = assistantSvg({ shape, colour, size: 256 });
    const small = assistantSvg({ shape, colour, size: 24 });
    await ctx.write(`assistants/svg/${name}.svg`, full);
    await ctx.write(`assistants/svg-small/${name}.svg`, small);
    const cell = {};
    for (const size of SIZES) {
      const png = await raster.svgToPng(size >= 48 ? full : small, size, size);
      await ctx.write(`assistants/png/${size}/${name}.png`, png);
      cell[size] = png.toString('base64');
    }
    // Phones show this one at 30 to 48 points, on dense screens.
    await ctx.write(`assistants/png-small/${name}.png`, await raster.svgToPng(small, 256, 256));
    cells.set(name, cell);
  }
  for (const expression of EXPRESSIONS) {
    const svg = assistantSvg({ ...SAMPLE_KITE, size: 256, expression });
    await ctx.write(`assistants/expressions/${expression}.svg`, svg);
  }
  await ctx.write('assistants/overview.png', await raster.htmlToPng(overviewHtml(cells), 1000, 620));
}
