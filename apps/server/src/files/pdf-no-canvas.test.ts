import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { readPdf } from './pdf';

// The canvas cannot be loaded here, as when page 1 cannot be drawn.
vi.mock('@napi-rs/canvas', () => {
  throw new Error('No canvas here');
});

describe('a PDF whose page 1 cannot be drawn', () => {
  it('has no thumbnail, and its text is read all the same', async () => {
    const result = await readPdf(readFileSync(new URL('../../test/fixtures/three.pdf', import.meta.url)));
    expect(result.thumb).toBeNull();
    expect(result.pages[0]).toContain('Harbourline');
  });
});
