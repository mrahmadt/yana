import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { findIcon, googleIcon, iconOf, type Read, sitesOf } from './site-icon';

const picture = (side: number, color = '#ff0000', height = side) =>
  sharp({ create: { width: side, height, channels: 4, background: color } })
    .png()
    .toBuffer();
const html = (head: string) => Buffer.from(`<!doctype html><html><head>${head}</head><body></body></html>`);

// A web of its own: every other address fails, as a 404 does. `asked`: the addresses that were read.
function web(pages: Record<string, Buffer>) {
  const asked: string[] = [];
  const read: Read = async (url) => {
    asked.push(url);
    const bytes = pages[url];
    if (!bytes) throw new Error('404');
    return { url, bytes };
  };
  return { asked, read };
}
const colorOf = async (png: Buffer | null) =>
  png && (await sharp(png).stats()).channels.slice(0, 3).map((channel) => Math.round(channel.mean));

describe('the icon of a website', () => {
  it('takes the largest that the page and its manifest name, and /favicon.ico only without them', async () => {
    const { read, asked } = web({
      'https://shop.test/': html(
        '<link rel="shortcut icon" href="/small.png"><link rel="manifest" href="/app/site.json"><link rel="mask-icon" href="/mask.svg">',
      ),
      'https://shop.test/small.png': await picture(32, '#00ff00'),
      'https://shop.test/app/site.json': Buffer.from('{"icons":[{"src":"big.png"}]}'),
      'https://shop.test/app/big.png': await picture(192, '#0000ff'),
      'https://shop.test/favicon.ico': await picture(256),
    });
    const png = await findIcon('shop.test', read, true);
    expect(await colorOf(png)).toEqual([0, 0, 255]);
    expect((await sharp(png ?? undefined).metadata()).width).toBe(96);
    expect(asked).not.toContain('https://shop.test/mask.svg');
    expect(asked).not.toContain('https://shop.test/favicon.ico');
    expect(asked).not.toContain(googleIcon('shop.test'));
  });

  it('asks the outside service for a missing or small one, keeps the better, and never asks when it is off', async () => {
    const pages: Record<string, Buffer> = {
      'https://shop.test/favicon.ico': await picture(16, '#00ff00'),
      [googleIcon('shop.test')]: await picture(128, '#0000ff'),
    };
    expect(await colorOf(await findIcon('shop.test', web(pages).read, true))).toEqual([0, 0, 255]);
    const off = web(pages);
    expect(await colorOf(await findIcon('shop.test', off.read, false))).toEqual([0, 255, 0]);
    expect(off.asked.filter((url) => url.includes('gstatic'))).toEqual([]);
    const smaller: Record<string, Buffer> = { ...pages, 'https://shop.test/favicon.ico': await picture(32, '#00ff00') };
    smaller[googleIcon('shop.test')] = await picture(16, '#0000ff');
    expect(await colorOf(await findIcon('shop.test', web(smaller).read, true))).toEqual([0, 255, 0]);
  });

  it("gives an API's host the icon of the site above it", async () => {
    const { read } = web({ 'https://example.com/apple-touch-icon.png': await picture(180) });
    expect(await colorOf(await findIcon('api.example.com', read, true))).toEqual([255, 0, 0]);
    expect(sitesOf('api.eu.example.com')).toEqual(['api.eu.example.com', 'eu.example.com', 'example.com']);
    expect(sitesOf('www.shop.com.sa')).toEqual(['www.shop.com.sa', 'shop.com.sa']);
    expect(sitesOf('8.8.8.8')).toEqual(['8.8.8.8']);
  });

  it('draws an SVG, and refuses what is no icon', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><path fill="red" d="M0 0h10v10H0z"/></svg>';
    expect((await sharp((await iconOf(Buffer.from(svg)))?.png).metadata()).width).toBe(96);
    expect(await iconOf(await picture(1))).toBeNull();
    expect(await iconOf(await picture(200, '#ff0000', 50))).toBeNull();
    expect(await iconOf(await picture(64, '#00000000'))).toBeNull();
    expect(await findIcon('none.test', web({ 'https://none.test/favicon.ico': html('') }).read, true)).toBeNull();
  });

  it('reads an .ico file', async () => {
    const png = await picture(48);
    const head = Buffer.alloc(22);
    head.writeUInt16LE(1, 2);
    head.writeUInt16LE(1, 4);
    head.set([48, 48, 0, 0, 1, 0, 32, 0], 6);
    head.writeUInt32LE(png.length, 14);
    head.writeUInt32LE(22, 18);
    const icon = await iconOf(Buffer.concat([head, png]));
    expect(icon?.side).toBe(48);
    expect(await colorOf(icon?.png ?? null)).toEqual([255, 0, 0]);
  });
});
