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

const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
// Letters and digits that read left to right, Arabic-Indic digits among them (a number reads so in Arabic too).
const LTR = /[\p{L}\p{N}]/u;
const sideOf = (str: string): 'rtl' | 'ltr' | 'neutral' =>
  RTL.test(str) ? 'rtl' : LTR.test(str) || /[٠-٩۰-۹]/.test(str) ? 'ltr' : 'neutral';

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
    document = await getDocumentProxy(new Uint8Array(bytes), { isEvalSupported: false, stopAtErrors: false });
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

// A PDF's text page by page, and its thumbnail (null when page 1 cannot be drawn: the upload still succeeds). Bounded:
// a PDF that takes longer than READ_MS to read is refused as unreadable, and text past PDF_MAX_CHARS is not kept.
export async function readPdf(bytes: Uint8Array): Promise<ReadPdf> {
  return withDocument(bytes, async (document) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new BadRequestException(PDF_UNREADABLE)), READ_MS);
    });
    try {
      return await Promise.race([
        late,
        (async () => {
          const pages: string[] = [];
          let chars = 0;
          for (let page = 1; page <= document.numPages; page += 1) {
            if (chars >= PDF_MAX_CHARS) {
              pages.push('');
              continue;
            }
            const { items } = await extractTextItems(document, { pages: [page] });
            const text = pageText(items[0] ?? []).slice(0, PDF_MAX_CHARS - chars);
            chars += text.length;
            pages.push(text);
          }
          return { pages, thumb: await drawn(document, 1, THUMB, 0.75) };
        })(),
      ]);
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException(PDF_UNREADABLE);
    } finally {
      clearTimeout(timer);
    }
  });
}

// Pages of a PDF drawn for a model that sees pictures: each fits in 1568 × 1568, JPEG; null for a page not drawn.
export async function drawPages(bytes: Uint8Array, pages: number[]): Promise<(Buffer | null)[]> {
  return withDocument(bytes, async (document) => {
    const out: (Buffer | null)[] = [];
    for (const page of pages) out.push(page <= document.numPages ? await drawn(document, page, PAGE, 0.82) : null);
    return out;
  });
}
