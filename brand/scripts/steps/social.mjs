import { SOCIAL } from '../../src/social.mjs';
import { fontFaceCss } from '../lib/fonts.mjs';

export async function run(ctx) {
  const raster = await ctx.raster();
  const fontCss = fontFaceCss();
  for (const { name, width, height, html } of SOCIAL) {
    const page = html(fontCss);
    await ctx.write(`social/${name}.html`, page);
    await ctx.write(`social/${name}.png`, await raster.htmlToPng(page, width, height));
  }
}
