import { lookup as dnsLookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { USER_AGENT } from './http';

// A picture of a page: its address, as the page gave it and resolved, and its description (may be empty).
export type PagePicture = { url: string; alt: string };
// What reading a page gives: the address it ended at (after redirects), its title, its text and its first pictures
// (the page's preview picture, then the article's), always from the page's start.
export type Page = { url: string; title: string; text: string; pictures: PagePicture[] };

// Why a page could not be read, as a short sentence for the model and a kind for the page's line.
export class PageError extends Error {
  constructor(
    readonly kind: 'address' | 'blocked' | 'timeout' | 'too-large' | 'status' | 'type' | 'network',
    message: string,
    // The site's answer, for the kind `status`.
    readonly status?: number,
  ) {
    super(message);
    this.name = 'PageError';
  }
}

export type ReadOptions = {
  signal?: AbortSignal;
  // For tests only: addresses that the guard lets through although they are not public, as a fake web on 127.0.0.1.
  allowAddress?: (address: string) => boolean;
  timeoutMs?: number;
};

const MAX_URL = 2048;
const TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 5;
// On the wire, after decoding, and the HTML that is parsed.
const MAX_WIRE_BYTES = 5 * 1024 * 1024;
const MAX_DECODED_BYTES = 10 * 1024 * 1024;
const MAX_HTML_CHARS = 2 * 1024 * 1024;
const ACCEPT = 'text/html,application/xhtml+xml,text/plain,text/markdown,application/json;q=0.9,*/*;q=0.1';
const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);
const TEXT_TYPES = new Set(['text/plain', 'text/markdown', 'text/x-markdown', 'application/json']);

// The addresses a page may never be read from: this server, the person's own network, and what no public site has.
const BLOCKED = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  BLOCKED.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
  ['2001:db8::', 32],
  ['100::', 64],
] as const)
  BLOCKED.addSubnet(network, prefix, 'ipv6');

// The IPv4 address inside an IPv6 one that carries it (IPv4-mapped, IPv4-compatible, NAT64, 6to4), or null.
function embeddedIpv4(address: string): string | null {
  const lower = address.toLowerCase();
  const dotted = /^(?:::ffff:|::|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (dotted?.[1]) return dotted[1];
  const groups = expandIpv6(lower);
  if (!groups) return null;
  const asIpv4 = (high: number, low: number) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  const zero = (from: number, to: number) => groups.slice(from, to).every((group) => group === 0);
  // ::ffff:a.b.c.d and ::a.b.c.d in hex form.
  if (zero(0, 5) && (groups[5] === 0xffff || groups[5] === 0)) return asIpv4(groups[6] ?? 0, groups[7] ?? 0);
  // 64:ff9b::/96
  if (groups[0] === 0x64 && groups[1] === 0xff9b && zero(2, 6)) return asIpv4(groups[6] ?? 0, groups[7] ?? 0);
  // 2002:aabb:ccdd::/48
  if (groups[0] === 0x2002) return asIpv4(groups[1] ?? 0, groups[2] ?? 0);
  return null;
}

function expandIpv6(address: string): number[] | null {
  if (address.includes('.')) return null;
  const [head = '', tail] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const fill = tail === undefined ? 0 : 8 - left.length - right.length;
  const groups = [...left, ...Array.from({ length: fill }, () => '0'), ...right].map((group) =>
    Number.parseInt(group, 16),
  );
  return groups.length === 8 && groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff)
    ? groups
    : null;
}

// Whether a page may be read from this address: a public address, IPv4 or IPv6, also when one is inside the other.
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !BLOCKED.check(address, 'ipv4');
  if (family !== 6) return false;
  const inner = embeddedIpv4(address);
  if (inner) return isPublicAddress(inner);
  return !BLOCKED.check(address, 'ipv6');
}

// The address a connection is made to, checked when it is made: a name that resolves to a blocked address is refused,
// so that it cannot change between a check and the connection.
function guardedLookup(allow: ReadOptions['allowAddress']): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (error, found) => {
      if (error) return callback(error, '', 4);
      const addresses = (Array.isArray(found) ? found : []).filter(
        (entry) => isPublicAddress(entry.address) || allow?.(entry.address),
      );
      if (addresses.length === 0) {
        const refused = new Error('blocked address') as NodeJS.ErrnoException;
        refused.code = 'EBLOCKED';
        return callback(refused, '', 4);
      }
      if (options.all) return (callback as unknown as (e: null, a: typeof addresses) => void)(null, addresses);
      const [first] = addresses;
      callback(null, first?.address ?? '', first?.family ?? 4);
    });
  };
}

// The address as the guard reads it: http or https, no name and password, not too long.
function checkedUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PageError('address', 'This is not a web address.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new PageError('address', 'Only http and https pages can be read.');
  if (url.username || url.password) throw new PageError('address', 'Addresses with a name or password are not read.');
  if (url.href.length > MAX_URL) throw new PageError('address', 'This address is too long.');
  url.hash = '';
  return url;
}

type Answer = { status: number; headers: http.IncomingHttpHeaders; body: Readable };

function get(
  url: URL,
  options: ReadOptions,
  signal: AbortSignal,
  headers: Record<string, string> = { 'user-agent': USER_AGENT, accept: ACCEPT },
  send?: { method: string; body?: string },
): Promise<Answer> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // A literal address is checked here: no name is looked up for it.
  if (isIP(host) && !isPublicAddress(host) && !options.allowAddress?.(host))
    return Promise.reject(new PageError('blocked', 'This address is on a private network, so it is not read.'));
  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const request = client.request(
      url,
      {
        method: send?.method ?? 'GET',
        // A fresh agent of its own: never a proxy from the environment, never a connection kept from another read.
        agent: url.protocol === 'https:' ? new https.Agent({ keepAlive: false }) : new http.Agent({ keepAlive: false }),
        lookup: guardedLookup(options.allowAddress),
        headers: { ...headers, 'accept-encoding': 'gzip, deflate, br' },
        signal,
      },
      (response) => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: response }),
    );
    request.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EBLOCKED' || (error.cause as NodeJS.ErrnoException | undefined)?.code === 'EBLOCKED')
        reject(new PageError('blocked', 'This address is on a private network, so it is not read.'));
      else if (signal.aborted) reject(new PageError('timeout', 'The page took too long to answer.'));
      else reject(new PageError('network', 'The page could not be reached.'));
    });
    request.end(send?.body);
  });
}

// The body, decoded, within the limits on the wire and after decoding.
async function bodyOf(answer: Answer, signal: AbortSignal): Promise<Buffer> {
  const encoding = String(answer.headers['content-encoding'] ?? '').toLowerCase();
  const decoder =
    encoding === 'gzip' || encoding === 'x-gzip'
      ? createGunzip()
      : encoding === 'deflate'
        ? createInflate()
        : encoding === 'br'
          ? createBrotliDecompress()
          : null;
  let wire = 0;
  answer.body.on('data', (chunk: Buffer) => {
    wire += chunk.length;
    if (wire > MAX_WIRE_BYTES) answer.body.destroy(new PageError('too-large', 'This page is too large to read.'));
  });
  const stream: Readable = decoder ? answer.body.pipe(decoder) : answer.body;
  if (decoder) answer.body.on('error', (error) => decoder.destroy(error));
  const chunks: Buffer[] = [];
  let decoded = 0;
  try {
    for await (const chunk of stream) {
      decoded += (chunk as Buffer).length;
      if (decoded > MAX_DECODED_BYTES) throw new PageError('too-large', 'This page is too large to read.');
      chunks.push(chunk as Buffer);
    }
  } catch (error) {
    answer.body.destroy();
    if (error instanceof PageError) throw error;
    if (signal.aborted) throw new PageError('timeout', 'The page took too long to answer.');
    throw new PageError('network', 'The page could not be read to its end.');
  }
  return Buffer.concat(chunks);
}

function textOf(bytes: Buffer, charset: string | undefined): string {
  try {
    return new TextDecoder(charset || 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

const MAX_PICTURES = 4;
const MAX_PICTURE_URL = 300;
const MAX_ALT = 200;
// A picture stated smaller than this, in width or height, is a tracking pixel or an icon.
const MIN_PICTURE_SIZE = 50;
// A page's preview picture: Open Graph's, then Twitter's, each with its own description and stated size.
const PREVIEWS = [
  {
    names: ['og:image', 'og:image:url', 'og:image:secure_url'],
    alt: 'og:image:alt',
    size: ['og:image:width', 'og:image:height'],
  },
  { names: ['twitter:image', 'twitter:image:src'], alt: 'twitter:image:alt', size: [] },
];

type DomElement = { getAttribute(name: string): string | null; setAttribute(name: string, value: string): void };
type DomDocument = {
  querySelector(selector: string): (DomElement & { textContent: string | null }) | null;
  querySelectorAll(selector: string): Iterable<DomElement>;
};

// The values of the page's meta tags of these names, in this order.
function metaOf(document: DomDocument, names: string[]): string[] {
  const found: string[] = [];
  for (const name of names)
    for (const meta of document.querySelectorAll('meta')) {
      const key = (meta.getAttribute('property') ?? meta.getAttribute('name') ?? '').trim().toLowerCase();
      const value = meta.getAttribute('content')?.trim();
      if (key === name && value) found.push(value);
    }
  return found;
}

// A picture's address, resolved against the page's, or null when it is not one to keep: http or https only, no name
// and password, not too long, not SVG.
function pictureAddress(raw: string, base: string): string | null {
  if (!raw.trim()) return null;
  const url = URL.parse(raw.trim(), base);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null;
  if (url.username || url.password) return null;
  if (/\.svgz?$/i.test(url.pathname)) return null;
  url.hash = '';
  // As Markdown gives an address to the page that shows it (micromark's normalizeUri): the address that the model
  // copies from the page's text then reaches the page character for character.
  const href = url.href.replace(/%(?![A-Za-z0-9]{2})|[^!#$&-;=?-Z_a-z~%]/g, (character) =>
    encodeURIComponent(character),
  );
  return href.length <= MAX_PICTURE_URL ? href : null;
}

// Whether a stated size is one of a tracking pixel or an icon: a number of pixels below the least.
const tiny = (size: string | null | undefined) => {
  const pixels = /^\s*(\d+)\s*(?:px)?\s*$/i.exec(size ?? '')?.[1];
  return pixels !== undefined && Number(pixels) < MIN_PICTURE_SIZE;
};

const real = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed && !/^data:/i.test(trimmed) ? trimmed : '';
};

// Where an <img> gets its picture from: the address that a script would put in a lazy one, its src, or the first of
// its srcset.
function imageSource(image: DomElement): string {
  for (const name of ['data-src', 'data-lazy-src', 'data-original']) {
    const value = real(image.getAttribute(name));
    if (value) return value;
  }
  const src = real(image.getAttribute('src'));
  if (src) return src;
  for (const name of ['srcset', 'data-srcset']) {
    const first = real(image.getAttribute(name)?.trim().split(/\s+/)[0]?.replace(/,$/, ''));
    if (first) return first;
  }
  return '';
}

// Whether an <img> says, in pixels, that it is smaller than a real picture.
const stated = (image: DomElement) => tiny(image.getAttribute('width')) || tiny(image.getAttribute('height'));

const altOf = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_ALT);

// A page's main text, as Firefox's Reader View finds it, the body's text when it finds none; and its first pictures:
// its preview picture, then the article's. `url`: the page's address, which relative picture addresses go from.
export function readableText(html: string, url = ''): { title: string; text: string; pictures: PagePicture[] } {
  const { document } = parseHTML(html.slice(0, MAX_HTML_CHARS));
  const title = (document.querySelector('title')?.textContent ?? '').trim();
  // linkedom has no address for the page, so a relative <base> and the pictures are resolved here.
  const base = URL.parse(document.querySelector('base')?.getAttribute('href') ?? '', url)?.href ?? url;
  const pictures: PagePicture[] = [];
  const keep = (address: string | null, alt: string) => {
    const kept = pictures.find((picture) => picture.url === address);
    // The same picture in the article may describe the preview picture that came without words.
    if (kept) kept.alt ||= alt;
    else if (address && pictures.length < MAX_PICTURES) pictures.push({ url: address, alt });
  };
  // Read before Readability, which changes the document: the first preview picture that can be kept.
  for (const preview of PREVIEWS) {
    if (metaOf(document, preview.size).some(tiny)) continue;
    const address = metaOf(document, preview.names)
      .map((raw) => pictureAddress(raw, base))
      .find((found) => found !== null);
    if (!address) continue;
    keep(address, altOf(metaOf(document, [preview.alt])[0]));
    break;
  }
  // A lazy picture gets its address as a script would give it, before Readability drops it as empty or keeps its
  // placeholder.
  for (const image of document.querySelectorAll('img')) {
    const source = imageSource(image);
    if (source) image.setAttribute('src', source);
  }
  let article: { title?: string | null; content?: unknown; textContent?: string | null } | null = null;
  try {
    // The article as an element, not its HTML, so that its pictures can be read.
    article = new Readability(document as never, { charThreshold: 200, serializer: (element) => element }).parse();
  } catch {
    article = null;
  }
  const content = article?.textContent?.trim()
    ? (article.content as { textContent: string | null; querySelectorAll(selector: string): Iterable<PageImage> })
    : undefined;
  const images: [PageImage, string][] = [];
  for (const image of content?.querySelectorAll('img') ?? []) {
    const address = stated(image) ? null : pictureAddress(imageSource(image), base);
    if (!address) continue;
    keep(address, altOf(image.getAttribute('alt')));
    images.push([image, address]);
  }
  // Each kept picture in the text at its place, as Markdown, so that the model can show it as it came; the preview
  // picture at the top when the article does not hold it.
  const marked = new Set<string>();
  for (const [image, address] of images) {
    const picture = pictures.find((item) => item.url === address);
    if (!picture || marked.has(address)) continue;
    marked.add(address);
    image.replaceWith(document.createTextNode(`\n\n${markdownPicture(picture)}\n\n`));
  }
  const top = pictures[0] && !marked.has(pictures[0].url) ? `${markdownPicture(pictures[0])}\n\n` : '';
  const text = (content ? content.textContent : (document.body?.textContent ?? '')) ?? '';
  return { title: (article?.title ?? '').trim() || title, text: tidy(top + text), pictures };
}

type PageImage = DomElement & { replaceWith(node: unknown): void };

// A picture as Markdown, as the model is to write it to show it: its description with its brackets escaped, and its
// address in angle brackets, so that a parenthesis in it does not end the Markdown.
export const markdownPicture = ({ url, alt }: PagePicture) => `![${alt.replace(/[\\[\]]/g, '\\$&')}](<${url}>)`;

// Spaces and blank lines as a reader expects them.
const tidy = (text: string) =>
  text
    .replace(/\r/g, '')
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

// Opens a public address. It follows at most a few redirects, each checked as the first address was, and throws a
// PageError with a sentence for the model when the site does not answer with success.
async function open(raw: string, options: ReadOptions, signal: AbortSignal): Promise<{ url: URL; answer: Answer }> {
  let url = checkedUrl(raw);
  for (let redirects = 0; ; redirects++) {
    let answer: Answer;
    try {
      answer = await get(url, options, signal);
    } catch (error) {
      if (error instanceof PageError) throw error;
      throw new PageError(signal.aborted ? 'timeout' : 'network', 'The page could not be reached.');
    }
    const location = answer.headers.location;
    if (answer.status >= 300 && answer.status < 400 && location) {
      answer.body.resume();
      if (redirects >= MAX_REDIRECTS) throw new PageError('network', 'The page moved too many times.');
      url = checkedUrl(new URL(location, url).href);
      continue;
    }
    if (answer.status < 200 || answer.status >= 300) {
      answer.body.resume();
      throw new PageError(
        'status',
        answer.status === 404
          ? 'The page was not found (404).'
          : `The site answered with an error (HTTP ${answer.status}).`,
        answer.status,
      );
    }
    return { url, answer };
  }
}

const deadlineOf = (options: ReadOptions) => {
  const deadline = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);
  return options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
};

// What a public address holds, as it came, and the address it ended at: a site's icon, or the page that names it.
export async function readBytes(raw: string, options: ReadOptions = {}): Promise<{ url: string; bytes: Buffer }> {
  const signal = deadlineOf(options);
  const { url, answer } = await open(raw, options, signal);
  return { url: url.href, bytes: await bodyOf(answer, signal) };
}

// The icons that a page's head names, those said to be largest first (an SVG fits every size), and its web app
// manifest, which may name more.
export function iconLinks(html: string, url: string): { icons: string[]; manifest: string | null } {
  const { document } = parseHTML(html.slice(0, MAX_HTML_CHARS).split(/<\/head\s*>/i)[0] ?? '');
  const base = URL.parse(document.querySelector('base')?.getAttribute('href') ?? '', url)?.href ?? url;
  const icons: { href: string; size: number }[] = [];
  let manifest: string | null = null;
  for (const link of document.querySelectorAll('link')) {
    const rel = (link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/);
    const raw = link.getAttribute('href')?.trim();
    const found = raw ? URL.parse(raw, base) : null;
    if (!found || !/^https?:$/.test(found.protocol)) continue;
    if (rel.includes('manifest')) manifest ??= found.href;
    // Not "mask-icon", which is a shape in one color.
    if (!rel.some((name: string) => /^(icon|apple-touch-icon(-precomposed)?)$/.test(name))) continue;
    const svg = /\.svg$/i.test(found.pathname) || /svg/i.test(link.getAttribute('type') ?? '');
    const size = svg ? Number.POSITIVE_INFINITY : Number.parseInt(link.getAttribute('sizes') ?? '', 10) || 0;
    icons.push({ href: found.href, size });
  }
  icons.sort((a, b) => (a.size === b.size ? 0 : b.size - a.size));
  return { icons: [...new Set(icons.map((icon) => icon.href))], manifest };
}

// Reads a public web page as text. It throws a PageError with a sentence for the model when it cannot.
export async function readPage(raw: string, options: ReadOptions = {}): Promise<Page> {
  const signal = deadlineOf(options);
  const { url, answer } = await open(raw, options, signal);
  const contentType = String(answer.headers['content-type'] ?? '');
  const type = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  const charset = /charset="?([\w-]+)/i.exec(contentType)?.[1];
  if (!HTML_TYPES.has(type) && !TEXT_TYPES.has(type) && !/^application\/[\w.-]+\+json$/.test(type)) {
    answer.body.resume();
    throw new PageError(
      'type',
      `This page is ${type ? `a ${type} file` : 'of an unknown type'}, which can't be read yet.`,
    );
  }
  const body = textOf(await bodyOf(answer, signal), charset);
  if (HTML_TYPES.has(type)) return { url: url.href, ...readableText(body, url.href) };
  // Text and JSON as they came: their spaces can mean something, as in code, Markdown or a JSON value.
  return { url: url.href, title: '', text: body.replace(/\r\n?/g, '\n').trim(), pictures: [] };
}

// What a single request gave: its status, its type, where a redirect leads (not followed) and its text, or null when
// it is not text.
export type Sent = { status: number; type: string; location: string | null; text: string | null };

// One request with the caller's headers, such as a saved key's, to a public address checked as a page read's is: a GET,
// or another method with a JSON body. A redirect is reported, never followed, so the headers go nowhere else. An error
// status still gives its text: an API explains its errors there.
export async function sendOnce(
  raw: string,
  options: ReadOptions & {
    headers: Record<string, string>;
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    json?: string;
  },
): Promise<Sent> {
  const deadline = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const url = checkedUrl(raw);
  let answer: Answer;
  try {
    answer = await get(
      url,
      options,
      signal,
      {
        'user-agent': USER_AGENT,
        accept: 'application/json, text/*;q=0.9, */*;q=0.1',
        ...options.headers,
        ...(options.json !== undefined && {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(options.json)),
        }),
      },
      { method: options.method ?? 'GET', body: options.json },
    );
  } catch (error) {
    if (error instanceof PageError) throw error;
    throw new PageError(signal.aborted ? 'timeout' : 'network', 'The service could not be reached.');
  }
  const contentType = String(answer.headers['content-type'] ?? '');
  const type = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  const location = answer.status >= 300 && answer.status < 400 ? (answer.headers.location ?? null) : null;
  const readable =
    HTML_TYPES.has(type) ||
    TEXT_TYPES.has(type) ||
    type.startsWith('text/') ||
    /^application\/[\w.-]+\+(json|xml)$/.test(type) ||
    type === 'application/xml';
  if (!readable || location !== null) {
    answer.body.resume();
    return { status: answer.status, type, location, text: null };
  }
  const charset = /charset="?([\w-]+)/i.exec(contentType)?.[1];
  const text = textOf(await bodyOf(answer, signal), charset).replace(/\r\n?/g, '\n');
  return { status: answer.status, type, location: null, text };
}
