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
  // The logos of Apple and Android, from Simple Icons (CC0). They are trademarks of Apple and Google.
  ios: '<path fill="currentColor" stroke="none" d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"/>',
  android:
    '<path fill="currentColor" stroke="none" d="M18.4395 5.5586c-.675 1.1664-1.352 2.3318-2.0274 3.498-.0366-.0155-.0742-.0286-.1113-.043-1.8249-.6957-3.484-.8-4.42-.787-1.8551.0185-3.3544.4643-4.2597.8203-.084-.1494-1.7526-3.021-2.0215-3.4864a1.1451 1.1451 0 0 0-.1406-.1914c-.3312-.364-.9054-.4859-1.379-.203-.475.282-.7136.9361-.3886 1.5019 1.9466 3.3696-.0966-.2158 1.9473 3.3593.0172.031-.4946.2642-1.3926 1.0177C2.8987 12.176.452 14.772 0 18.9902h24c-.119-1.1108-.3686-2.099-.7461-3.0683-.7438-1.9118-1.8435-3.2928-2.7402-4.1836a12.1048 12.1048 0 0 0-2.1309-1.6875c.6594-1.122 1.312-2.2559 1.9649-3.3848.2077-.3615.1886-.7956-.0079-1.1191a1.1001 1.1001 0 0 0-.8515-.5332c-.5225-.0536-.9392.3128-1.0488.5449zm-.0391 8.461c.3944.5926.324 1.3306-.1563 1.6503-.4799.3197-1.188.0985-1.582-.4941-.3944-.5927-.324-1.3307.1563-1.6504.4727-.315 1.1812-.1086 1.582.4941zM7.207 13.5273c.4803.3197.5506 1.0577.1563 1.6504-.394.5926-1.1038.8138-1.584.4941-.48-.3197-.5503-1.0577-.1563-1.6504.4008-.6021 1.1087-.8106 1.584-.4941z"/>',
};
const BUTTONS = [
  { name: 'server', width: 600, icon: 'server', title: 'Install the server', note: 'Show the command', main: true },
  { name: 'desktop', width: 480, icon: 'monitor', title: 'Yana Desktop', note: 'For Mac and Windows', app: true },
  { name: 'ios', width: 480, icon: 'ios', title: 'iOS', note: 'Coming soon for', app: true },
  { name: 'android', width: 480, icon: 'android', title: 'Android', note: 'Coming soon for', app: true },
];
export const README_BUTTONS = BUTTONS.flatMap(({ name, width, icon, title, note, main, app }) =>
  ['light', 'dark'].map((mode) => {
    const onSaffron = { background: CORE.saffron, color: CORE.deepSky, quiet: CORE.deepSky };
    const plain = {
      light: { background: CORE.deepSky, color: CORE.cloud, quiet: CORE.saffron },
      dark: { background: CORE.cloud, color: CORE.deepSky, quiet: SAFFRON_STRONG },
    };
    const look = main ? onSaffron : plain[mode];
    const height = 128;
    // An app's button reads like that of a store: a small line, then the name in large letters.
    const size = app ? 72 : 56;
    const big = `<p style="font-size:${app ? 42 : 34}px;line-height:${app ? 46 : 42}px;font-weight:700">${title}</p>`;
    const small = `<p style="font-size:${app ? 24 : 26}px;line-height:${app ? 30 : 34}px;font-weight:600;color:${look.quiet}">${note}</p>`;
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
<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[icon]}</svg>
<div>${app ? small + big : big + small}</div></div>`,
        }),
    };
  }),
);
