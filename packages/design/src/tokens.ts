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
  | 'on-user-bubble'
  | 'tab-open'
  | 'on-tab-open'
  | 'menu-edge'
  | 'on-menu'
  | 'on-menu-muted'
  | 'menu-open'
  | 'on-menu-open'
  | 'on-menu-open-muted'
  | 'menu-mark'
  | 'menu-alert'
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
  | 'whatsapp'
  | 'logo-tile'
  | 'code-keyword'
  | 'code-function';

export type Theme = 'light' | 'dark';

// The roles that a look gives its own colors. Every other role is the same in every look.
type LookRole =
  | 'canvas'
  | 'subtle'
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
  | 'selection'
  | 'tonal'
  | 'tonal-pressed'
  | 'user-bubble'
  | 'on-user-bubble'
  | 'tab-open'
  | 'on-tab-open'
  | 'menu-edge'
  | 'on-menu'
  | 'on-menu-muted'
  | 'menu-open'
  | 'on-menu-open'
  | 'on-menu-open-muted'
  | 'menu-mark'
  | 'menu-alert'
  | 'danger'
  | 'success'
  | 'warning';

const sharedColors: Record<Theme, Record<Exclude<ColorRole, LookRole>, string>> = {
  light: {
    panel: '#ffffff',
    ink: '#15324c',
    action: '#f4b948',
    'on-action': '#132d42',
    'action-hover': '#e9ac35',
    'action-pressed': '#dda02b',
    focus: '#15324c',
    link: '#15324c',
    'danger-soft': '#fbe8ee',
    'on-danger': '#ffffff',
    'success-soft': '#e5f3eb',
    'warning-soft': '#fdf1dc',
    information: '#15324c',
    'information-soft': '#d6e6f1',
    // The marks of other sites, in their own colors; Reddit's and WhatsApp's are darker, to be seen on light surfaces.
    github: '#24292f',
    'on-github': '#ffffff',
    linkedin: '#0a66c2',
    facebook: '#0866ff',
    reddit: '#ee4000',
    whatsapp: '#18924a',
    // Behind the logo of a plugin, in both themes: most logos are drawn for white.
    'logo-tile': '#ffffff',
    // Code in a reply, on `subtle`: keywords and names. Strings use `success`, numbers `warning`, comments `ink-muted`.
    'code-keyword': '#8a4bb8',
    'code-function': '#0f62b0',
  },
  dark: {
    panel: '#1b2936',
    ink: '#f4f6f8',
    action: '#f4b948',
    'on-action': '#132d42',
    'action-hover': '#e9ac35',
    'action-pressed': '#dda02b',
    focus: '#dce8f4',
    link: '#b5d5f2',
    'danger-soft': '#3d1424',
    'on-danger': '#3d1424',
    'success-soft': '#123a2a',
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
    'logo-tile': '#ffffff',
    'code-keyword': '#c9a1f2',
    'code-function': '#7fb8f2',
  },
};

// What a look paints and casts, as CSS values.
type Surface =
  // The page. A gradient ends in `canvas`: what stays at the bottom of the page is painted in that color.
  | 'page-fill'
  // The header of a page: a color, a pattern over a color, or transparent.
  | 'header-fill'
  // What scrolls under a header fades out into this: the page's fill, or `none` in a look whose header has an edge.
  | 'scroll-fade'
  | 'shadow-card'
  | 'shadow-bubble'
  | 'shadow-composer'
  | 'shadow-tab-open'
  // The side menu, and what is drawn in its free space: a picture, or none.
  | 'menu-fill'
  | 'menu-art'
  // The edge of the menu over the page, on a phone.
  | 'shadow-menu';

export type LookValues = {
  // Its header, and the side menu, are dark in the light theme: the phone shows its clock in light letters over them, and
  // the menu has the logo for a dark ground.
  lightClock: boolean;
  titles: { font: 'sans' | 'display'; weight: number };
  // The corners of the message box.
  composerRadius: number;
  // The page under a header as a sheet: its round top corners and the line on its edge, or 0.
  sheet: { radius: number; edge: number };
} & Record<
  Theme,
  {
    colors: Record<LookRole, string>;
    surfaces: Record<Surface, string>;
    // Its own main button, instead of the one in `buttons`.
    primary?: Record<ButtonState, ButtonLook>;
  }
>;

// A look is a set of values on one design: it changes color, font and background, never the layout.
export type Look = 'navy' | 'sky' | 'saffron';

export const defaultLook: Look = 'navy';

export const looks: Record<Look, LookValues> = {
  // The page is a sky, and the header lies on it.
  sky: {
    lightClock: false,
    titles: { font: 'sans', weight: 600 },
    composerRadius: 22,
    sheet: { radius: 0, edge: 0 },
    light: {
      colors: {
        canvas: '#e3eef8',
        subtle: '#e9f1f9',
        'ink-muted': '#3f5871',
        // See-through: it is a line on a white card and on the sky.
        separator: '#184a782e',
        // This one, `danger`, `success` and `warning` are also seen on the top of the sky, its darkest part.
        'control-border': '#627182',
        // On the sky the shadow is the edge of a white card.
        'card-border': 'transparent',
        'composer-border': 'transparent',
        header: '#a9d2f1',
        'on-header': '#15324c',
        'on-header-muted': '#37506a',
        'header-mark': '#15324c',
        'header-ring': 'transparent',
        selection: '#ddebf7',
        tonal: '#d3e4f3',
        'tonal-pressed': '#c2d8ec',
        'user-bubble': '#ffffff',
        'on-user-bubble': '#15324c',
        'tab-open': '#ffffff',
        'on-tab-open': '#15324c',
        'menu-edge': '#184a782e',
        'on-menu': '#15324c',
        'on-menu-muted': '#3f5871',
        'menu-open': '#ffffff',
        'on-menu-open': '#15324c',
        'on-menu-open-muted': '#3f5871',
        'menu-mark': '#15324c',
        'menu-alert': '#a01d46',
        danger: '#a01d46',
        success: '#1b6240',
        warning: '#7a4900',
      },
      surfaces: {
        'page-fill': 'linear-gradient(180deg, #a9d2f1 0%, #c2def5 26%, #d8e9f7 62%, #e3eef8 100%)',
        'header-fill': 'transparent',
        'scroll-fade': 'var(--page-fill)',
        'shadow-card': '0 1px 2px rgb(24 74 120 / 7%), 0 8px 24px rgb(24 74 120 / 10%)',
        'shadow-bubble': '0 1px 2px rgb(24 74 120 / 7%), 0 8px 24px rgb(24 74 120 / 10%)',
        'shadow-composer': '0 1px 2px rgb(24 74 120 / 7%), 0 8px 24px rgb(24 74 120 / 10%)',
        'shadow-tab-open': '0 1px 2px rgb(24 74 120 / 10%), 0 4px 14px rgb(24 74 120 / 12%)',
        'menu-fill': 'var(--page-fill)',
        'menu-art': 'var(--pattern-wind)',
        'shadow-menu': '0 0 40px rgb(15 46 77 / 28%)',
      },
    },
    dark: {
      colors: {
        canvas: '#111e29',
        subtle: '#22313f',
        'ink-muted': '#a7b6c7',
        separator: '#425466',
        'control-border': '#8394a5',
        'card-border': '#425466',
        'composer-border': '#8394a5',
        header: '#193654',
        'on-header': '#f4f6f8',
        'on-header-muted': '#a7b6c7',
        'header-mark': '#f4f6f8',
        'header-ring': 'transparent',
        selection: '#293744',
        tonal: '#2c3d4d',
        'tonal-pressed': '#384b5d',
        'user-bubble': '#293744',
        'on-user-bubble': '#f4f6f8',
        'tab-open': '#3c536b',
        'on-tab-open': '#f4f6f8',
        'menu-edge': '#425466',
        'on-menu': '#f4f6f8',
        'on-menu-muted': '#a7b6c7',
        'menu-open': '#2a4560',
        'on-menu-open': '#f4f6f8',
        'on-menu-open-muted': '#a7b6c7',
        'menu-mark': '#b5d5f2',
        'menu-alert': '#ff7a9a',
        danger: '#ff7a9a',
        success: '#5cc48a',
        warning: '#f5c46b',
      },
      // Shadows are only for light surfaces: in the dark theme the borders are the edges.
      surfaces: {
        'page-fill': 'linear-gradient(180deg, #193654 0%, #152b42 22%, #111f2c 58%, #111e29 100%)',
        'header-fill': 'transparent',
        'scroll-fade': 'var(--page-fill)',
        'shadow-card': 'none',
        'shadow-bubble': 'none',
        'shadow-composer': 'none',
        'shadow-tab-open': 'none',
        'menu-fill': 'var(--page-fill)',
        'menu-art': 'var(--pattern-wind-faint)',
        'shadow-menu': 'none',
      },
    },
  },
  // A navy band with fine kite strings, and the page under it as a sheet with a gold edge.
  navy: {
    lightClock: true,
    titles: { font: 'sans', weight: 600 },
    composerRadius: 16,
    sheet: { radius: 22, edge: 1.5 },
    light: {
      colors: {
        canvas: '#f3f5f8',
        subtle: '#eef1f5',
        'ink-muted': '#4a5f75',
        separator: '#dde4eb',
        'control-border': '#7a8899',
        'card-border': '#dbe2ea',
        'composer-border': '#cfd9e3',
        header: '#102d49',
        'on-header': '#ffffff',
        'on-header-muted': '#aebfd1',
        'header-mark': '#f4b948',
        'header-ring': '#f4b94899',
        selection: '#dfe6ec',
        tonal: '#d9e1e8',
        'tonal-pressed': '#c8d3dc',
        'user-bubble': '#15324c',
        'on-user-bubble': '#ffffff',
        'tab-open': '#314a62',
        'on-tab-open': '#ffffff',
        'menu-edge': 'transparent',
        'on-menu': '#ffffff',
        'on-menu-muted': '#aebfd1',
        'menu-open': '#314a62',
        'on-menu-open': '#ffffff',
        'on-menu-open-muted': '#c6d3df',
        'menu-mark': '#f4b948',
        'menu-alert': '#ff7a9a',
        danger: '#b0234f',
        success: '#23704a',
        warning: '#8a5300',
      },
      surfaces: {
        'page-fill': 'var(--color-canvas)',
        'header-fill': 'var(--pattern-strings), var(--color-header)',
        'scroll-fade': 'none',
        'shadow-card': 'none',
        'shadow-bubble': 'none',
        'shadow-composer': '0 1px 2px rgb(21 50 76 / 5%)',
        'shadow-tab-open': 'none',
        'menu-fill': 'var(--header-fill)',
        'menu-art': 'none',
        'shadow-menu': '0 0 40px rgb(15 46 77 / 28%)',
      },
    },
    dark: {
      colors: {
        canvas: '#111e29',
        subtle: '#22313f',
        'ink-muted': '#a7b6c7',
        separator: '#425466',
        'control-border': '#8394a5',
        'card-border': '#425466',
        'composer-border': '#8394a5',
        header: '#15324c',
        'on-header': '#f4f6f8',
        'on-header-muted': '#a7b6c7',
        'header-mark': '#f4b948',
        'header-ring': '#f4b94899',
        selection: '#293744',
        tonal: '#2c3d4d',
        'tonal-pressed': '#384b5d',
        'user-bubble': '#21476b',
        'on-user-bubble': '#f4f6f8',
        'tab-open': '#364f65',
        'on-tab-open': '#f4f6f8',
        'menu-edge': 'transparent',
        'on-menu': '#f4f6f8',
        'on-menu-muted': '#a7b6c7',
        'menu-open': '#364f65',
        'on-menu-open': '#f4f6f8',
        'on-menu-open-muted': '#c6d3df',
        'menu-mark': '#f4b948',
        'menu-alert': '#ff7a9a',
        danger: '#ff7a9a',
        success: '#5cc48a',
        warning: '#f5c46b',
      },
      surfaces: {
        'page-fill': 'var(--color-canvas)',
        'header-fill': 'var(--pattern-strings), var(--color-header)',
        'scroll-fade': 'none',
        'shadow-card': 'none',
        'shadow-bubble': 'none',
        'shadow-composer': 'none',
        'shadow-tab-open': 'none',
        'menu-fill': 'var(--header-fill)',
        'menu-art': 'none',
        'shadow-menu': 'none',
      },
    },
  },
  // The page starts in saffron, with navy for what the person does.
  saffron: {
    lightClock: false,
    titles: { font: 'display', weight: 700 },
    composerRadius: 16,
    sheet: { radius: 0, edge: 0 },
    light: {
      colors: {
        canvas: '#f5f3ee',
        subtle: '#efece5',
        'ink-muted': '#4a5f75',
        separator: '#e2ddd2',
        'control-border': '#7a8899',
        'card-border': '#e4dfd4',
        'composer-border': '#dcd6c9',
        header: '#f4b948',
        'on-header': '#15324c',
        'on-header-muted': '#3d4a4b',
        'header-mark': '#15324c',
        'header-ring': 'transparent',
        selection: '#fbe9c2',
        tonal: '#ebe7dd',
        'tonal-pressed': '#ded9cc',
        'user-bubble': '#15324c',
        'on-user-bubble': '#ffffff',
        'tab-open': '#15324c',
        'on-tab-open': '#ffffff',
        'menu-edge': '#e2ddd2',
        'on-menu': '#15324c',
        'on-menu-muted': '#4a5f75',
        'menu-open': '#f4b948',
        'on-menu-open': '#15324c',
        'on-menu-open-muted': '#3d4a4b',
        'menu-mark': '#15324c',
        'menu-alert': '#b0234f',
        danger: '#b0234f',
        success: '#23704a',
        warning: '#8a5300',
      },
      surfaces: {
        'page-fill': 'var(--color-canvas)',
        'header-fill': 'var(--color-header)',
        'scroll-fade': 'none',
        'shadow-card': 'none',
        'shadow-bubble': 'none',
        'shadow-composer': 'none',
        'shadow-tab-open': 'none',
        'menu-fill': 'var(--page-fill)',
        'menu-art': 'none',
        'shadow-menu': '0 0 40px rgb(15 46 77 / 28%)',
      },
      // The main button is navy: saffron is for where you are.
      primary: {
        rest: { fill: 'ink', ink: 'panel', border: 'ink' },
        hover: {
          fill: { mix: ['ink', 'panel'], percent: 90 },
          ink: 'panel',
          border: { mix: ['ink', 'panel'], percent: 90 },
        },
        pressed: {
          fill: { mix: ['ink', 'panel'], percent: 80 },
          ink: 'panel',
          border: { mix: ['ink', 'panel'], percent: 80 },
        },
      },
    },
    dark: {
      colors: {
        canvas: '#111e29',
        subtle: '#22313f',
        'ink-muted': '#a7b6c7',
        separator: '#425466',
        'control-border': '#8394a5',
        'card-border': '#425466',
        'composer-border': '#8394a5',
        header: '#1b2936',
        'on-header': '#f4f6f8',
        'on-header-muted': '#a7b6c7',
        'header-mark': '#f4b948',
        'header-ring': 'transparent',
        selection: '#3d3319',
        tonal: '#2c3d4d',
        'tonal-pressed': '#384b5d',
        'user-bubble': '#f4b948',
        'on-user-bubble': '#132d42',
        'tab-open': '#f4b948',
        'on-tab-open': '#132d42',
        'menu-edge': '#425466',
        'on-menu': '#f4f6f8',
        'on-menu-muted': '#a7b6c7',
        'menu-open': '#3d3319',
        'on-menu-open': '#f4f6f8',
        'on-menu-open-muted': '#a7b6c7',
        'menu-mark': '#b5d5f2',
        'menu-alert': '#ff7a9a',
        danger: '#ff7a9a',
        success: '#5cc48a',
        warning: '#f5c46b',
      },
      surfaces: {
        'page-fill': 'var(--color-canvas)',
        'header-fill': 'var(--color-header)',
        'scroll-fade': 'none',
        'shadow-card': 'none',
        'shadow-bubble': 'none',
        'shadow-composer': 'none',
        'shadow-tab-open': 'none',
        'menu-fill': 'var(--page-fill)',
        'menu-art': 'none',
        'shadow-menu': 'none',
      },
    },
  },
};

export const lookColors = (look: Look, theme: Theme): Record<ColorRole, string> => ({
  ...sharedColors[theme],
  ...looks[look][theme].colors,
});

// The default look's, for what has only one look: the phone app's own screens, its first picture and the widgets.
export const colors: Record<Theme, Record<ColorRole, string>> = {
  light: lookColors(defaultLook, 'light'),
  dark: lookColors(defaultLook, 'dark'),
};

export const fonts = {
  // Screens, controls and page titles.
  sans: {
    family: 'Rethink Sans',
    // The letters that Rethink Sans and Gabarito lack.
    arabic: 'IBM Plex Sans Arabic',
    fallback: 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif',
  },
  // The brand kit's, and the titles of a look that asks for it.
  display: { family: 'Gabarito', arabic: 'IBM Plex Sans Arabic', fallback: 'system-ui, "Noto Sans", sans-serif' },
} as const;

// Sizes and line heights in CSS px on the web and logical units on native. Honor browser zoom and native text scaling.
// The weight of the two titles comes from the look.
export const text = {
  'page-title': { size: 28, lineHeight: 34 },
  'section-title': { size: 18, lineHeight: 24 },
  // The top heading inside a chat reply: above `section-title`, well under `page-title`.
  'reply-title': { size: 20, lineHeight: 26 },
  // The name of the space above its chats in the side menu, in the display font.
  'menu-title': { size: 28, lineHeight: 34, weight: 700 },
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
  // Fully round, however high the element is.
  pill: 999,
} as const;

// Pictures from the web in a chat reply.
export const picture = {
  // The most a picture is high: a taller one is shown whole, narrower.
  height: 320,
} as const;

export const control = {
  // Minimum visual height of a web or desktop control for a mouse.
  height: 40,
  // Visual height of a small button: an optional action under a line of the chat. Its tap area is still `touch-target`.
  'small-height': 32,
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
