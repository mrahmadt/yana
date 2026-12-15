// The master kite: a diamond turned 14° counter-clockwise, saffron and red panels, navy spars, a tail with two bows.
// It never has a face; faces belong to assistants.
import { CORE, MONO } from './palette.mjs';
import { bounds, cubicPoints, fmt, points } from './svg.mjs';

export const KITE = { width: 80, height: 124, crossbar: 47, tilt: -14, centre: [40, 62], spar: 3.2, tail: 2.6 };

const T = [40, 0];
const L = [0, 47];
const R = [80, 47];
const B = [40, 124];
const C = [40, 47];
const TAIL = [B, [30, 136], [51, 144], [39, 156], [27, 168], [33, 172], [45, 178]];
const BOWS = [
  { at: [40.25, 140], tone: 'second' },
  { at: [33, 169.25], tone: 'first' },
];

const twoTone = (line) => ({ first: CORE.saffron, second: CORE.kiteRed, line });
const oneTone = (colour) => ({ first: colour, second: colour, line: colour, mono: true });
export const KITE_VARIANTS = {
  'color-light': twoTone(CORE.deepSky),
  'color-dark': twoTone(CORE.cloud),
  'mono-deepsky': oneTone(MONO.deepSky),
  'mono-white': oneTone(MONO.white),
  'mono-black': oneTone(MONO.black),
};

const rad = (KITE.tilt * Math.PI) / 180;
const rotate = ([x, y]) => {
  const [cx, cy] = KITE.centre;
  return [
    cx + (x - cx) * Math.cos(rad) - (y - cy) * Math.sin(rad),
    cy + (x - cx) * Math.sin(rad) + (y - cy) * Math.cos(rad),
  ];
};
const mirror = (list) => list.map(([x, y]) => [KITE.width - x, y]);

// In one colour the spars are gaps, so each panel stops half a spar short of them.
function gappedPanels() {
  const h = KITE.spar / 2;
  const upper = [
    [40 - h, (47 * h) / 40],
    [(40 * h) / 47, 47 - h],
    [40 - h, 47 - h],
  ];
  const lower = [
    [(40 * h) / 77, 47 + h],
    [40 - h, 47 + h],
    [40 - h, 47 + (77 * (40 - h)) / 40],
  ];
  return [upper, mirror(upper), lower, mirror(lower)];
}

const bow = ([cx, cy]) => [
  [
    [cx - 8, cy - 4.5],
    [cx, cy],
    [cx - 8, cy + 4.5],
  ],
  [
    [cx + 8, cy - 4.5],
    [cx, cy],
    [cx + 8, cy + 4.5],
  ],
];

export function masterKite({ variant = 'color-light', detail = 'full' } = {}) {
  const colours = KITE_VARIANTS[variant];
  if (!colours) throw new Error(`unknown kite variant: ${variant}`);
  if (!['full', 'small', 'micro'].includes(detail)) throw new Error(`unknown kite detail: ${detail}`);
  const parts = [];
  if (colours.mono && detail !== 'micro') {
    for (const panel of gappedPanels()) parts.push(`<polygon points="${points(panel)}" fill="${colours.first}"/>`);
  } else if (colours.mono) {
    parts.push(`<polygon points="${points([T, R, B, L])}" fill="${colours.first}"/>`);
  } else {
    parts.push(
      `<polygon points="${points([T, L, C])}" fill="${colours.first}"/>`,
      `<polygon points="${points([T, C, R])}" fill="${colours.second}"/>`,
      `<polygon points="${points([L, C, B])}" fill="${colours.second}"/>`,
      `<polygon points="${points([C, R, B])}" fill="${colours.first}"/>`,
    );
    if (detail !== 'micro') {
      parts.push(
        `<path class="spar" d="M40 0V124M0 47H80" stroke="${colours.line}" stroke-width="${KITE.spar}" fill="none"/>`,
      );
    }
  }
  const outline = [T, R, B, L];
  if (detail === 'full') {
    const [p0, a1, a2, p1, b1, b2, p2] = TAIL;
    const d = `M${points([p0])} C${points([a1, a2, p1])} C${points([b1, b2, p2])}`.replace(/,/g, ' ');
    parts.push(
      `<path class="tail" d="${d}" stroke="${colours.line}" stroke-width="${KITE.tail}" stroke-linecap="round" fill="none"/>`,
    );
    for (const { at, tone } of BOWS) {
      const wings = bow(at);
      parts.push(`<path class="bow" d="${wings.map((w) => `M${points(w)}Z`).join('')}" fill="${colours[tone]}"/>`);
      outline.push(...wings.flat());
    }
    outline.push(...cubicPoints(p0, a1, a2, p1), ...cubicPoints(p1, b1, b2, p2));
  }
  const margin = KITE.spar / 2;
  const box = bounds(outline.map(rotate));
  const left = box.minX - margin;
  const top = box.minY - margin;
  const [cx, cy] = KITE.centre;
  const body = `<g transform="translate(${fmt(-left)} ${fmt(-top)})"><g class="kite" transform="rotate(${KITE.tilt} ${cx} ${cy})">${parts.join('')}</g></g>`;
  return {
    body,
    width: box.maxX + margin - left,
    height: box.maxY + margin - top,
    centre: [cx - left, cy - top],
  };
}
