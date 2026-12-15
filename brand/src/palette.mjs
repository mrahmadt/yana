// The one source of every colour in the kit. Change a value here and rebuild; nothing else names a colour.

export const CORE = {
  saffron: '#F5A524',
  deepSky: '#0F2E4D',
  kiteRed: '#E23D2E',
  cloud: '#F8F6F1',
  leaf: '#2F8F5B',
};

// Saffron for text and thin lines on light backgrounds, where plain saffron is too pale.
export const SAFFRON_STRONG = '#9A5B00';

export const MONO = { deepSky: CORE.deepSky, white: '#FFFFFF', black: '#000000' };

// Screen colours are not the brand's: they come from Clarity, the design standard in packages/design. The book and
// the social images that show a screen use them from there.
export { colors as INTERFACE } from '../../packages/design/src/tokens.ts';

// Assistant kites sit on their own tile, the same in light and dark mode, so each fill is checked against it once.
export const KITE_TILE = CORE.deepSky;
export const KITE_EYES = CORE.deepSky;
export const KITE_COLOURS = {
  saffron: CORE.saffron,
  red: CORE.kiteRed,
  meadow: '#4DBF7F',
  sky: '#7CC0EA',
  rose: '#F28DA6',
  cloud: CORE.cloud,
};

export const TYPE_SCALE = {
  display: { family: 'Gabarito', weight: 800, size: 56, line: 60 },
  h1: { family: 'Gabarito', weight: 800, size: 40, line: 48 },
  h2: { family: 'Gabarito', weight: 700, size: 28, line: 36 },
  h3: { family: 'Gabarito', weight: 700, size: 22, line: 30 },
  body: { family: 'Rethink Sans', weight: 400, size: 16, line: 24 },
  label: { family: 'Rethink Sans', weight: 600, size: 14, line: 20 },
  small: { family: 'Rethink Sans', weight: 400, size: 14, line: 20 },
  caption: { family: 'Rethink Sans', weight: 400, size: 13, line: 18 },
};

// The pairs the kit promises. Clarity's own tests check the screen colours.
export const CONTRAST_PAIRS = [
  ...Object.entries(KITE_COLOURS).map(([name, hex]) => ({
    label: `tile: ${name} on tile`,
    fg: hex,
    bg: KITE_TILE,
    min: 3,
  })),
  ...Object.entries(KITE_COLOURS).map(([name, hex]) => ({ label: `eyes on ${name}`, fg: KITE_EYES, bg: hex, min: 3 })),
];
