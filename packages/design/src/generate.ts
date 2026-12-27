import {
  buttons,
  colors,
  control,
  disabledButton,
  focusRing,
  fonts,
  gutter,
  picture,
  radius,
  shadows,
  space,
  text,
  width,
  type ButtonLook,
  type ColorRole,
  type Paint,
  type Theme,
} from './tokens.ts';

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

function colorLines(theme: Theme, indent: string) {
  return [
    ...Object.entries(colors[theme]).map(([role, value]) => `${indent}--color-${role}: ${value};`),
    ...Object.entries(shadows[theme]).map(([name, value]) => `${indent}--shadow-${name}: ${value};`),
  ];
}

export function renderCss() {
  const lines = [
    `/* ${header} */`,
    '',
    ':root {',
    '  color-scheme: light dark;',
    ...colorLines('light', '  '),
    '',
    `  --font-sans: ${fontStack(fonts.sans)};`,
    `  --font-display: ${fontStack(fonts.display)};`,
    ...Object.entries(text).flatMap(([role, style]) => [
      `  --text-${role}-size: ${rem(style.size)};`,
      // A ratio, so that text inheriting it at another size keeps proportional spacing.
      `  --text-${role}-line-height: ${Number((style.lineHeight / style.size).toFixed(4))};`,
      `  --text-${role}-weight: ${style.weight};`,
    ]),
    '',
    ...space.map((step) => `  --space-${step}: ${rem(step)};`),
    ...Object.entries(gutter).map(([name, value]) => `  --gutter-${name}: ${rem(value)};`),
    ...Object.entries(width).map(([name, value]) => `  --width-${name}: ${rem(value)};`),
    ...Object.entries(radius).map(([name, value]) => `  --radius-${name}: ${rem(value)};`),
    `  --picture-height: ${rem(picture.height)};`,
    `  --control-height: ${rem(control.height)};`,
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
    ...colorLines('dark', '    '),
    '  }',
    '}',
    '',
    ':root[data-theme="light"] {',
    '  color-scheme: light;',
    '}',
    '',
    ':root[data-theme="dark"] {',
    '  color-scheme: dark;',
    ...colorLines('dark', '  '),
    '}',
    '',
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

export function resolvePaint(paint: Paint, theme: Theme) {
  if (paint === 'transparent') return 'transparent';
  if (typeof paint === 'string') return colors[theme][paint as ColorRole];
  const [first, second] = paint.mix;
  return mixHex(colors[theme][first], colors[theme][second], paint.percent);
}

function resolveLook(look: ButtonLook, theme: Theme) {
  return {
    fill: resolvePaint(look.fill, theme),
    ink: resolvePaint(look.ink, theme),
    border: resolvePaint(look.border, theme),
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

export function renderNative() {
  const clarity = {
    colors,
    shadows,
    buttons: { light: nativeButtons('light'), dark: nativeButtons('dark') },
    fonts: { sans: fonts.sans.family, display: fonts.display.family },
    text: Object.fromEntries(
      Object.entries(text).map(([role, style]) => [
        role,
        { fontSize: style.size, lineHeight: style.lineHeight, fontWeight: String(style.weight) },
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
