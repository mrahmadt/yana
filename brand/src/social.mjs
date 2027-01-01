// Social images, banners and a title slide, as HTML pages the build renders to PNG.
import { appIconSvg } from './app-icon.mjs';
import { masterKite } from './kite.mjs';
import { lockup } from './lockups.mjs';
import { CORE, INTERFACE, SAFFRON_STRONG } from './palette.mjs';
import { svgDocument } from './svg.mjs';

export const LINES = {
  brand: 'You hold the string.',
  long: 'It flies on its own. You hold the string.',
  descriptor: 'Assistants that do real work, and ask before anything big.',
  vision: 'Your assistant, not your second job.',
};

const img = (svg, style) =>
  `<img alt="" style="${style}" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}">`;
const logo = (variant, style) => img(lockup({ layout: 'horizontal', variant }), style);

function page({ fontCss, width, height, background, color, body }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
${fontCss}
html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden;background:${background};color:${color};font-family:"Rethink Sans",system-ui,sans-serif}
h1,p{margin:0}.display{font-family:Gabarito,system-ui,sans-serif;font-weight:800;letter-spacing:-0.02em}
.fill{box-sizing:border-box;width:100%;height:100%;display:flex}
</style></head><body>${body}</body></html>`;
}

const social = (name, width, height, build) => ({
  name,
  width,
  height,
  html: (fontCss) => page({ fontCss, width, height, ...build() }),
});

function kiteSvg() {
  const kite = masterKite({ variant: 'color-dark', detail: 'full' });
  return svgDocument({ width: kite.width, height: kite.height, title: 'Yana kite', body: kite.body });
}

export const SOCIAL = [
  social('og-image', 1200, 630, () => ({
    background: CORE.cloud,
    color: INTERFACE.light.ink,
    body: `<div class="fill" style="flex-direction:column;justify-content:space-between;padding:72px 80px">
${logo('color-light', 'height:76px;align-self:flex-start')}
<div><h1 class="display" style="font-size:66px;line-height:1.05;max-width:960px">${LINES.long}</h1>
<p style="font-size:30px;margin-top:22px;color:${INTERFACE.light['ink-muted']}">${LINES.descriptor}</p></div></div>`,
  })),
  social('readme-banner-light', 1280, 320, () => ({
    background: CORE.cloud,
    color: INTERFACE.light.ink,
    body: `<div class="fill" style="align-items:center;gap:56px;padding:0 80px">${logo('color-light', 'height:92px')}
<p style="font-size:30px;font-weight:500;max-width:520px;color:${INTERFACE.light['ink-muted']}">${LINES.descriptor}</p></div>`,
  })),
  social('readme-banner-dark', 1280, 320, () => ({
    background: INTERFACE.dark.canvas,
    color: INTERFACE.dark.ink,
    body: `<div class="fill" style="align-items:center;gap:56px;padding:0 80px">${logo('color-dark', 'height:92px')}
<p style="font-size:30px;font-weight:500;max-width:520px;color:${INTERFACE.dark['ink-muted']}">${LINES.descriptor}</p></div>`,
  })),
  social('social-preview', 1280, 640, () => ({
    background: CORE.deepSky,
    color: CORE.cloud,
    body: `<div class="fill" style="flex-direction:column;align-items:center;justify-content:center;gap:44px">
${logo('color-dark', 'height:128px')}<h1 class="display" style="font-size:60px">${LINES.brand}</h1></div>`,
  })),
  social('docs-header', 1600, 400, () => ({
    background: CORE.cloud,
    color: INTERFACE.light.ink,
    body: `<div class="fill" style="align-items:center;gap:48px;padding:0 96px">${logo('color-light', 'height:92px')}
<div style="width:2px;height:120px;background:${INTERFACE.light.separator}"></div><h1 class="display" style="font-size:64px;font-weight:700">Documentation</h1></div>`,
  })),
  social('slide-title', 1920, 1080, () => ({
    background: CORE.deepSky,
    color: CORE.cloud,
    body: `<div class="fill" style="align-items:center;gap:120px;padding:0 180px">${img(kiteSvg(), 'height:560px')}
<div><h1 class="display" style="font-size:128px;line-height:1">Yana Assistants</h1>
<p style="font-size:46px;margin-top:36px;color:${INTERFACE.dark['ink-muted']}">${LINES.long}</p></div></div>`,
  })),
  social('avatar', 400, 400, () => ({
    background: CORE.deepSky,
    color: CORE.cloud,
    body: img(appIconSvg({ kind: 'full-bleed', size: 400 }), 'display:block;width:400px;height:400px'),
  })),
];

// The README's buttons, drawn at twice the size they are shown at. Each has a light and a dark version, also because
// GitHub turns a picture with only one into a link to itself, and the server's button then would not open its command.
const ICONS = {
  server:
    '<rect x="3.5" y="4" width="17" height="7" rx="2"/><rect x="3.5" y="13" width="17" height="7" rx="2"/><path stroke-width="3" d="M7.5 7.5h.01M7.5 16.5h.01"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8"/>',
  phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M11 18h2"/>',
};
const BUTTONS = [
  { name: 'server', width: 600, icon: 'server', title: 'Install the server', note: 'Show the command', main: true },
  { name: 'desktop', width: 480, icon: 'monitor', title: 'Yana Desktop', note: 'For Mac and Windows' },
  { name: 'ios', width: 480, icon: 'phone', title: 'Yana for iOS', note: 'Coming soon' },
  { name: 'android', width: 480, icon: 'phone', title: 'Yana for Android', note: 'Coming soon' },
];
export const README_BUTTONS = BUTTONS.flatMap(({ name, width, icon, title, note, main }) =>
  ['light', 'dark'].map((mode) => {
    const onSaffron = { background: CORE.saffron, color: CORE.deepSky, quiet: CORE.deepSky };
    const plain = {
      light: { background: CORE.deepSky, color: CORE.cloud, quiet: CORE.saffron },
      dark: { background: CORE.cloud, color: CORE.deepSky, quiet: SAFFRON_STRONG },
    };
    const look = main ? onSaffron : plain[mode];
    const height = 128;
    return {
      name: `readme-button-${name}-${mode}`,
      width,
      height,
      html: (fontCss) =>
        page({
          fontCss,
          width,
          height,
          background: 'transparent',
          color: look.color,
          body: `<div class="fill" style="align-items:center;justify-content:center;gap:24px;border-radius:32px;background:${look.background}">
<svg viewBox="0 0 24 24" width="56" height="56" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[icon]}</svg>
<div><p style="font-size:34px;line-height:42px;font-weight:700">${title}</p><p style="font-size:26px;line-height:34px;font-weight:600;color:${look.quiet}">${note}</p></div></div>`,
        }),
    };
  }),
);
