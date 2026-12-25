import { say, text } from '@app/text';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { BUSY, heavy, imageTypeOf, isHeic, makeCopies, queueEnd, WAITING } from './images';
import { readPdf } from './pdf';

describe('pictures', () => {
  it('knows the four kinds and HEIC by their bytes, not their names', async () => {
    const jpeg = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } })
      .jpeg()
      .toBuffer();
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } })
      .png()
      .toBuffer();
    const webp = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } })
      .webp()
      .toBuffer();
    const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } })
      .gif()
      .toBuffer();
    expect([jpeg, png, webp, gif].map(imageTypeOf)).toEqual(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
    expect(imageTypeOf(Buffer.from('plain words'))).toBeNull();
    expect(isHeic(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic')]))).toBe(true);
    expect(isHeic(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypavif')]))).toBe(false);
  });

  it('makes one picture at a time, lets six wait, and refuses one more', async () => {
    const large = await sharp({
      create: {
        width: 2000,
        height: 2000,
        channels: 3,
        background: '#888',
        noise: { type: 'gaussian', mean: 128, sigma: 30 },
      },
    })
      .jpeg()
      .toBuffer();
    const results = await Promise.allSettled(Array.from({ length: WAITING + 2 }, () => makeCopies(large)));
    const refused = results.filter((result) => result.status === 'rejected');
    expect(refused).toHaveLength(1);
    expect((refused[0] as PromiseRejectedResult).reason).toMatchObject({ status: 503, message: text(BUSY) });
    // Once they are made, the next is taken again.
    expect((await makeCopies(large)).width).toBe(1568);
    // The end of the queue holds nothing of what was made.
    expect(await queueEnd()).toBeUndefined();
  });

  it('keeps a JPEG copy for a picture without an alpha channel, and a PNG copy for one with it', async () => {
    const opaque = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123' } })
      .png()
      .toBuffer();
    const clear = await sharp({
      create: { width: 8, height: 8, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 0.2 } },
    })
      .webp()
      .toBuffer();
    expect((await makeCopies(opaque)).sizedName).toBe('.sized.jpg');
    expect((await makeCopies(clear)).sizedName).toBe('.sized.png');
  });

  it('keeps the slot of a PDF whose time ran out until its document is really closed', async () => {
    const { readFileSync } = await import('node:fs');
    let closed = 0;
    let refused = 0;
    const first = heavy(
      (hold) =>
        readPdf(readFileSync(new URL('../../test/fixtures/long.pdf', import.meta.url)), { ms: 1 }, (work) =>
          hold(work.finally(() => (closed = performance.now())).catch(() => undefined)),
        ),
      say(BUSY),
    ).catch(() => {
      refused = performance.now();
    });
    let started = 0;
    const second = heavy(async () => {
      started = performance.now();
    }, say(BUSY));
    await Promise.all([first, second]);
    // The upload is answered at its time; the next job starts only once the document is closed.
    expect(refused).toBeGreaterThan(0);
    expect(closed).toBeGreaterThanOrEqual(refused);
    expect(started).toBeGreaterThanOrEqual(closed);
  });
});
