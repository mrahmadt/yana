// The app icon: the master kite on deep sky, simplified at small sizes.
import { masterKite } from './kite.mjs';
import { CORE } from './palette.mjs';
import { fmt, svgDocument } from './svg.mjs';

export const detailFor = (size) => (size <= 16 ? 'micro' : size < 32 ? 'small' : 'full');

const CANVAS = 1024;

// Where the kite may sit, as a centred square box in canvas units, and what lies behind it. With its tail the kite is
// taller, so the full drawing gets a larger box and its diamond stays nearly as large as the tailless one.
const KINDS = {
  rounded: { tile: { x: 0, y: 0, size: CANVAS, radius: 225 }, box: { full: 0.84, small: 0.72 } },
  macos: { tile: { x: 100, y: 100, size: 824, radius: 185 }, box: { full: 0.7, small: 0.6 } },
  'full-bleed': { tile: { x: 0, y: 0, size: CANVAS, radius: 0 }, box: { full: 0.8, small: 0.68 } },
  // The kite's box keeps every corner inside the central 80% circle.
  maskable: { tile: { x: 0, y: 0, size: CANVAS, radius: 0 }, box: { full: 0.66, small: 0.8 / Math.SQRT2 } },
  // Android's safe zone is the central 264 of 432; the tail stays off so nothing reaches past it.
  'android-foreground': { box: { small: 0.6 }, detail: 'small' },
  'android-background': { tile: { x: 0, y: 0, size: CANVAS, radius: 0 } },
  'android-monochrome': { box: { small: 0.6 }, detail: 'small', variant: 'mono-white' },
  // Android's status bar and notifications read only the shape, 24 dp large, from a square picture. The spars stay on:
  // without them the shape alone does not look like a kite there.
  'android-notification': { box: { small: 0.92 }, detail: 'small', variant: 'mono-white' },
  // Browser tabs: the micro kite alone on transparency. A dark tile reads as too dark on a dark tab bar, and Safari
  // then puts a white plate behind it.
  favicon: { box: { small: 1 }, detail: 'micro' },
  // The macOS menu bar: the micro kite in one colour on transparency. macOS reads only its shape (a template image)
  // and colours it for a light or dark menu bar.
  'tray-template': { box: { small: 1 }, detail: 'micro', variant: 'mono-black' },
};

export function appIconSvg({ kind, size, detail }) {
  const spec = KINDS[kind];
  if (!spec) throw new Error(`unknown icon kind: ${kind}`);
  const parts = [];
  if (spec.tile) {
    const { x, y, size: s, radius } = spec.tile;
    parts.push(`<rect x="${x}" y="${y}" width="${s}" height="${s}" rx="${radius}" fill="${CORE.deepSky}"/>`);
  }
  if (spec.box) {
    const level = spec.detail ?? detail ?? detailFor(size);
    const kite = masterKite({ variant: spec.variant ?? 'color-dark', detail: level });
    const room = CANVAS * (level === 'full' ? spec.box.full : spec.box.small);
    const scale = Math.min(room / kite.width, room / kite.height);
    const x = (CANVAS - kite.width * scale) / 2;
    const y = (CANVAS - kite.height * scale) / 2;
    parts.push(`<g transform="translate(${fmt(x)} ${fmt(y)}) scale(${fmt(scale)})">${kite.body}</g>`);
  }
  return svgDocument({ width: CANVAS, height: CANVAS, title: `Yana app icon (${kind})`, body: parts.join('') }).replace(
    `width="${CANVAS}" height="${CANVAS}"`,
    `width="${size}" height="${size}"`,
  );
}

const MAC_SET = [
  ['icon_16x16.png', 16],
  ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32],
  ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128],
  ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256],
  ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512],
  ['icon_512x512@2x.png', 1024],
];

const spec = (file, kind, size, extra = {}) => ({ file, kind, size, detail: detailFor(size), ...extra });

export const OPAQUE_KINDS = ['full-bleed', 'maskable', 'android-background'];

export const ICON_SPECS = [
  spec('web/favicon.svg', 'favicon', 16, { detail: 'micro' }),
  ...[16, 32, 48].map((size) => spec('web/favicon.ico', 'favicon', size, { detail: 'micro' })),
  spec('web/apple-touch-icon.png', 'full-bleed', 180),
  spec('web/icon-192.png', 'rounded', 192),
  spec('web/icon-512.png', 'rounded', 512),
  spec('web/icon-maskable-512.png', 'maskable', 512),
  ...[16, 24, 32, 48, 64, 128, 256].map((size) => spec('windows/yana.ico', 'rounded', size)),
  spec('macos/yana-1024.png', 'macos', 1024),
  ...MAC_SET.map(([member, size]) => spec('macos/yana.icns', 'macos', size, { member })),
  spec('android/ic_launcher_foreground.png', 'android-foreground', 432),
  spec('android/ic_launcher_background.png', 'android-background', 432),
  spec('android/ic_launcher_monochrome.png', 'android-monochrome', 432),
  spec('android/ic_notification.png', 'android-notification', 96),
  spec('android/play-store-512.png', 'full-bleed', 512),
  spec('ios/AppIcon-1024.png', 'full-bleed', 1024),
  // Yana Desktop's icon in the menu bar (macOS, at 1× and 2×) and in the system tray (Windows and Linux).
  spec('desktop/trayTemplate.png', 'tray-template', 16, { detail: 'micro' }),
  spec('desktop/trayTemplate@2x.png', 'tray-template', 32, { detail: 'micro' }),
  spec('desktop/tray.png', 'favicon', 32, { detail: 'micro' }),
];
