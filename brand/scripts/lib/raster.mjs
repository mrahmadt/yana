// Renders SVG and HTML to PNG and PDF with Playwright's Chromium.
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../package.json', import.meta.url));

const frame = (inner, width, height, background) =>
  `<!doctype html><html><head><style>html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden;background:${
    background ?? 'transparent'
  }}img{display:block;width:${width}px;height:${height}px}</style></head><body>${inner}</body></html>`;

export async function createRasterizer() {
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const context = await browser.newContext({ deviceScaleFactor: 1 });

  async function open(html, { width = 1280, height = 800, reducedMotion, colorScheme } = {}) {
    const page = await context.newPage();
    await page.setViewportSize({ width, height });
    if (reducedMotion || colorScheme) await page.emulateMedia({ reducedMotion, colorScheme });
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    return page;
  }

  async function shoot(html, width, height, transparent) {
    const page = await open(html, { width, height });
    try {
      return await page.screenshot({ type: 'png', omitBackground: transparent, clip: { x: 0, y: 0, width, height } });
    } finally {
      await page.close();
    }
  }

  return {
    svgToPng(svg, width, height, { background } = {}) {
      const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
      return shoot(frame(`<img alt="" src="${src}">`, width, height, background), width, height, !background);
    },
    htmlToPng(html, width, height, { transparent = false } = {}) {
      return shoot(html, width, height, transparent);
    },
    async htmlToPdf(html, outFile) {
      const page = await open(html, { reducedMotion: 'reduce' });
      try {
        await page.emulateMedia({ media: 'print', reducedMotion: 'reduce' });
        await page.pdf({ path: outFile, format: 'A4', landscape: true, printBackground: true });
      } finally {
        await page.close();
      }
    },
    page(html, options) {
      return open(html, options);
    },
    close() {
      return browser.close();
    },
  };
}
