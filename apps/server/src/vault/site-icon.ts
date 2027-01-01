import { iconLinks } from '@app/search';
import sharp from 'sharp';

// The icon of a website, as a small PNG.

// Three times the largest size it is shown at, rounded up.
const SIDE = 96;
// An icon smaller than this looks poor where it is shown, so an outside service may have a better one.
const GOOD = 48;
const LEAST = 16;
const MAX_PIXELS = 16_000_000;
const MAX_DECLARED = 6;
const FORMATS = ['png', 'jpeg', 'webp', 'gif', 'svg', 'heif'];

// Reads a public address: where it ended and what it holds. It throws when there is nothing to read.
export type Read = (url: string) => Promise<{ url: string; bytes: Buffer }>;
type Icon = { png: Buffer; side: number };

// The icon of a host, or null. A host without one, as an API's often is, gets that of the site above it: api.example.com
// that of example.com. `outside`: whether Google's icon service may be asked; it gets the host's name only.
export async function findIcon(host: string, read: Read, outside: boolean): Promise<Buffer | null> {
  for (const site of sitesOf(host)) {
    const own = await ownIcon(site, read);
    if (own && own.side >= GOOD) return own.png;
    const other = outside ? await iconAt(googleIcon(site), read) : null;
    const best = other && other.side > (own?.side ?? 0) ? other : own;
    if (best) return best.png;
  }
  return null;
}

export const googleIcon = (site: string) =>
  `https://t1.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://${site}&size=128`;

// The host, then the sites above it, but not an ending that many sites share, as com.sa.
export function sitesOf(host: string): string[] {
  const sites = [host];
  if (/^[\d.]+$|:/.test(host)) return sites;
  for (let rest = host.split('.').slice(1); rest.length >= 2; rest = rest.slice(1)) {
    const site = rest.join('.');
    if (/^(com?|net|org|gov|edu|ac)\.[a-z]{2}$/.test(site)) break;
    sites.push(site);
  }
  return sites;
}

// The best of the icons that the site itself gives: those its page and its web app manifest name, and the one for home
// screens. /favicon.ico only without these: it can be a leftover of the software that the site is made with.
async function ownIcon(site: string, read: Read): Promise<Icon | null> {
  const page = await read(`https://${site}/`).catch(() => null);
  const named = page ? iconLinks(page.bytes.toString('utf8'), page.url) : { icons: [], manifest: null };
  const origin = page ? new URL(page.url).origin : `https://${site}`;
  const addresses = new Set([
    ...named.icons.slice(0, MAX_DECLARED),
    ...(named.manifest ? await manifestIcons(named.manifest, read) : []),
    `${origin}/apple-touch-icon.png`,
  ]);
  const found = await Promise.all([...addresses].map((address) => iconAt(address, read)));
  // Above the size that is kept, the first one: what the page names comes first.
  const best = found.reduce(
    (kept, icon) => (icon && Math.min(icon.side, SIDE) > (kept?.side ?? 0) ? icon : kept),
    null,
  );
  return best ?? iconAt(`${origin}/favicon.ico`, read);
}

async function manifestIcons(address: string, read: Read): Promise<string[]> {
  try {
    const { url, bytes } = await read(address);
    const { icons } = JSON.parse(bytes.toString('utf8')) as { icons: { src: string; purpose?: string }[] };
    return icons
      .filter((icon) => !icon.purpose || icon.purpose.includes('any'))
      .flatMap((icon) => URL.parse(icon.src, url)?.href ?? [])
      .slice(0, MAX_DECLARED);
  } catch {
    return [];
  }
}

const iconAt = (address: string, read: Read): Promise<Icon | null> =>
  read(address)
    .then(({ bytes }) => iconOf(bytes))
    .catch(() => null);

// The picture as the icon that is kept, and the side it came with; null for one that is no icon: too small, far from
// square, or empty. It throws for what is no picture.
export async function iconOf(bytes: Buffer): Promise<Icon | null> {
  const input = bytes.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0])) ? await pngOfIco(bytes) : bytes;
  const picture = () => sharp(input, { limitInputPixels: MAX_PIXELS });
  const { format, width, height } = await picture().metadata();
  if (!FORMATS.includes(format)) return null;
  const side = format === 'svg' ? SIDE : Math.min(width, height);
  if (side < LEAST || Math.max(width, height) > 2 * Math.min(width, height)) return null;
  const png = await picture()
    .resize({ width: SIDE, height: SIDE, fit: 'inside', withoutEnlargement: format !== 'svg' })
    .ensureAlpha()
    .png()
    .toBuffer();
  const { channels } = await sharp(png).stats();
  return channels[3]?.max === 0 ? null : { png, side };
}

// sharp does not read the .ico format; the library that draws a PDF's first page does.
async function pngOfIco(bytes: Buffer): Promise<Buffer> {
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const image = await loadImage(bytes);
  const canvas = createCanvas(image.width, image.height);
  canvas.getContext('2d').drawImage(image, 0, 0);
  return canvas.toBuffer('image/png');
}
