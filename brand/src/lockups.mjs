// Logo lockups: horizontal, stacked, kite alone, wordmark alone, and the product descriptors.
// Everything is laid out in the wordmark's font units, then scaled to OUTPUT_SCALE.
import { KITE, masterKite } from './kite.mjs';
import { CORE, MONO } from './palette.mjs';
import { fmt, svgDocument } from './svg.mjs';
import { descriptorGlyphs, glyphsMarkup, wordmarkGlyphs } from './wordmark.mjs';

// Proportions in wordmark x-heights. The book quotes these.
export const LOCKUP_RATIOS = { kiteHeight: 2.4, gap: 0.6, stackGap: 0.45, descriptorGap: 0.35, clearSpace: 1 };
export const OUTPUT_SCALE = 0.1;

const VARIANTS = ['color-light', 'color-dark', 'mono-deepsky', 'mono-white', 'mono-black'];
const DESCRIPTORS = ['Desktop', 'Cloud', 'Server', 'Assistants'];

export const LOCKUP_FILES = [
  ...['horizontal', 'stacked', 'kite'].flatMap((layout) =>
    VARIANTS.map((variant) => ({ file: `logo/svg/yana-${layout}-${variant}.svg`, layout, variant })),
  ),
  ...['color-light', 'color-dark', 'mono-white', 'mono-black'].map((variant) => ({
    file: `logo/svg/yana-wordmark-${variant}.svg`,
    layout: 'wordmark',
    variant,
  })),
  ...DESCRIPTORS.flatMap((descriptor) =>
    ['color-light', 'color-dark'].map((variant) => ({
      file: `logo/svg/yana-${descriptor.toLowerCase()}-horizontal-${variant}.svg`,
      layout: 'horizontal',
      variant,
      descriptor,
    })),
  ),
  // The compact lockup: the horizontal one without the tail, so that the name is larger where height is short.
  ...['color-light', 'color-dark'].map((variant) => ({
    file: `logo/svg/yana-compact-${variant}.svg`,
    layout: 'horizontal',
    variant,
    detail: 'small',
  })),
  // The small kite has no tail, for under 32 px, and the micro kite neither spars nor tail, for 16 px and below.
  ...['small', 'micro'].flatMap((detail) =>
    VARIANTS.map((variant) => ({
      file: `logo/svg/yana-kite-${detail}-${variant}.svg`,
      layout: 'kite',
      variant,
      detail,
    })),
  ),
];

const INK = {
  'color-light': CORE.deepSky,
  'color-dark': CORE.cloud,
  'mono-deepsky': MONO.deepSky,
  'mono-white': MONO.white,
  'mono-black': MONO.black,
};

const VARIANT_WORDS = {
  'color-light': 'colour, for light backgrounds',
  'color-dark': 'colour, for dark backgrounds',
  'mono-deepsky': 'one colour, deep sky',
  'mono-white': 'one colour, white',
  'mono-black': 'one colour, black',
};

// A placed item: markup at its origin, its ink box relative to that origin, and where the origin goes.
const item = (markup, box, x = 0, y = 0) => ({ markup, box, x, y });

function kiteItem(variant, detail, xHeight) {
  const kite = masterKite({ variant, detail });
  const s = (LOCKUP_RATIOS.kiteHeight * xHeight) / KITE.height;
  return {
    ...item(`<g transform="scale(${fmt(s)})">${kite.body}</g>`, {
      left: 0,
      right: kite.width * s,
      top: 0,
      bottom: kite.height * s,
    }),
    centre: [kite.centre[0] * s, kite.centre[1] * s],
  };
}

const runItem = (run, fill, scale = 1) =>
  item(scale === 1 ? glyphsMarkup(run, fill) : `<g transform="scale(${fmt(scale)})">${glyphsMarkup(run, fill)}</g>`, {
    left: run.left * scale,
    right: run.right * scale,
    top: run.top * scale,
    bottom: run.bottom * scale,
  });

function compose(items, title) {
  const left = Math.min(...items.map((i) => i.x + i.box.left));
  const right = Math.max(...items.map((i) => i.x + i.box.right));
  const top = Math.min(...items.map((i) => i.y + i.box.top));
  const bottom = Math.max(...items.map((i) => i.y + i.box.bottom));
  const placed = items.map((i) => `<g transform="translate(${fmt(i.x - left)} ${fmt(i.y - top)})">${i.markup}</g>`);
  return svgDocument({
    width: (right - left) * OUTPUT_SCALE,
    height: (bottom - top) * OUTPUT_SCALE,
    title,
    body: `<g transform="scale(${OUTPUT_SCALE})">${placed.join('')}</g>`,
  });
}

export function lockup({ layout, variant, descriptor, detail = 'full' }) {
  const ink = INK[variant];
  if (!ink) throw new Error(`unknown variant: ${variant}`);
  const word = wordmarkGlyphs();
  const xHeight = word.xHeight;
  const name = descriptor ? `Yana ${descriptor}` : 'Yana';
  const shown = detail === 'full' ? layout : layout === 'kite' ? `${detail} kite` : 'compact';
  const title = `${name} logo: ${shown}, ${VARIANT_WORDS[variant]}`;
  const wordItem = runItem(word, ink);

  if (layout === 'wordmark') return compose([wordItem], title);
  const kite = kiteItem(variant, detail, xHeight);
  if (layout === 'kite') return compose([kite], title);

  if (layout === 'stacked') {
    const centreX = (word.left + word.right) / 2;
    kite.x = centreX - kite.centre[0];
    kite.y = word.top - LOCKUP_RATIOS.stackGap * xHeight - kite.box.bottom;
    return compose([kite, wordItem], title);
  }

  if (layout !== 'horizontal') throw new Error(`unknown layout: ${layout}`);
  kite.y = -xHeight / 2 - kite.centre[1];
  wordItem.x = kite.box.right + LOCKUP_RATIOS.gap * xHeight - word.left;
  const items = [kite, wordItem];
  if (descriptor) {
    const run = descriptorGlyphs(descriptor);
    const scale = xHeight / run.capHeight;
    const text = runItem(run, ink, scale);
    text.x = wordItem.x + word.right + LOCKUP_RATIOS.descriptorGap * xHeight - run.left * scale;
    items.push(text);
  }
  return compose(items, title);
}
