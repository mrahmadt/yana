import { CORE, KITE_COLOURS, KITE_EYES, KITE_TILE, SAFFRON_STRONG, TYPE_SCALE } from '../../src/palette.mjs';

// Brand tokens only: the logo, the kites and brand materials. Screens take theirs from packages/design (Clarity).
const FONT = { display: 'Gabarito', text: 'Rethink Sans', mono: 'system monospace' };
const kebab = (key) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const declarations = (prefix, values, indent) =>
  Object.entries(values)
    .map(([key, value]) => `${indent}--yana-${prefix}${kebab(key)}: ${value};`)
    .join('\n');

function css() {
  return `/* Generated from src/palette.mjs by scripts/build.mjs. Edit the palette, not this file. */
/* Brand colours for the logo, the kites and brand materials. Screens use packages/design (Clarity). */
:root {
${declarations('core-', CORE, '  ')}
  --yana-saffron-strong: ${SAFFRON_STRONG};
  --yana-kite-tile: ${KITE_TILE};
  --yana-kite-eyes: ${KITE_EYES};
${declarations('kite-', KITE_COLOURS, '  ')}
  --yana-font-display: "Gabarito", system-ui, sans-serif;
  --yana-font-text: "Rethink Sans", system-ui, sans-serif;
  --yana-font-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
}
`;
}

export async function run(ctx) {
  const tokens = {
    color: { core: CORE, saffronStrong: SAFFRON_STRONG },
    kite: { tile: KITE_TILE, eyes: KITE_EYES, colours: KITE_COLOURS },
    type: TYPE_SCALE,
    font: FONT,
  };
  await ctx.write('tokens/tokens.json', `${JSON.stringify(tokens, null, 2)}\n`);
  await ctx.write('tokens/tokens.css', css());
}
