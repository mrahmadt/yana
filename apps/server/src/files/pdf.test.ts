import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isPdf, lineText, pageText, readPdf } from './pdf';

const fixture = (name: string) => readFileSync(new URL(`../../test/fixtures/${name}`, import.meta.url));
// A piece of a line as PDF.js gives it.
const item = (str: string, x: number, hasEOL = false) => ({ str, x, dir: 'ltr', hasEOL });

describe('PDFs', () => {
  it('knows a PDF by %PDF- within its first 1,024 bytes', () => {
    expect(isPdf(Buffer.from('%PDF-1.7\n'))).toBe(true);
    expect(isPdf(Buffer.concat([Buffer.alloc(900, 32), Buffer.from('%PDF-1.4')]))).toBe(true);
    expect(isPdf(Buffer.concat([Buffer.alloc(1100, 32), Buffer.from('%PDF-1.4')]))).toBe(false);
  });

  it('puts a line in reading order by where its pieces are: right to left, numbers and Latin runs as they read', () => {
    // "رقم الوثيقة: AK-7731" drawn glyph by glyph, left to right on the page.
    const drawn = [
      item('AK-7731', 10),
      item(' ', 60),
      item(':', 64),
      ...[...'ةقيثولا'].map((glyph, at) => item(glyph, 70 + at * 6)),
      item(' ', 115),
      ...[...'مقر'].map((glyph, at) => item(glyph, 120 + at * 6)),
    ];
    expect(lineText(drawn)).toBe('رقم الوثيقة: AK-7731');
    // Arabic digits read left to right inside a right-to-left line.
    const date = [...'٢٠٢٧'].map((digit, at) => item(digit, 10 + at * 6));
    expect(lineText([...date, item(' ', 40), ...[...'سرام'].map((glyph, at) => item(glyph, 45 + at * 6))])).toBe(
      'مارس ٢٠٢٧',
    );
    // A left-to-right line is left as it is.
    expect(lineText([item('Total', 0), item(' 42', 30)])).toBe('Total 42');
  });

  it('keeps a page in ordinary letters (NFKC), without NUL characters', () => {
    expect(pageText([item('ﻣﺮﺘﺒﺔ', 0, true), item('a\u0000b', 0)])).not.toContain('\u0000');
    expect(pageText([item('ﻣ', 0)])).toBe('م');
  });

  it('reads the text of each page, and leaves the original bytes as they were', async () => {
    const bytes = fixture('three.pdf');
    const copy = Buffer.from(bytes);
    const read = await readPdf(bytes);
    expect(read.pages).toHaveLength(3);
    expect(read.pages[2]).toContain('رقم الوثيقة: AK-7731');
    expect(bytes.equals(copy)).toBe(true);
    expect(read.thumb?.length).toBeGreaterThan(0);
  });
});
