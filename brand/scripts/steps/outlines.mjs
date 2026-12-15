import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

// The texts that the logos set as outlines, never as live text.
export const OUTLINE_TEXTS = [
  { text: 'yana', font: 'fonts/Gabarito-VF.ttf', wght: 800 },
  { text: 'Desktop', font: 'fonts/RethinkSans-VF.ttf', wght: 600 },
  { text: 'Cloud', font: 'fonts/RethinkSans-VF.ttf', wght: 600 },
  { text: 'Server', font: 'fonts/RethinkSans-VF.ttf', wght: 600 },
  { text: 'Assistants', font: 'fonts/RethinkSans-VF.ttf', wght: 600 },
];

const round = (value) => Math.round(value * 100) / 100;

function tidy(raw) {
  return {
    text: raw.text,
    font: raw.font,
    wght: raw.wght,
    appliedWght: round(raw.appliedWght),
    unitsPerEm: raw.unitsPerEm,
    ascent: round(raw.ascent),
    descent: round(raw.descent),
    xHeight: round(raw.xHeight),
    capHeight: round(raw.capHeight),
    glyphs: raw.glyphs.map((g) => ({ char: g.char, x: round(g.x), advance: round(g.advance), d: g.d })),
  };
}

export async function run(ctx) {
  const script = join(ctx.kitDir, 'scripts/outline-text.swift');
  const outlines = {};
  for (const { text, font, wght } of OUTLINE_TEXTS) {
    const json = execFileSync('swift', [script, join(ctx.kitDir, font), String(wght), text], { encoding: 'utf8' });
    outlines[text] = tidy(JSON.parse(json));
  }
  await ctx.write('src/outlines.json', `${JSON.stringify(outlines, null, 2)}\n`);
}
