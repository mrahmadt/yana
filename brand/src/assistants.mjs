// Assistant kites: six traditional shapes in six colours, upright, on a deep-sky tile, with two eyes and no mouth.
// Shape and colour never encode personality, role, gender or competence.
import { KITE_COLOURS, KITE_EYES, KITE_TILE } from './palette.mjs';
import { svgDocument } from './svg.mjs';

// A barn door reads as a house icon and a box kite does not hold at 24 px, so the last two are round and edo.
export const SHAPES = ['diamond', 'delta', 'rokkaku', 'sled', 'round', 'edo'];
export const COLOURS = Object.keys(KITE_COLOURS);
// A saffron or red diamond reads as the master kite.
export const EXCLUDED = [
  ['diamond', 'saffron'],
  ['diamond', 'red'],
];
export const EXPRESSIONS = ['open', 'up', 'happy', 'closed'];
// The kite the kit uses to show expressions and motion.
export const SAMPLE_KITE = { shape: 'rokkaku', colour: 'saffron' };

const isExcluded = (shape, colour) => EXCLUDED.some(([s, c]) => s === shape && c === colour);

// Each body sits inside x 56–200 and y 36–196. Eyes sit at least 4 units clear of the spars in every expression. No
// shape may read as a flag, a religious symbol or a weapon: a straight cross on a circle reads as a sun cross or a
// crosshair, and a cross on a slab as a headstone or a flag, so the round kite's cross spar is bowed, as it is in the
// air, and the edo shows only its spine.
export const GEOMETRY = {
  diamond: { body: 'M128 36L200 100L128 196L56 100Z', spars: 'M128 36V196M56 100H200', eyes: 126, tail: [128, 196] },
  delta: { body: 'M128 36L200 176Q128 150 56 176Z', spars: 'M128 36V163M93 104H163', eyes: 130, tail: [128, 163] },
  rokkaku: {
    body: 'M128 36L196 82L196 150L128 196L60 150L60 82Z',
    spars: 'M128 36V196M60 82H196',
    eyes: 120,
    tail: [128, 196],
  },
  sled: {
    body: 'M92 36L164 36Q214 112 160 196L96 196Q42 112 92 36Z',
    spars: 'M128 36V196M73.05 76H182.95',
    eyes: 118,
    tail: [128, 196],
  },
  round: {
    body: 'M128 40A72 72 0 1 1 127.99 40Z',
    spars: 'M128 40V184M57 104Q128 70 199 104',
    eyes: 128,
    tail: [128, 184],
  },
  edo: { body: 'M60 44H196V188H60Z', spars: 'M128 44V188', eyes: 116, tail: [128, 188] },
};

export function allowedKites() {
  return SHAPES.flatMap((shape) =>
    COLOURS.filter((colour) => !isExcluded(shape, colour)).map((colour) => ({ shape, colour })),
  );
}

// FNV-1a, 32 bit, over the UTF-8 bytes of the text. TextEncoder exists in browsers, Node and React Native.
export function fnv1a32(text) {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

// The allowed kites in a fixed order: SHAPES, then COLOURS within each shape, without the excluded pairs.
// Reordering either list, or adding to it, gives existing assistants new default kites.
export function defaultKite(id) {
  const kites = allowedKites();
  return kites[fnv1a32(id) % kites.length];
}

function eyesMarkup(y, expression) {
  const eye = (x) => {
    if (expression === 'open') return `<circle class="eye" cx="${x}" cy="${y}" r="10" fill="${KITE_EYES}"/>`;
    if (expression === 'up') return `<circle class="eye" cx="${x}" cy="${y - 10}" r="10" fill="${KITE_EYES}"/>`;
    const d =
      expression === 'happy' ? `M${x - 10} ${y + 3}Q${x} ${y - 9} ${x + 10} ${y + 3}` : `M${x - 9} ${y}H${x + 9}`;
    return `<path class="eye" d="${d}" stroke="${KITE_EYES}" stroke-width="6" stroke-linecap="round" fill="none"/>`;
  };
  if (!EXPRESSIONS.includes(expression)) throw new Error(`unknown expression: ${expression}`);
  return `<g class="eyes">${eye(106)}${eye(150)}</g>`;
}

function tailMarkup([x, y], fill) {
  const d = `M${x} ${y}C${x - 12} ${y + 10} ${x + 12} ${y + 18} ${x} ${y + 26}C${x - 12} ${y + 34} ${x + 6} ${y + 42} ${x} ${y + 48}`;
  const knot = [x, y + 26];
  const bow = `M${knot[0] - 11} ${knot[1] - 6}L${knot[0]} ${knot[1]}L${knot[0] - 11} ${knot[1] + 6}ZM${knot[0] + 11} ${knot[1] - 6}L${knot[0]} ${knot[1]}L${knot[0] + 11} ${knot[1] + 6}Z`;
  return `<path class="tail" d="${d}" stroke="${fill}" stroke-width="5" stroke-linecap="round" fill="none"/><path class="bow" d="${bow}" fill="${fill}"/>`;
}

export function assistantParts({ shape, colour, expression = 'open', size = 256 }) {
  const geometry = GEOMETRY[shape];
  const fill = KITE_COLOURS[colour];
  if (!geometry) throw new Error(`unknown kite shape: ${shape}`);
  if (!fill) throw new Error(`unknown kite colour: ${colour}`);
  if (isExcluded(shape, colour)) throw new Error(`a ${colour} ${shape} reads as the master kite`);
  const tail = size >= 48 ? tailMarkup(geometry.tail, fill) : '';
  return {
    tile: `<rect class="tile" width="256" height="256" rx="56" fill="${KITE_TILE}"/>`,
    kite: `<g class="kite-body">${tail}<path d="${geometry.body}" fill="${fill}"/><path class="spar" d="${geometry.spars}" stroke="${KITE_TILE}" stroke-width="4" fill="none"/></g>`,
    eyes: eyesMarkup(geometry.eyes, expression),
    // Where the tail, or a string, leaves the kite.
    anchor: geometry.tail,
  };
}

export function assistantSvg({ shape, colour, size, expression = 'open' }) {
  const { tile, kite, eyes } = assistantParts({ shape, colour, expression, size });
  return svgDocument({
    width: 256,
    height: 256,
    title: `Assistant kite: ${shape}, ${colour}`,
    body: `${tile}${kite}${eyes}`,
  });
}
