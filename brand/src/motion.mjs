// The six assistant states, matched one to one with the product. Units are the 256 master and degrees:
// at 64 px, 16 units are 4 px. Text always carries the meaning; the kite only adds character.
import { assistantParts } from './assistants.mjs';
import { CORE } from './palette.mjs';
import { fmt, svgDocument } from './svg.mjs';

export const STATES = ['ready', 'working', 'needs-you', 'done', 'couldnt-finish', 'paused'];

const at = (t, dx, dy, rotate) => ({ at: t, dx, dy, rotate });
const pose = (dx, dy, rotate) => ({ dx, dy, rotate });

export const MOTION = {
  ready: {
    durationMs: 1600,
    iterations: 1,
    easing: 'ease-in-out',
    keyframes: [at(0, 0, 0, 0), at(0.35, 0, 0, -4), at(0.7, 0, 0, 3), at(1, 0, 0, 0)],
    pose: pose(0, 0, 0),
    expression: 'open',
    string: 'loose',
  },
  working: {
    durationMs: 2400,
    iterations: 'infinite',
    easing: 'ease-in-out',
    keyframes: [at(0, 0, 0, -5), at(0.5, 0, -12, 5), at(1, 0, 0, -5)],
    pose: pose(0, 0, 0),
    expression: 'open',
    string: 'loose',
  },
  'needs-you': {
    durationMs: 4000,
    iterations: 'infinite',
    easing: 'ease-in-out',
    // Each loop starts and ends in the held tilt, so it never jumps when it starts again. It dips toward neutral first,
    // so both tugs start from the same pose and pull as far.
    keyframes: [
      at(0, 4, 8, -6),
      at(0.04, 2, 4, -3),
      at(0.12, 6, 12, -8),
      at(0.2, 2, 4, -3),
      at(0.28, 6, 12, -8),
      at(0.36, 4, 8, -6),
      at(1, 4, 8, -6),
    ],
    pose: pose(4, 8, -6),
    expression: 'up',
    string: 'taut',
  },
  done: {
    durationMs: 1200,
    iterations: 1,
    easing: 'ease-in-out',
    keyframes: [at(0, 0, -14, -9), at(1, 0, 0, 0)],
    pose: pose(0, 0, 0),
    expression: 'happy',
    string: 'loose',
  },
  'couldnt-finish': {
    durationMs: 0,
    iterations: 0,
    easing: 'ease-in-out',
    keyframes: [],
    pose: pose(0, 10, 6),
    expression: 'open',
    string: 'slack',
  },
  paused: {
    durationMs: 0,
    iterations: 0,
    easing: 'ease-in-out',
    keyframes: [],
    pose: pose(0, 14, -9),
    expression: 'closed',
    string: 'slack',
  },
};

// The string runs from the kite's bottom to the person holding it, at the lower right. The hand sits on the tile's
// rounded corner, 1.5 units in so the round cap stays on the tile, and never moves: when the kite moves, the string
// turns and stretches about the hand so that it stays tied to the kite.
export const HAND = [237.5, 237.5];

function stringPath(kind, [x, y]) {
  const [hx, hy] = HAND;
  const midX = fmt((x + hx) / 2);
  if (kind === 'taut') return `M${x} ${y}L${hx} ${hy}`;
  const sag = kind === 'slack' ? 262 : Math.max(y, hy) + 14;
  return `M${x} ${y}Q${midX} ${sag} ${hx} ${hy}`;
}

// The turn and stretch about the hand that take the anchor to the anchor moved by (dx, dy).
function stringFollow([x, y], dx, dy) {
  const [hx, hy] = HAND;
  const before = Math.atan2(y - hy, x - hx);
  const after = Math.atan2(y + dy - hy, x + dx - hx);
  const scale = Math.hypot(x + dx - hx, y + dy - hy) / Math.hypot(x - hx, y - hy);
  return { angle: ((after - before) * 180) / Math.PI, scale };
}

// The same transforms as the SVG attributes, so a frame that reaches a pose matches the still exactly. Rotation is about
// the anchor, written out, so no transform-origin is needed.
function kiteTransform([x, y], { dx, dy, rotate }, unit = '') {
  if (!unit) return `translate(${dx} ${dy}) rotate(${rotate} ${x} ${y})`;
  return `translate(${dx}px, ${dy}px) translate(${x}px, ${y}px) rotate(${rotate}deg) translate(${-x}px, ${-y}px)`;
}

function stringTransform(anchor, { dx, dy }, unit = '') {
  const [hx, hy] = HAND;
  const { angle, scale } = stringFollow(anchor, dx, dy);
  if (!unit) return `translate(${hx} ${hy}) rotate(${fmt(angle)}) scale(${fmt(scale)}) translate(${-hx} ${-hy})`;
  return `translate(${hx}px, ${hy}px) rotate(${fmt(angle)}deg) scale(${fmt(scale)}) translate(${-hx}px, ${-hy}px)`;
}

// Keyframes hold the kite's anchor, which differs by shape, so their names carry the scope: two shapes in one state on
// one page each keep their own.
function css(scope, motion, anchor) {
  const pct = (t) => `${fmt(t * 100)}%`;
  const kiteFrames = motion.keyframes.map((k) => `${pct(k.at)} { transform: ${kiteTransform(anchor, k, 'px')}; }`);
  const stringFrames = motion.keyframes.map((k) => `${pct(k.at)} { transform: ${stringTransform(anchor, k, 'px')}; }`);
  const timing = `${motion.durationMs}ms ${motion.easing} ${motion.iterations} both`;
  return [
    `.${scope} .kite-motion { animation: kite-${scope} ${timing}; }`,
    `.${scope} .string-motion { animation: string-${scope} ${timing}; }`,
    `@keyframes kite-${scope} { ${kiteFrames.join(' ')} }`,
    `@keyframes string-${scope} { ${stringFrames.join(' ')} }`,
    `@media (prefers-reduced-motion: reduce) { .${scope} .kite-motion, .${scope} .string-motion { animation: none; } }`,
  ].join('\n');
}

export function motionSvg({ shape, colour, state, still = false }) {
  const motion = MOTION[state];
  if (!motion) throw new Error(`unknown state: ${state}`);
  // The string takes the tail's place, so the kite is drawn at a size that has none.
  const { tile, kite, eyes, anchor } = assistantParts({ shape, colour, expression: motion.expression, size: 32 });
  // A still keeps a scope of its own, so an animated file of the same state on the same page never moves it.
  const scope = `motion-${shape}-${state}${still ? '-still' : ''}`;
  const string = `<g class="string-motion" transform="${stringTransform(anchor, motion.pose)}"><path class="string" d="${stringPath(motion.string, anchor)}" stroke="${CORE.cloud}" stroke-opacity="0.6" stroke-width="3" stroke-linecap="round" fill="none"/></g>`;
  const body = `<g class="${scope}" data-state="${state}">${tile}${string}<g class="kite-motion" transform="${kiteTransform(anchor, motion.pose)}">${kite}${eyes}</g></g>`;
  const moving = !still && motion.keyframes.length > 0;
  return svgDocument({
    width: 256,
    height: 256,
    title: `Assistant kite: ${state.replace(/-/g, ' ')}${still ? ' (still)' : ''}`,
    body,
    style: moving ? css(scope, motion, anchor) : undefined,
  });
}

// The line that runs around an assistant while it works, around its kite tile or its photo alike, the same saffron
// for every assistant. Units: the avatar is 100 wide and sits in the middle of a box 124 wide, so the outline is
// drawn 1.24 times the avatar's size, centred on it. Its corners follow the tile's.
// The corner of an assistant's tile, as a share of its side: a photo is cut to the same rounded square.
export const TILE_CORNER = 56 / 256;

export const OUTLINE = {
  box: 124,
  inset: 3.72,
  width: 3.72,
  colour: CORE.saffron,
  // The running arc, as a share of the outline's length, and the faint full track under it.
  arc: 26,
  track: 0.18,
  durationMs: 1800,
};

export function outlineSvg({ still = false } = {}) {
  const { box, inset, width, colour, arc, track, durationMs } = OUTLINE;
  const avatar = 100;
  const gap = (box - avatar) / 2 - inset;
  const r = avatar * TILE_CORNER + gap;
  const a = inset;
  const b = box - inset;
  const d = `M${fmt(a + r)} ${fmt(a)}H${fmt(b - r)}A${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(b)} ${fmt(a + r)}V${fmt(b - r)}A${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(b - r)} ${fmt(b)}H${fmt(a + r)}A${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(a)} ${fmt(b - r)}V${fmt(a + r)}A${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(a + r)} ${fmt(a)}Z`;
  const scope = `working-outline${still ? '-still' : ''}`;
  const line = (extra) => `<path d="${d}" fill="none" stroke="${colour}" stroke-width="${fmt(width)}" stroke-linecap="round" ${extra}/>`;
  // Still, the outline is whole: it says "working" without moving.
  const body = still
    ? `<g class="${scope}" data-state="working">${line('')}</g>`
    : `<g class="${scope}" data-state="working">${line(`stroke-opacity="${track}"`)}${line(`class="arc" pathLength="100" stroke-dasharray="${arc} ${100 - arc}"`)}</g>`;
  const style = still
    ? undefined
    : [
        `.${scope} .arc { animation: ${scope}-run ${durationMs}ms linear infinite; }`,
        `@keyframes ${scope}-run { to { stroke-dashoffset: -100; } }`,
        `@media (prefers-reduced-motion: reduce) { .${scope} .arc { animation: none; stroke-dasharray: none; } }`,
      ].join('\n');
  return svgDocument({ width: box, height: box, title: `Assistant working${still ? ' (still)' : ''}`, body, style });
}
