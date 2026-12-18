import { BadRequestException } from '@nestjs/common';
import { extractTextItems, getDocumentProxy, renderPageAsImage } from 'unpdf';

// PDFs among the assistants' files: known by their bytes, read with PDF.js (through unpdf) as they arrive, their text
// kept page by page, and page 1 drawn as a thumbnail with @napi-rs/canvas.

export const PDF_PASSWORD = 'This PDF has a password. Save a copy without the password and add that.';
export const PDF_UNREADABLE = 'This PDF could not be read.';
export const PDF_TOO_LONG = 'This PDF has more than 500 pages.';

export const PDF_MAX_PAGES = 500;
// Reading a PDF stops after this long, and keeps at most this much text.
const READ_MS = 60_000;
export const PDF_MAX_CHARS = 2_000_000;
// The thumbnail fits in this square, and a page drawn for the model in the larger one.
const THUMB = 320;
const PAGE = 1568;

// Whether the bytes are a PDF: `%PDF-` within the first 1,024 bytes, as readers accept it.
export const isPdf = (bytes: Uint8Array) => Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-');

type Item = { str: string; x: number; dir: string; hasEOL: boolean };

// Right-to-left letters (Hebrew, Arabic and their presentation forms), without the Arabic-Indic digits and the Arabic
// percent, decimal and thousands signs, which belong to the number they are in.
const RTL = /[֐-ٟ٭-ۯۺ-ࣿיִ-﷿ﹰ-﻿]/;
// Letters and digits that read left to right, Arabic-Indic digits among them (a number reads so in Arabic too).
const LTR = /[\p{L}\p{N}]/u;
const sideOf = (str: string): 'rtl' | 'ltr' | 'neutral' => (RTL.test(str) ? 'rtl' : LTR.test(str) ? 'ltr' : 'neutral');

// One line of a page in reading order. PDF.js gives a line's pieces in the order the PDF draws them, which for
// Arabic set glyph by glyph is the order on the page, left to right; each piece's own text is already in reading
// order. So the pieces are put in order by their place on the page: right to left on a line that is mostly
// right-to-left, left to right otherwise, and each run of the other direction is turned back within it.
export function lineText(items: Item[]): string {
  if (!items.some((item) => RTL.test(item.str))) return items.map((item) => item.str).join('');
  const sides = items.map((item) => sideOf(item.str));
  const rtl = sides.filter((side) => side === 'rtl').length >= sides.filter((side) => side === 'ltr').length;
  const base = rtl ? 'rtl' : 'ltr';
  const order = items
    .map((item, index) => ({ item, side: sides[index] ?? 'neutral', index }))
    .sort((a, b) => (rtl ? b.item.x - a.item.x : a.item.x - b.item.x) || a.index - b.index);
  const out: string[] = [];
  for (let at = 0; at < order.length; ) {
    const current = order[at];
    if (!current || current.side === base || current.side === 'neutral') {
      out.push(current?.item.str ?? '');
      at += 1;
      continue;
    }
    // A run of the other direction: up to its last strong piece, neutrals inside it included.
    let end = at;
    for (let next = at; next < order.length && order[next]?.side !== base; next += 1)
      if (order[next]?.side !== 'neutral') end = next;
    out.push(
      ...order
        .slice(at, end + 1)
        .reverse()
        .map((each) => each.item.str),
    );
    at = end + 1;
  }
  return out.join('');
}

// A page's text: its lines in reading order, in ordinary letters (NFKC turns Arabic presentation forms into them),
// without NUL characters (PostgreSQL refuses them).
export function pageText(items: Item[]): string {
  const lines: Item[][] = [[]];
  for (const item of items) {
    lines.at(-1)?.push(item);
    if (item.hasEOL) lines.push([]);
  }
  return lines
    .map((line) =>
      lineText(line)
        .replace(/[ \t]+/g, ' ')
        .trim(),
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .normalize('NFKC')
    .replaceAll('\u0000', '');
}

type Document = Awaited<ReturnType<typeof getDocumentProxy>>;

// Opens a PDF from a copy of its bytes (PDF.js takes the buffer it is given), refusing one with a password, one that
// cannot be read, and one longer than PDF_MAX_PAGES; `work` runs on it, and the document is always destroyed after.
async function withDocument<T>(bytes: Uint8Array, work: (document: Document) => Promise<T>): Promise<T> {
  let document: Document;
  try {
    document = await getDocumentProxy(new Uint8Array(bytes));
  } catch (error) {
    if (error instanceof Error && error.name === 'PasswordException') throw new BadRequestException(PDF_PASSWORD);
    throw new BadRequestException(PDF_UNREADABLE);
  }
  try {
    if (document.numPages > PDF_MAX_PAGES) throw new BadRequestException(PDF_TOO_LONG);
    return await work(document);
  } finally {
    await document.loadingTask.destroy().catch(() => undefined);
  }
}

const canvasImport = () => import('@napi-rs/canvas');

// A page drawn as a JPEG that fits in `side` × `side`; null when it cannot be drawn.
async function drawn(document: Document, page: number, side: number, quality: number): Promise<Buffer | null> {
  try {
    const viewport = (await document.getPage(page)).getViewport({ scale: 1 });
    const scale = Math.min(side / viewport.width, side / viewport.height);
    const jpeg = await renderPageAsImage(document, page, { canvasImport, scale, format: 'jpeg', quality });
    return Buffer.from(jpeg);
  } catch {
    return null;
  }
}

export type ReadPdf = { pages: string[]; thumb: Buffer | null };

// What stands where a PDF's text stops because it has more than PDF_MAX_CHARS: on the page where it stops, and on
// each page after it (they are not without text, as a scan is).
export const TEXT_STOPS = '[The text stops here: the PDF has more text than Yana keeps]';

// A PDF's text page by page, and its thumbnail (null when page 1 cannot be drawn: the upload still succeeds). Bounded:
// a PDF that takes longer than `ms` to open and read is refused as unreadable (what it was doing stops, and the
// document is destroyed), and text past `maxChars` is not kept.
// `hold`: told of the work, which may go on after a refusal for time, until the document is really closed.
export async function readPdf(
  bytes: Uint8Array,
  bounds: { ms?: number; maxChars?: number } = {},
  hold?: (work: Promise<unknown>) => void,
): Promise<ReadPdf> {
  const maxChars = bounds.maxChars ?? PDF_MAX_CHARS;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      stopped = true;
      reject(new BadRequestException(PDF_UNREADABLE));
    }, bounds.ms ?? READ_MS);
  });
  const work = withDocument(bytes, async (document) => {
    const pages: string[] = [];
    let chars = 0;
    for (let page = 1; page <= document.numPages; page += 1) {
      if (stopped) throw new BadRequestException(PDF_UNREADABLE);
      if (chars >= maxChars) {
        pages.push(TEXT_STOPS);
        continue;
      }
      const { items } = await extractTextItems(document, { pages: [page] });
      const whole = pageText(items[0] ?? []);
      const text = whole.slice(0, maxChars - chars);
      chars += text.length;
      pages.push(text.length < whole.length ? `${text}\n${TEXT_STOPS}` : text);
    }
    if (stopped) throw new BadRequestException(PDF_UNREADABLE);
    return { pages, thumb: await drawn(document, 1, THUMB, 0.75) };
  });
  // The work is awaited also when it lost the race, so that nothing of it is left unhandled.
  work.catch(() => undefined);
  hold?.(work);
  try {
    return await Promise.race([late, work]);
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException(PDF_UNREADABLE);
  } finally {
    clearTimeout(timer);
  }
}

// Pages of a PDF drawn for a model that sees pictures, from one opened document: each fits in 1568 × 1568, JPEG; null
// for a page not drawn.
// `side`: a smaller square, as for a file's description.
export async function drawPages(bytes: Uint8Array, pages: number[], side = PAGE): Promise<(Buffer | null)[]> {
  return withDocument(bytes, async (document) => {
    const out: (Buffer | null)[] = [];
    for (const page of pages) out.push(page <= document.numPages ? await drawn(document, page, side, 0.82) : null);
    return out;
  });
}

// How a PDF's text is kept: its pages one after another, a blank line between them, and where each starts.
export function keptText(pages: string[]): { text: string; starts: number[] } {
  const starts: number[] = [];
  let text = '';
  for (const [index, page] of pages.entries()) {
    if (index > 0) text += '\n\n';
    starts.push(text.length);
    text += page;
  }
  return { text, starts };
}

// The text of each page, from what is kept.
export const pagesOf = (text: string, starts: number[]) =>
  starts.map((start, index) => text.slice(start, index + 1 < starts.length ? (starts[index + 1] ?? 0) - 2 : undefined));

const pageLine = (page: number, empty: boolean) =>
  empty ? `[Page ${page}: no text, a scan or a picture]` : `[Page ${page}]`;

// A PDF's text as the model reads it: each page under its line. `starts`: where each page's line starts; `at`: where a
// place of the kept text (a search's match) is in it.
export function shownPdf(text: string, starts: number[]) {
  const pages = pagesOf(text, starts);
  const shownStarts: number[] = [];
  let shown = '';
  for (const [index, page] of pages.entries()) {
    if (index > 0) shown += '\n\n';
    shownStarts.push(shown.length);
    shown += pageLine(index + 1, page.trim() === '');
    if (page.trim() !== '') shown += `\n${page}`;
  }
  const pageAt = (offset: number) => {
    let page = 0;
    for (const [index, start] of shownStarts.entries()) if (start <= offset) page = index;
    return page + 1;
  };
  const at = (kept: number) => {
    let page = 0;
    for (const [index, start] of starts.entries()) if (start <= kept) page = index;
    return (shownStarts[page] ?? 0) + pageLine(page + 1, false).length + 1 + (kept - (starts[page] ?? 0));
  };
  return { text: shown, starts: shownStarts, pages, pageAt, at };
}
