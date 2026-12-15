import { LOCKUP_FILES, lockup } from '../../src/lockups.mjs';
import { viewBoxSize } from '../../src/svg.mjs';

// Kites export by height, everything else by width.
const exportSize = (layout, { width, height }) =>
  layout === 'kite' ? [Math.round((512 * width) / height), 512] : [1024, Math.round((1024 * height) / width)];

export async function run(ctx) {
  const raster = await ctx.raster();
  for (const entry of LOCKUP_FILES) {
    const svg = lockup(entry);
    await ctx.write(entry.file, svg);
    const [width, height] = exportSize(entry.layout, viewBoxSize(svg));
    const png = entry.file.replace('/svg/', '/png/').replace(/\.svg$/, '.png');
    await ctx.write(png, await raster.svgToPng(svg, width, height));
  }
}
