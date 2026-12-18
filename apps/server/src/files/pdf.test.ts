import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { drawPages, isPdf, keptText, lineText, pageText, readPdf, shownPdf, TEXT_STOPS } from './pdf';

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

  it('keeps a number whole in a right-to-left line: Arabic and Western digits with their separators', () => {
    const word = (text: string, from: number) => [...text].reverse().map((glyph, at) => item(glyph, from + at * 6));
    const glyphs = (text: string, from: number) => [...text].map((glyph, at) => item(glyph, from + at * 6));
    // "المبلغ ١٢٣٫٤٥" and "المبلغ 1,234.50", drawn glyph by glyph, left to right on the page.
    expect(lineText([...glyphs('١٢٣٫٤٥', 10), item(' ', 50), ...word('المبلغ', 60)])).toBe('المبلغ ١٢٣٫٤٥');
    expect(lineText([...glyphs('١٬٢٣٤', 10), item(' ', 50), ...word('المبلغ', 60)])).toBe('المبلغ ١٬٢٣٤');
    expect(lineText([...glyphs('1,234.50', 10), item(' ', 70), ...word('المبلغ', 80)])).toBe('المبلغ 1,234.50');
    // A number in one piece stays as it is.
    expect(lineText([item('١٢٣٫٤٥', 10), item(' ', 50), ...word('المبلغ', 60)])).toBe('المبلغ ١٢٣٫٤٥');
  });

  it('refuses a PDF that takes too long to open and read, and says where its text stops when it has too much', async () => {
    await expect(readPdf(fixture('long.pdf'), { ms: 1 })).rejects.toMatchObject({
      message: 'This PDF could not be read.',
    });
    const cut = await readPdf(fixture('three.pdf'), { maxChars: 50 });
    expect(cut.pages[0]).toMatch(/^Harbourline home appliance warranty/);
    expect(cut.pages[0]?.endsWith(TEXT_STOPS)).toBe(true);
    expect(cut.pages.slice(1)).toEqual([TEXT_STOPS, TEXT_STOPS]);
    const kept = keptText(cut.pages);
    const shown = shownPdf(kept.text, kept.starts).text;
    expect(shown).toContain(`[Page 2]\n${TEXT_STOPS}`);
    expect(shown).not.toContain('no text, a scan');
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

  it('draws a page set in a standard font that the PDF does not embed (Helvetica), with PDF.js font data', async () => {
    const bytes = fixture('helvetica.pdf');
    const read = await readPdf(bytes);
    expect(read.pages[0]).toBe('Unembedded Helvetica: Invoice 4471');
    const [page] = await drawPages(bytes, [1]);
    // Dark pixels: the words are drawn, the page is not blank.
    const { channels } = await sharp(page ?? Buffer.alloc(0)).stats();
    expect(channels[0]?.min).toBeLessThan(100);
    expect((await sharp(read.thumb ?? Buffer.alloc(0)).stats()).channels[0]?.min).toBeLessThan(200);
  });
});
