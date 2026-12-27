// Assistant kites: six traditional shapes in six colours, upright, on a deep-sky tile, with two eyes and no mouth.
// Shape and colour never encode personality, role, gender or competence.
import { CORE, KITE_COLOURS, KITE_EYES, KITE_TILE, KITE_TONES } from './palette.mjs';
import { fmt, svgDocument } from './svg.mjs';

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

// Each sail is folded along its spars: panels in the kite's two tones alternate across them, as saffron and red do on the
// logo, and no line crosses the face. No shape may read as a flag, a religious symbol or a weapon: a straight cross on a
// circle reads as a sun cross, a crosshair or a car badge, and a cross on a slab as a headstone or a flag, so the round
// kite's cross spar is bowed, as it is in the air, and the edo shows only its spine.
//
// A sail is drawn around its own middle. `lit` holds the panels in the lighter tone; the rest of the sail is the deeper
// one. `eyes` is their height and their distance from the middle. `tail` is where a tail or a string leaves the kite; a
// sail with no point at the bottom hangs it from a `bridle`. `hang` and `bows` shape the tail.
//
// The last three place the sail on the tile as [x, y, scale]: `rest` above its tail; `small` with no tail, filling the
// tile; `flight` with a string for a tail, as large as every frame of every state allows (test/motion.test.mjs).
const BRIDLED = { length: 58, lean: 0.74, waves: 0.85, swing: 6.5 };
export const GEOMETRY = {
  diamond: {
    sail: 'M-5.7 -78.4Q0 -84 5.7 -78.4L70.3 -15.6Q76 -10 71 -3.8L5 77.8Q0 84 -5 77.8L-71 -3.8Q-76 -10 -70.3 -15.6Z',
    lit: 'M0 -100L-100 -10H0ZM0 -10H100L0 100Z',
    eyes: [18, 22],
    tail: [0, 84],
    rest: [124, 105, 1],
    small: [128, 128, 1.06],
    flight: [120, 118, 1.07],
  },
  delta: {
    sail: 'M-4.8 -61.6Q0 -68 4.8 -61.6L91 54Q94 58 89.5 55.7Q46.3 34.9 0 50Q-46.3 34.9 -89.5 55.7Q-94 58 -91 54Z',
    lit: 'M0 -100H-110V100H0Z',
    eyes: [12, 22],
    tail: [0, 50],
    // It leaves the notch between the wings, so it hangs steeper than the others to stay clear of the right wing.
    hang: { length: 76, lean: 0.6 },
    bows: [0.42, 0.82],
    rest: [124, 110, 1],
    small: [128, 133.2, 1.04],
    flight: [125, 109, 1.08],
  },
  rokkaku: {
    sail: 'M-6.9 -79.9Q0 -84 6.9 -79.9L61.1 -48.1Q68 -44 68 -36V36Q68 44 61.1 48.1L6.9 79.9Q0 84 -6.9 79.9L-61.1 48.1Q-68 44 -68 36V-36Q-68 -44 -61.1 -48.1Z',
    lit: 'M0 -100L-100 -44H0ZM0 -44H100V44H0ZM-100 44H0V100Z',
    eyes: [0, 22],
    tail: [0, 84],
    rest: [124, 105, 1],
    small: [128, 128, 1.06],
    flight: [120, 118, 1.07],
  },
  sled: {
    sail: 'M-48.3 -71.3Q-44 -78 -36.2 -79.6Q0 -86.4 36.2 -79.6Q44 -78 48.3 -71.3L75.7 -28.7Q80 -22 77 -14.6L41 72.6Q38 80 30.6 76.9Q0 65.1 -30.6 76.9Q-38 80 -41 72.6L-77 -14.6Q-80 -22 -75.7 -28.7Z',
    lit: 'M-44 -100H44L38 100H-38Z',
    eyes: [-8, 21],
    tail: [0, 92],
    bridle: [36, 78],
    hang: BRIDLED,
    bows: [0.36, 0.78],
    rest: [124, 100, 1],
    small: [128, 128, 1.11],
    flight: [120, 114.5, 1.015],
  },
  round: {
    sail: 'M0 -78A78 78 0 1 1 -0.01 -78Z',
    lit: 'M0 -100H-100V-8Q-50 -34 0 -34ZM100 -8Q50 -34 0 -34V100H100Z',
    eyes: [12, 22],
    tail: [0, 96],
    bridle: [52, 58],
    hang: { ...BRIDLED, length: 54 },
    rest: [124, 100, 1],
    small: [128, 128, 1.14],
    flight: [120, 109.5, 1.025],
  },
  edo: {
    sail: 'M-63 -70Q-64 -78 -56.1 -76.8Q0 -69.2 56.1 -76.8Q64 -78 63 -70Q55 0 63 70Q64 78 56.1 76.8Q0 69.2 -56.1 76.8Q-64 78 -63 70Q-55 0 -63 -70Z',
    lit: 'M0 -100H-100V100H0Z',
    eyes: [-6, 22],
    tail: [0, 92],
    bridle: [60, 76],
    hang: BRIDLED,
    bows: [0.36, 0.78],
    rest: [124, 100, 1],
    small: [128, 128, 1.14],
    flight: [120, 116, 0.995],
  },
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

function eyesMarkup([y, apart], [cx, cy, scale], expression) {
  if (!EXPRESSIONS.includes(expression)) throw new Error(`unknown expression: ${expression}`);
  const at = (dx, dy) => `${fmt(cx + dx * scale)} ${fmt(cy + (y + dy) * scale)}`;
  const r = 11.5;
  const eye = (x) => {
    if (expression === 'open' || expression === 'up') {
      const [ex, ey] = at(x, expression === 'up' ? -10 : 0).split(' ');
      return `<circle class="eye" cx="${ex}" cy="${ey}" r="${fmt(r * scale)}" fill="${KITE_EYES}"/>`;
    }
    const d =
      expression === 'happy' ? `M${at(x - r, 4)}Q${at(x, -11)} ${at(x + r, 4)}` : `M${at(x - r, 0)}L${at(x + r, 0)}`;
    return `<path class="eye" d="${d}" stroke="${KITE_EYES}" stroke-width="${fmt(6.5 * scale)}" stroke-linecap="round" fill="none"/>`;
  };
  return `<g class="eyes">${eye(-apart)}${eye(apart)}</g>`;
}

// A thin line that trails down to the right, as the logo's tail does, with two bows in the kite's two tones.
function tailMarkup([x, y], { length = 70, lean = 0.86, waves = 0.9, swing = 8 } = {}, bows = [0.36, 0.76], tones) {
  const [along, across] = [Math.sin(lean), Math.cos(lean)];
  const steps = 40;
  const line = Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const sway = Math.sin(t * waves * 2 * Math.PI) * swing * Math.min(1, t * 2.5);
    return [x + along * t * length + across * sway, y + across * t * length - along * sway];
  });
  const pair = ([px, py]) => `${fmt(px)} ${fmt(py)}`;
  const bow = (t, fills) => {
    const i = Math.round(t * steps);
    const knot = line[i];
    const [[ax, ay], [bx, by]] = [line[i - 2], line[i + 2]];
    const run = Math.hypot(bx - ax, by - ay);
    const [ux, uy] = [(bx - ax) / run, (by - ay) / run];
    // Each wing is a triangle from the knot, 14 across the line and 8.12 to each side along it.
    return [1, -1]
      .map((side, wing) => {
        const tip = (dir) => pair([knot[0] - side * uy * 14 + dir * ux * 8.12, knot[1] + side * ux * 14 + dir * uy * 8.12]);
        return `<path class="bow" d="M${pair(knot)}L${tip(1)}L${tip(-1)}Z" fill="${fills[wing]}"/>`;
      })
      .join('');
  };
  return `<path class="tail" d="M${line.map(pair).join('L')}" stroke="${CORE.cloud}" stroke-opacity="0.9" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>${bow(bows[0], [tones.lit, tones.shade])}${bow(bows[1], [tones.shade, tones.lit])}`;
}

// `flying`: a string takes the tail's place (motion.mjs draws it from the anchor). Otherwise the size decides: the tail
// shows from 48 px, and below that the sail fills the tile.
export function assistantParts({ shape, colour, expression = 'open', size = 256, flying = false }) {
  const geometry = GEOMETRY[shape];
  const tones = KITE_TONES[colour];
  if (!geometry) throw new Error(`unknown kite shape: ${shape}`);
  if (!tones) throw new Error(`unknown kite colour: ${colour}`);
  if (isExcluded(shape, colour)) throw new Error(`a ${colour} ${shape} reads as the master kite`);
  const small = !flying && size < 48;
  const place = flying ? geometry.flight : small ? geometry.small : geometry.rest;
  const [cx, cy, scale] = place;
  const onTile = ([x, y]) => [Number(fmt(cx + x * scale)), Number(fmt(cy + y * scale))];
  const anchor = onTile(geometry.tail);
  let hung = '';
  if (!small && geometry.bridle) {
    const [bx, by] = geometry.bridle;
    hung = `<path class="bridle" d="M${onTile([-bx, by]).join(' ')}L${anchor.join(' ')}L${onTile([bx, by]).join(' ')}" stroke="${CORE.cloud}" stroke-opacity="0.8" stroke-width="2.24" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
  }
  const tail = small || flying ? '' : tailMarkup(anchor, geometry.hang, geometry.bows, tones);
  // The clip is the same for every kite of a shape, so several on one page may share its id.
  const clip = `sail-${shape}`;
  return {
    tile: `<rect class="tile" width="256" height="256" rx="56" fill="${KITE_TILE}"/>`,
    kite: `<g class="kite-body">${tail}${hung}<g transform="translate(${cx} ${cy}) scale(${scale})"><clipPath id="${clip}"><path d="${geometry.sail}"/></clipPath><path class="sail" d="${geometry.sail}" fill="${tones.shade}"/><path class="lit" d="${geometry.lit}" fill="${tones.lit}" clip-path="url(#${clip})"/></g></g>`,
    eyes: eyesMarkup(geometry.eyes, place, expression),
    // Where the tail, or a string, leaves the kite.
    anchor,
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
