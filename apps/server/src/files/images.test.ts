import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { BUSY, imageTypeOf, isHeic, makeCopies, WAITING } from './images';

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
    expect((refused[0] as PromiseRejectedResult).reason).toMatchObject({ status: 503, message: BUSY });
    // Once they are made, the next is taken again.
    expect((await makeCopies(large)).width).toBe(1568);
  });
});
