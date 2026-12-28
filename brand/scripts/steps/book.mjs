// Builds brand-book.html from src/book/brand-book.template.html, then prints it to brand-book.pdf.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { allowedKites, assistantSvg, COLOURS, defaultKite, SHAPES } from '../../src/assistants.mjs';
import { contrastRatio } from '../../src/contrast.mjs';
import { LOCKUP_RATIOS, OUTPUT_SCALE } from '../../src/lockups.mjs';
import { MOTION, STATES } from '../../src/motion.mjs';
import { CONTRAST_PAIRS, CORE, INTERFACE, TYPE_SCALE } from '../../src/palette.mjs';
import { escapeXml, viewBoxSize } from '../../src/svg.mjs';
import { wordmarkGlyphs } from '../../src/wordmark.mjs';
import { fontFaceCss } from '../lib/fonts.mjs';

const CORE_ROLES = {
  saffron: 'Signature: the kite and its highlights',
  deepSky: 'Brand text, dark stages and the app icon',
  kiteRed: 'The second kite colour',
  cloud: 'Light backgrounds in brand materials',
  leaf: 'Success',
};

const MOMENTS = {
  ready: ['Ready', 'The chat is open and nothing is running', 'One gentle sway when the avatar appears, then still.'],
  working: [
    'Working',
    'A reply or a tool call runs',
    'Climbs slightly and sways while the work runs, and stops the moment it ends.',
  ],
  'needs-you': [
    'Needs you',
    'A card waits for Allow\u00a0/\u00a0Deny',
    'Two short tugs toward the person, then holds tilted. Repeats every 4\u00a0s while the card waits.',
  ],
  done: ['Done', 'A result is ready', 'Glides down once and settles, with happy eyes.'],
  'couldnt-finish': [
    "Couldn't finish",
    'The reply failed or was interrupted',
    'The string goes slack and the kite stays still.',
  ],
  paused: ['Paused', 'The person stopped it', 'The kite is parked, eyes closed, with no motion.'],
};

const PICKER = [
  ['delta', 'saffron'],
  ['rokkaku', 'saffron'],
  ['sled', 'meadow'],
  ['round', 'sky'],
  ['edo', 'rose'],
  ['diamond', 'cloud'],
  ['delta', 'sky'],
  ['rokkaku', 'meadow'],
  ['sled', 'rose'],
  ['round', 'saffron'],
  ['edo', 'cloud'],
  ['diamond', 'meadow'],
];

const words = (key) => key.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`).replaceAll('-', ' ');
const avatar = (shape, colour, size, extra = '') =>
  `<span class="av${extra}" style="--s:${size}px">${assistantSvg({ shape, colour, size })}</span>`;

const swatches = (values, roles = {}) =>
  `<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(150px,1fr))">${Object.entries(values)
    .map(
      ([key, hex]) =>
        `<div class="swatch"><span class="chip" style="background:${hex}"></span><div><b>${words(key)}</b>${hex}${
          roles[key] ? `<br><span class="muted">${roles[key]}</span>` : ''
        }</div></div>`,
    )
    .join('')}</div>`;

function contrastRows() {
  return CONTRAST_PAIRS.map(({ label, fg, bg, min }) => {
    const ratio = contrastRatio(fg, bg);
    return `<tr data-pair><td>${escapeXml(words(label))}</td><td><span class="chip-sm" style="background:${bg};color:${fg}">Aa</span></td><td>${ratio.toFixed(2)}:1</td><td>${min}:1</td><td class="pass">${ratio >= min ? 'Pass' : 'Fail'}</td></tr>`;
  }).join('\n');
}

const typeRows = () =>
  Object.entries(TYPE_SCALE)
    .map(
      ([name, t]) =>
        `<tr><td>${name}</td><td>${t.family}</td><td>${t.weight}</td><td>${t.size} / ${t.line} px</td><td style="font:${t.weight} ${t.size}px/${t.line}px '${t.family}'">You hold the string.</td></tr>`,
    )
    .join('\n');

function lockupRatios() {
  const r = LOCKUP_RATIOS;
  const rows = [
    ['Kite height', `${r.kiteHeight} × the wordmark's x-height`],
    ['Kite to wordmark', `${r.gap} × x-height`],
    ['Kite to wordmark, stacked', `${r.stackGap} × x-height`],
    ['Wordmark to product name', `${r.descriptorGap} × x-height`],
    ['Clear space', `${r.clearSpace} × x-height on every side`],
    ['Smallest wordmark', '72 px wide'],
    ['Smallest horizontal lockup', '120 px wide'],
    ['Smallest compact lockup', '80 px wide'],
    ['Smallest kite', '16 px, drawn as the micro kite'],
  ];
  return `<table>${rows.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('')}</table>`;
}

function clearSpace(kitDir) {
  const svg = readFileSync(join(kitDir, 'logo/svg/yana-horizontal-color-light.svg'), 'utf8');
  const shown = 120;
  const xHeight = wordmarkGlyphs().xHeight * OUTPUT_SCALE;
  const pad = (shown * xHeight * LOCKUP_RATIOS.clearSpace) / viewBoxSize(svg).height;
  return `<div class="clear" style="padding:${pad.toFixed(1)}px">${svg}</div>`;
}

function assistantGrid() {
  const allowed = new Set(allowedKites().map(({ shape, colour }) => `${shape}-${colour}`));
  const cells = SHAPES.map(
    (shape) =>
      `<span class="head">${shape}</span>${COLOURS.map((colour) =>
        allowed.has(`${shape}-${colour}`) ? avatar(shape, colour, 64) : '<span class="none">logo only</span>',
      ).join('')}`,
  ).join('');
  return `<div class="kites"><span></span>${COLOURS.map((c) => `<span class="head">${c}</span>`).join('')}${cells}</div>`;
}

function defaultKites() {
  const rows = ['assistant-1', 'assistant-2', 'assistant-3'].map((id) => {
    const { shape, colour } = defaultKite(id);
    return `<tr><td><code>${id}</code></td><td>${avatar(shape, colour, 32)}</td><td>${shape}, ${colour}</td></tr>`;
  });
  return `<table>${rows.join('')}</table>`;
}

const picker = () =>
  `<div class="picker">${PICKER.map(([shape, colour], i) => avatar(shape, colour, 56, i === 1 ? ' selected' : '')).join('')}</div>`;

const motionRows = () =>
  STATES.map((state) => {
    const m = MOTION[state];
    const plays = m.iterations === 'infinite' ? 'loops' : m.iterations === 1 ? 'once' : 'still';
    const duration = m.durationMs ? `${m.durationMs / 1000}\u00a0s` : '–';
    const [label, moment, behaviour] = MOMENTS[state];
    return `<tr><td><b>${escapeXml(label)}</b></td><td>${moment}</td><td>${behaviour}</td><td>${duration}</td><td>${plays}</td><td>${m.expression}</td><td>${m.string}</td></tr>`;
  }).join('\n');

export function renderBook(kitDir) {
  const template = readFileSync(join(kitDir, 'src/book/brand-book.template.html'), 'utf8');
  const fixed = {
    fonts: () => fontFaceCss(),
    // The book stays light, so it takes Clarity's light screen colours only.
    'tokens-css': () =>
      `${readFileSync(join(kitDir, 'tokens/tokens.css'), 'utf8')}\n:root {\n${Object.entries(INTERFACE.light)
        .map(([role, value]) => `  --color-${role}: ${value};`)
        .join('\n')}\n}\n`,
    'contrast-table': contrastRows,
    'type-table': typeRows,
    'lockup-ratios': lockupRatios,
    'clear-space': () => clearSpace(kitDir),
    'assistant-grid': assistantGrid,
    'default-kites': defaultKites,
    picker,
    'motion-table': motionRows,
    'palette-core': () => swatches(CORE, CORE_ROLES),
    'palette-light': () => swatches(INTERFACE.light),
    'palette-dark': () => swatches(INTERFACE.dark),
  };
  return template.replace(/\{\{([a-z-]+)(?::([^}]+))?\}\}/g, (match, name, arg) => {
    if (name === 'svg') return readFileSync(join(kitDir, arg), 'utf8').trim();
    if (name === 'img') return `data:image/png;base64,${readFileSync(join(kitDir, arg)).toString('base64')}`;
    if (!fixed[name]) throw new Error(`unknown placeholder: ${match}`);
    return fixed[name]();
  });
}

export async function run(ctx) {
  const html = renderBook(ctx.kitDir);
  await ctx.write('brand-book.html', html);
  const raster = await ctx.raster();
  await raster.htmlToPdf(html, join(ctx.kitDir, 'brand-book.pdf'));
}
