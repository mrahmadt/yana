// The single source of the Clarity design standard (docs/design/clarity.md).
// Every screen on web, desktop, mobile and Yana Cloud takes its look from these values through the generated files.
// Change a value here, run `pnpm run build` in packages/design, and commit the source with the regenerated files.

export type ColorRole =
  | 'canvas'
  | 'panel'
  | 'subtle'
  | 'ink'
  | 'ink-muted'
  | 'separator'
  | 'control-border'
  | 'card-border'
  | 'composer-border'
  | 'header'
  | 'on-header'
  | 'on-header-muted'
  | 'header-mark'
  | 'header-ring'
  | 'action'
  | 'on-action'
  | 'action-hover'
  | 'action-pressed'
  | 'focus'
  | 'link'
  | 'selection'
  | 'tonal'
  | 'tonal-pressed'
  | 'user-bubble'
  | 'danger'
  | 'danger-soft'
  | 'on-danger'
  | 'success'
  | 'success-soft'
  | 'warning'
  | 'warning-soft'
  | 'information'
  | 'information-soft'
  | 'github'
  | 'on-github'
  | 'linkedin'
  | 'facebook'
  | 'reddit'
  | 'whatsapp';

export type Theme = 'light' | 'dark';

export const colors: Record<Theme, Record<ColorRole, string>> = {
  light: {
    canvas: '#edf1f5',
    panel: '#ffffff',
    subtle: '#e4eaef',
    ink: '#15324c',
    'ink-muted': '#4a5f75',
    separator: '#d5dde4',
    'control-border': '#7a8899',
    // On the gray canvas the shadow is the edge of a white card.
    'card-border': 'transparent',
    'composer-border': 'transparent',
    header: '#15324c',
    'on-header': '#ffffff',
    'on-header-muted': '#b3c3d3',
    'header-mark': '#f4b948',
    'header-ring': '#5b7186',
    action: '#f4b948',
    'on-action': '#132d42',
    'action-hover': '#e9ac35',
    'action-pressed': '#dda02b',
    focus: '#15324c',
    link: '#15324c',
    selection: '#dfe6ec',
    tonal: '#d9e1e8',
    'tonal-pressed': '#c8d3dc',
    'user-bubble': '#ffffff',
    danger: '#b0234f',
    'danger-soft': '#fbe8ee',
    'on-danger': '#ffffff',
    success: '#23704a',
    'success-soft': '#e5f3eb',
    warning: '#8a5300',
    'warning-soft': '#fdf1dc',
    information: '#15324c',
    'information-soft': '#e8f1f6',
    // The marks of other sites, in their own colors; Reddit's and WhatsApp's are darker, to be seen on light surfaces.
    github: '#24292f',
    'on-github': '#ffffff',
    linkedin: '#0a66c2',
    facebook: '#0866ff',
    reddit: '#ee4000',
    whatsapp: '#18924a',
  },
  dark: {
    canvas: '#111e29',
    panel: '#1b2936',
    subtle: '#22313f',
    ink: '#f4f6f8',
    'ink-muted': '#a7b6c7',
    separator: '#425466',
    'control-border': '#8394a5',
    'card-border': '#425466',
    'composer-border': '#8394a5',
    header: '#111e29',
    'on-header': '#f4f6f8',
    'on-header-muted': '#a7b6c7',
    'header-mark': '#f4f6f8',
    'header-ring': 'transparent',
    action: '#f4b948',
    'on-action': '#132d42',
    'action-hover': '#e9ac35',
    'action-pressed': '#dda02b',
    focus: '#dce8f4',
    link: '#b5d5f2',
    selection: '#293744',
    tonal: '#2c3d4d',
    'tonal-pressed': '#384b5d',
    'user-bubble': '#293744',
    danger: '#ff7a9a',
    'danger-soft': '#3d1424',
    'on-danger': '#3d1424',
    success: '#5cc48a',
    'success-soft': '#123a2a',
    warning: '#f5c46b',
    'warning-soft': '#3a2c10',
    information: '#b5d5f2',
    'information-soft': '#16314d',
    // LinkedIn's and Facebook's blues are lighter, to be seen on dark.
    github: '#f6f8fa',
    'on-github': '#24292f',
    linkedin: '#70b5f9',
    facebook: '#4c8dff',
    reddit: '#ff4500',
    whatsapp: '#25d366',
  },
};

// Shadows, only on light surfaces: in dark mode the borders are the edges.
export const shadows = {
  light: {
    // A card, a list, the composer or a user message on the canvas.
    card: '0 1px 2px rgb(21 50 76 / 8%), 0 4px 16px rgb(21 50 76 / 7%)',
    // The header over the page under it.
    header: '0 2px 12px rgb(21 50 76 / 14%)',
  },
  dark: { card: 'none', header: 'none' },
} as const satisfies Record<Theme, Record<string, string>>;

export const fonts = {
  // Screens, controls and page titles.
  sans: {
    family: 'Rethink Sans',
    // The letters that Rethink Sans and Gabarito lack.
    arabic: 'IBM Plex Sans Arabic',
    fallback: 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif',
  },
  // Brand and display uses set by the brand kit only.
  display: { family: 'Gabarito', arabic: 'IBM Plex Sans Arabic', fallback: 'system-ui, "Noto Sans", sans-serif' },
} as const;

// Sizes and line heights in CSS px on the web and logical units on native. Honor browser zoom and native text scaling.
export const text = {
  'page-title': { size: 28, lineHeight: 34, weight: 600 },
  'section-title': { size: 18, lineHeight: 24, weight: 600 },
  body: { size: 16, lineHeight: 24, weight: 400 },
  label: { size: 14, lineHeight: 20, weight: 500 },
  supporting: { size: 14, lineHeight: 20, weight: 400 },
  metadata: { size: 12, lineHeight: 16, weight: 400 },
  // The large status number on error pages, in the display font.
  'status-code': { size: 104, lineHeight: 104, weight: 800 },
} as const;

export const space = [4, 8, 12, 16, 24, 32, 48] as const;

export const gutter = {
  // Below 360 wide.
  compact: 16,
  // Phones and narrow content from 360 wide.
  narrow: 24,
  wide: 32,
} as const;

// Maximum content widths, not counting the gutters.
export const width = {
  auth: 400,
  form: 640,
  reading: 720,
  wide: 1120,
  // The card over the corner of a page.
  'corner-card': 500,
} as const;

export const radius = {
  control: 12,
  card: 12,
  dialog: 16,
  bubble: 18,
  // The trailing lower corner of a user bubble.
  'bubble-tail': 4,
} as const;

// Pictures from the web in a chat reply.
export const picture = {
  // The most a picture is high: a taller one is shown whole, narrower.
  height: 320,
} as const;

export const control = {
  // Minimum visual height of a web or desktop control for a mouse.
  height: 40,
  // Minimum effective target on touch screens in the browser.
  'touch-target': 44,
  // Minimum height of a native phone control (44pt on iOS and 48dp on Android are the floors).
  'native-height': 48,
} as const;

// The separated focus indicator: a gap in the surrounding surface color, then a ring in `focus`.
export const focusRing = { gap: 2, width: 2 } as const;

// A button part is a color role, transparent, or a mix of two roles (`percent` of the first).
export type Paint = ColorRole | 'transparent' | { mix: [ColorRole, ColorRole]; percent: number };
export type ButtonLook = { fill: Paint; ink: Paint; border: Paint };
export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'tonal'
  | 'quiet'
  | 'danger'
  | 'danger-quiet'
  | 'danger-outline'
  | 'github';
export type ButtonState = 'rest' | 'hover' | 'pressed';

// Touch screens use `pressed` and have no hover. Which variant to use where is set in docs/design/clarity.md.
export const buttons: Record<ButtonVariant, Record<ButtonState, ButtonLook>> = {
  primary: {
    rest: { fill: 'action', ink: 'on-action', border: 'action' },
    hover: { fill: 'action-hover', ink: 'on-action', border: 'action-hover' },
    pressed: { fill: 'action-pressed', ink: 'on-action', border: 'action-pressed' },
  },
  secondary: {
    rest: { fill: 'panel', ink: 'ink', border: 'control-border' },
    hover: { fill: 'subtle', ink: 'ink', border: 'control-border' },
    pressed: { fill: 'selection', ink: 'ink', border: 'control-border' },
  },
  tonal: {
    rest: { fill: 'tonal', ink: 'ink', border: 'tonal' },
    hover: { fill: 'tonal-pressed', ink: 'ink', border: 'tonal-pressed' },
    pressed: { fill: 'tonal-pressed', ink: 'ink', border: 'tonal-pressed' },
  },
  quiet: {
    rest: { fill: 'transparent', ink: 'ink', border: 'transparent' },
    hover: { fill: 'subtle', ink: 'ink', border: 'transparent' },
    pressed: { fill: 'selection', ink: 'ink', border: 'transparent' },
  },
  danger: {
    rest: { fill: 'danger', ink: 'on-danger', border: 'danger' },
    hover: {
      fill: { mix: ['danger', 'ink'], percent: 92 },
      ink: 'on-danger',
      border: { mix: ['danger', 'ink'], percent: 92 },
    },
    pressed: {
      fill: { mix: ['danger', 'ink'], percent: 84 },
      ink: 'on-danger',
      border: { mix: ['danger', 'ink'], percent: 84 },
    },
  },
  'danger-quiet': {
    rest: { fill: 'transparent', ink: 'danger', border: 'transparent' },
    hover: { fill: 'danger-soft', ink: 'danger', border: 'transparent' },
    pressed: { fill: 'danger-soft', ink: 'danger', border: 'danger' },
  },
  'danger-outline': {
    rest: { fill: 'panel', ink: 'danger', border: 'control-border' },
    hover: { fill: 'danger-soft', ink: 'danger', border: 'control-border' },
    pressed: { fill: 'danger-soft', ink: 'danger', border: 'control-border' },
  },
  // GitHub's own look, only for the link to star Yana there.
  github: {
    rest: { fill: 'github', ink: 'on-github', border: 'github' },
    hover: {
      fill: { mix: ['github', 'on-github'], percent: 90 },
      ink: 'on-github',
      border: { mix: ['github', 'on-github'], percent: 90 },
    },
    pressed: {
      fill: { mix: ['github', 'on-github'], percent: 82 },
      ink: 'on-github',
      border: { mix: ['github', 'on-github'], percent: 82 },
    },
  },
};

// A disabled control of any variant: identifiable, with real disabled semantics and no hover or press response.
export const disabledButton: ButtonLook = { fill: 'subtle', ink: 'ink-muted', border: 'separator' };
