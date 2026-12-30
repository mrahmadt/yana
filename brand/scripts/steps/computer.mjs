import { computerBackground } from '../../src/computer-background.mjs';

// Written into the image of the computers, whose build sees only its own folder. A changed picture makes every computer
// again at the next release: commit it only when the drawing changed.
export async function run(ctx) {
  const raster = await ctx.raster();
  const { svg, width, height } = computerBackground();
  await ctx.write('../apps/computers/image/background.png', await raster.svgToPng(svg, width, height));
}
