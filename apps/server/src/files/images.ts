import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import sharp from 'sharp';

// Pictures among the assistants' files: known by their bytes, kept as the original, with a resized copy for the
// model and the preview and a thumbnail for cards, both made once, as the file arrives.

export type ImageType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

export const HEIC =
  'This is a HEIC photo. Yana takes JPEG, PNG, WebP and GIF for now. Export it as JPEG, or send a screenshot of it.';
export const UNREADABLE = 'This picture could not be read.';
export const TOO_MANY_PIXELS = 'This picture is larger than 40 megapixels.';
export const BUSY = 'Yana is busy with other pictures. Try again in a moment.';

// The copy the model and the preview get fits in this square, and the thumbnail in the smaller one; never enlarged.
const SIZED = 1568;
const THUMB = 320;
// What sharp reads at most, so that a small file cannot unpack into a huge picture.
const MAX_PIXELS = 40_000_000;
// Pictures are made one at a time; at most this many uploads wait for their turn, and one more is refused.
export const WAITING = 6;

sharp.concurrency(1);

const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));

// The type of a picture's bytes, or null when they are not one that Yana takes.
export function imageTypeOf(bytes: Uint8Array): ImageType | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (ascii(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

// Whether the bytes are a HEIC (or HEIF) photo, as an iPhone keeps them.
export function isHeic(bytes: Uint8Array): boolean {
  return (
    ascii(bytes, 4, 8) === 'ftyp' &&
    ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1'].includes(ascii(bytes, 8, 12))
  );
}

// The names of the copies in a file's folder: a leading dot, which an uploaded name never has.
export const SIZED_JPEG = '.sized.jpg';
export const SIZED_PNG = '.sized.png';
export const THUMBNAIL = '.thumb.jpg';

export type Copies = { sized: Buffer; sizedName: string; thumb: Buffer; width: number; height: number };

// The end of the queue: it holds nothing of the pictures made.
let busy: Promise<void> = Promise.resolve();
// The uploads whose picture is being made or waits.
let pending = 0;

// The resized copy (JPEG, or PNG when the picture has transparency) and the thumbnail of a picture: upright, the first
// frame of an animation, without its metadata (sharp writes none unless told).
export const makeCopies = (bytes: Buffer): Promise<Copies> => heavy(() => copiesOf(bytes), BUSY);

// The work of a heavy file, a picture, a PDF or an Office file as it arrives: one at a time; a 503 when too many wait.
// `hold` keeps the queue's slot for work that goes on after the answer, as a PDF still opening when its time ran out.
export async function heavy<T>(
  work: (hold: (more: Promise<unknown>) => void) => Promise<T>,
  busyLine: string,
): Promise<T> {
  if (pending > WAITING) throw new ServiceUnavailableException(busyLine);
  pending += 1;
  const held: Promise<unknown>[] = [];
  const turn = busy.then(() => work((more) => held.push(more)));
  busy = turn
    .then(
      () => undefined,
      () => undefined,
    )
    .then(() => Promise.allSettled(held))
    .then(() => undefined);
  try {
    return await turn;
  } finally {
    pending -= 1;
  }
}

// The queue, once what is in it is done: for a test that nothing made is held.
export const queueEnd = () => busy;

// A picture as a JPEG, for one that is too large to keep as it came.
export async function asJpeg(bytes: Buffer): Promise<Buffer> {
  try {
    return await sharp(bytes, { limitInputPixels: MAX_PIXELS, autoOrient: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 90 })
      .toBuffer();
  } catch {
    throw new BadRequestException(UNREADABLE);
  }
}

async function copiesOf(bytes: Buffer): Promise<Copies> {
  try {
    const input = () => sharp(bytes, { failOn: 'warning', limitInputPixels: MAX_PIXELS, autoOrient: true });
    // Transparency, from the header: a JPEG has none, and no picture is read whole to find out.
    const opaque = !(await input().metadata()).hasAlpha;
    const fit = { width: SIZED, height: SIZED, fit: 'inside' as const, withoutEnlargement: true };
    const sized = opaque
      ? await input().resize(fit).jpeg({ quality: 82 }).toBuffer({ resolveWithObject: true })
      : await input().resize(fit).png().toBuffer({ resolveWithObject: true });
    const thumb = await sharp(sized.data)
      .resize({ width: THUMB, height: THUMB, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 75 })
      .toBuffer();
    return {
      sized: sized.data,
      sizedName: opaque ? SIZED_JPEG : SIZED_PNG,
      thumb,
      width: sized.info.width,
      height: sized.info.height,
    };
  } catch (error) {
    if (error instanceof Error && /pixel limit/i.test(error.message)) throw new BadRequestException(TOO_MANY_PIXELS);
    throw new BadRequestException(UNREADABLE);
  }
}
