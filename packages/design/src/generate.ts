import { strings } from './strings.ts';
import {
  buttons,
  colors,
  control,
  defaultLook,
  disabledButton,
  focusRing,
  fonts,
  gutter,
  lookColors,
  looks,
  picture,
  radius,
  space,
  text,
  width,
  type ButtonLook,
  type ColorRole,
  type Look,
  type Paint,
  type Theme,
} from './tokens.ts';
import { wind } from './wind.ts';

const header = 'Generated from packages/design/src/tokens.ts by `pnpm run build` in packages/design. Do not edit.';

const rem = (px: number) => `${Number((px / 16).toFixed(4))}rem`;
const fontStack = (font: { family: string; arabic: string; fallback: string }) =>
  `"${font.family}", "${font.arabic}", ${font.fallback}`;

function cssPaint(paint: Paint) {
  if (paint === 'transparent') return 'transparent';
  if (typeof paint === 'string') return `var(--color-${paint})`;
  const [first, second] = paint.mix;
  return `color-mix(in srgb, var(--color-${first}) ${paint.percent}%, var(--color-${second}))`;
}

function lookLines(prefix: string, look: ButtonLook) {
  return [
    `  --${prefix}-fill: ${cssPaint(look.fill)};`,
    `  --${prefix}-ink: ${cssPaint(look.ink)};`,
    `  --${prefix}-border: ${cssPaint(look.border)};`,
  ];
}

// What a look sets in one theme.
function themeLines(look: Look, theme: Theme, indent: string) {
  const darkMenu = looks[look].lightClock || theme === 'dark';
  const values = {
    ...Object.fromEntries(Object.entries(lookColors(look, theme)).map(([role, value]) => [`color-${role}`, value])),
    ...looks[look][theme].surfaces,
    // Behind the phone's clock the header goes on, but not before the clock can be read on it.
    'strip-fill': looks[look].lightClock && theme === 'light' ? 'transparent' : 'var(--header-fill)',
    // Which logo shows in the side menu, as its `display`.
    'menu-logo-light': darkMenu ? 'none' : 'block',
    'menu-logo-dark': darkMenu ? 'block' : 'none',
  };
  return Object.entries(values).map(([name, value]) => `${indent}--${name}: ${value};`);
}

// What a look sets in both themes.
function shapeLines(look: Look, indent: string) {
  const { titles, composerRadius, sheet, lightClock } = looks[look];
  const values = {
    'font-title': `var(--font-${titles.font})`,
    'text-page-title-weight': titles.weight,
    'text-section-title-weight': titles.weight,
    'radius-composer': rem(composerRadius),
    'sheet-radius': rem(sheet.radius),
    'sheet-edge-width': `${sheet.edge}px`,
    // 1: the page asks the phone app for light clock letters while its header is under the clock.
    'light-clock': lightClock ? 1 : 0,
  };
  return Object.entries(values).map(([name, value]) => `${indent}--${name}: ${value};`);
}

// The main button, which a look may have as its own in one theme.
const primaryLines = (look: Look, theme: Theme) =>
  Object.entries(looks[look][theme].primary ?? buttons.primary).flatMap(([state, button]) =>
    lookLines(`button-primary-${state}`, button),
  );

// A look that is not the default is chosen with data-look on <html>. Each block is a whole set, so that no value of
// another look is left.
function lookBlocks(look: Look) {
  const block = (theme: Theme) => [
    ...themeLines(look, theme, '  '),
    ...shapeLines(look, '  '),
    ...primaryLines(look, theme),
  ];
  return [
    `:root[data-look="${look}"] {`,
    ...block('light'),
    '}',
    '',
    '@media (prefers-color-scheme: dark) {',
    `  :root[data-look="${look}"]:not([data-theme="light"]) {`,
    ...block('dark').map((line) => `  ${line}`),
    '  }',
    '}',
    '',
    `:root[data-look="${look}"][data-theme="dark"] {`,
    ...block('dark'),
    '}',
    '',
  ];
}

export function renderCss() {
  const lines = [
    `/* ${header} */`,
    '',
    ':root {',
    '  color-scheme: light dark;',
    ...themeLines(defaultLook, 'light', '  '),
    ...shapeLines(defaultLook, '  '),
    '',
    `  --font-sans: ${fontStack(fonts.sans)};`,
    `  --font-display: ${fontStack(fonts.display)};`,
    ...Object.entries(text).flatMap(([role, style]) => [
      `  --text-${role}-size: ${rem(style.size)};`,
      // A ratio, so that text inheriting it at another size keeps proportional spacing.
      `  --text-${role}-line-height: ${Number((style.lineHeight / style.size).toFixed(4))};`,
      ...('weight' in style ? [`  --text-${role}-weight: ${style.weight};`] : []),
    ]),
    '',
    ...space.map((step) => `  --space-${step}: ${rem(step)};`),
    ...Object.entries(gutter).map(([name, value]) => `  --gutter-${name}: ${rem(value)};`),
    ...Object.entries(width).map(([name, value]) => `  --width-${name}: ${rem(value)};`),
    ...Object.entries(radius).map(([name, value]) => `  --radius-${name}: ${rem(value)};`),
    `  --pattern-strings: ${strings};`,
    `  --pattern-wind: ${wind(1)};`,
    `  --pattern-wind-faint: ${wind(0.16)};`,
    // What shows a look in the settings, whichever is on: its header and its mark in light mode.
    ...(Object.keys(looks) as Look[]).flatMap((look) => [
      `  --look-${look}-swatch: ${looks[look].light.colors.header};`,
      `  --look-${look}-swatch-mark: ${looks[look].light.colors['header-mark']};`,
    ]),
    `  --picture-height: ${rem(picture.height)};`,
    `  --control-height: ${rem(control.height)};`,
    `  --control-small-height: ${rem(control['small-height'])};`,
    `  --control-touch-target: ${rem(control['touch-target'])};`,
    `  --focus-ring-gap: ${focusRing.gap}px;`,
    `  --focus-ring-width: ${focusRing.width}px;`,
    '',
    ...Object.entries(buttons).flatMap(([variant, states]) =>
      Object.entries(states).flatMap(([state, look]) => lookLines(`button-${variant}-${state}`, look)),
    ),
    ...lookLines('button-disabled', disabledButton),
    '}',
    '',
    // The system's choice, unless the person chose a theme (data-theme on <html>).
    '@media (prefers-color-scheme: dark) {',
    '  :root:not([data-theme="light"]) {',
    ...themeLines(defaultLook, 'dark', '    '),
    '  }',
    '}',
    '',
    ':root[data-theme="light"] {',
    '  color-scheme: light;',
    '}',
    '',
    ':root[data-theme="dark"] {',
    '  color-scheme: dark;',
    ...themeLines(defaultLook, 'dark', '  '),
    '}',
    '',
    ...(Object.keys(looks) as Look[]).filter((look) => look !== defaultLook).flatMap(lookBlocks),
  ];
  return lines.join('\n');
}

function mixHex(first: string, second: string, percent: number) {
  const channels = (hex: string) => [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
  const a = channels(first);
  const b = channels(second);
  return `#${a
    .map((value, index) => Math.round((value * percent + (b[index] ?? 0) * (100 - percent)) / 100))
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')}`;
}

type Colors = Record<ColorRole, string>;

// The apps' colors are opaque: a see-through one as it looks on `panel`.
const opaque = (value: string, set: Colors) =>
  /^#[0-9a-f]{8}$/.test(value)
    ? mixHex(value, set.panel, (Number.parseInt(value.slice(7), 16) / 255) * 100)
    : value;

export function resolvePaint(paint: Paint, set: Colors) {
  if (paint === 'transparent') return 'transparent';
  if (typeof paint === 'string') return opaque(set[paint], set);
  const [first, second] = paint.mix;
  return mixHex(set[first], set[second], paint.percent);
}

function resolveLook(look: ButtonLook, theme: Theme) {
  return {
    fill: resolvePaint(look.fill, colors[theme]),
    ink: resolvePaint(look.ink, colors[theme]),
    border: resolvePaint(look.border, colors[theme]),
  };
}

function nativeButtons(theme: Theme) {
  const variants = Object.fromEntries(
    Object.entries(buttons).map(([variant, states]) => [
      variant,
      Object.fromEntries(Object.entries(states).map(([state, look]) => [state, resolveLook(look, theme)])),
    ]),
  );
  return { ...variants, disabled: resolveLook(disabledButton, theme) };
}

const nativeColors = (theme: Theme) =>
  Object.fromEntries(Object.entries(colors[theme]).map(([role, value]) => [role, opaque(value, colors[theme])]));

export function renderNative() {
  const clarity = {
    colors: { light: nativeColors('light'), dark: nativeColors('dark') },
    buttons: { light: nativeButtons('light'), dark: nativeButtons('dark') },
    fonts: { sans: fonts.sans.family, display: fonts.display.family },
    text: Object.fromEntries(
      Object.entries(text).map(([role, style]) => [
        role,
        { fontSize: style.size, lineHeight: style.lineHeight, fontWeight: String('weight' in style ? style.weight : looks[defaultLook].titles.weight) },
      ]),
    ),
    space,
    gutter,
    width,
    radius,
    picture,
    control,
    focusRing,
  };
  return `// ${header}\n// Values are logical units for React Native.\n\nexport const clarity = ${JSON.stringify(clarity, null, 2)} as const;\n`;
}
