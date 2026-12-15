// Social images, banners and a title slide, as HTML pages the build renders to PNG.
import { appIconSvg } from './app-icon.mjs';
import { masterKite } from './kite.mjs';
import { lockup } from './lockups.mjs';
import { CORE, INTERFACE } from './palette.mjs';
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
${logo('color-light', 'height:96px;align-self:flex-start')}
<div><h1 class="display" style="font-size:66px;line-height:1.05;max-width:960px">${LINES.long}</h1>
<p style="font-size:30px;margin-top:22px;color:${INTERFACE.light['ink-muted']}">${LINES.descriptor}</p></div></div>`,
  })),
  social('readme-banner-light', 1280, 320, () => ({
    background: CORE.cloud,
    color: INTERFACE.light.ink,
    body: `<div class="fill" style="align-items:center;gap:56px;padding:0 80px">${logo('color-light', 'height:120px')}
<p style="font-size:30px;font-weight:500;max-width:520px;color:${INTERFACE.light['ink-muted']}">${LINES.descriptor}</p></div>`,
  })),
  social('readme-banner-dark', 1280, 320, () => ({
    background: INTERFACE.dark.canvas,
    color: INTERFACE.dark.ink,
    body: `<div class="fill" style="align-items:center;gap:56px;padding:0 80px">${logo('color-dark', 'height:120px')}
<p style="font-size:30px;font-weight:500;max-width:520px;color:${INTERFACE.dark['ink-muted']}">${LINES.descriptor}</p></div>`,
  })),
  social('social-preview', 1280, 640, () => ({
    background: CORE.deepSky,
    color: CORE.cloud,
    body: `<div class="fill" style="flex-direction:column;align-items:center;justify-content:center;gap:44px">
${logo('color-dark', 'height:170px')}<h1 class="display" style="font-size:60px">${LINES.brand}</h1></div>`,
  })),
  social('docs-header', 1600, 400, () => ({
    background: CORE.cloud,
    color: INTERFACE.light.ink,
    body: `<div class="fill" style="align-items:center;gap:48px;padding:0 96px">${logo('color-light', 'height:120px')}
<div style="width:2px;height:120px;background:${INTERFACE.light.separator}"></div><h1 class="display" style="font-size:64px;font-weight:700">Documentation</h1></div>`,
  })),
  social('slide-title', 1920, 1080, () => ({
    background: CORE.deepSky,
    color: CORE.cloud,
    body: `<div class="fill" style="align-items:center;gap:120px;padding:0 180px">${img(kiteSvg(), 'height:700px')}
<div><h1 class="display" style="font-size:128px;line-height:1">Yana Assistants</h1>
<p style="font-size:46px;margin-top:36px;color:${INTERFACE.dark['ink-muted']}">${LINES.long}</p></div></div>`,
  })),
  social('avatar', 400, 400, () => ({
    background: CORE.deepSky,
    color: CORE.cloud,
    body: img(appIconSvg({ kind: 'full-bleed', size: 400 }), 'display:block;width:400px;height:400px'),
  })),
];
