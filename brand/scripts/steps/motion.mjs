import { SAMPLE_KITE } from '../../src/assistants.mjs';
import { motionSvg, outlineSvg, STATES } from '../../src/motion.mjs';

export async function run(ctx) {
  for (const state of STATES) {
    await ctx.write(`motion/${state}.svg`, motionSvg({ ...SAMPLE_KITE, state }));
    await ctx.write(`motion/${state}-still.svg`, motionSvg({ ...SAMPLE_KITE, state, still: true }));
  }
  await ctx.write('motion/working-outline.svg', outlineSvg());
  await ctx.write('motion/working-outline-still.svg', outlineSvg({ still: true }));
}
