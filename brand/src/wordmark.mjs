// The "yana" wordmark and the product descriptors, as glyph outlines from src/outlines.json.
import { readFileSync } from 'node:fs';
import { bounds, fmt, pathPoints } from './svg.mjs';

const outlines = JSON.parse(readFileSync(new URL('./outlines.json', import.meta.url), 'utf8'));

export const TRACKING_EM = -0.025;

const round = (value) => Math.round(value * 100) / 100;

function glyphRun(entry, tracking) {
  const shift = tracking * entry.unitsPerEm;
  const paths = entry.glyphs.map((g, i) => ({ d: g.d, x: round(g.x + i * shift) }));
  const ink = bounds(paths.flatMap(({ d, x }) => pathPoints(d).map(([px, py]) => [px + x, py])));
  return {
    paths,
    width: paths.at(-1).x + entry.glyphs.at(-1).advance,
    top: ink.minY,
    bottom: ink.maxY,
    left: ink.minX,
    right: ink.maxX,
    xHeight: entry.xHeight,
    capHeight: entry.capHeight,
    unitsPerEm: entry.unitsPerEm,
  };
}

export const wordmarkGlyphs = () => glyphRun(outlines.yana, TRACKING_EM);

export function descriptorGlyphs(text) {
  if (text === 'yana' || !outlines[text]) throw new Error(`no descriptor outlines for: ${text}`);
  return glyphRun(outlines[text], 0);
}

export function glyphsMarkup(run, fill) {
  return `<g fill="${fill}">${run.paths.map(({ d, x }) => `<path transform="translate(${fmt(x)} 0)" d="${d}"/>`).join('')}</g>`;
}
