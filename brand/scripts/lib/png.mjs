// Just enough PNG handling for the kit: read the header, and flatten an opaque RGBA image to RGB,
// which the App Store requires of an app icon.
import { crc32, deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function assertPng(buf) {
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG');
}

export function pngInfo(buf) {
  assertPng(buf);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), colorType: buf[25] };
}

function* chunks(buf) {
  let offset = 8;
  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('latin1', offset + 4, offset + 8);
    yield { type, data: buf.subarray(offset + 8, offset + 8 + length) };
    offset += 12 + length;
  }
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

export function toOpaqueRgb(buf) {
  assertPng(buf);
  const { width, height, colorType } = pngInfo(buf);
  if (colorType === 2) return buf;
  if (colorType !== 6 || buf[24] !== 8 || buf[28] !== 0) {
    throw new Error('toOpaqueRgb takes 8-bit, non-interlaced RGBA PNGs');
  }
  const idat = Buffer.concat([...chunks(buf)].filter((c) => c.type === 'IDAT').map((c) => c.data));
  const raw = inflateSync(idat);
  const stride = width * 4;
  const out = Buffer.alloc(height * (1 + width * 3));
  let previous = Buffer.alloc(stride);
  let o = 0;
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const filter = raw[start];
    const line = raw.subarray(start + 1, start + 1 + stride);
    const row = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? row[x - 4] : 0;
      const b = previous[x];
      const c = x >= 4 ? previous[x - 4] : 0;
      const predictor = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter];
      if (predictor === undefined) throw new Error(`unknown PNG filter ${filter}`);
      row[x] = (line[x] + predictor) & 0xff;
    }
    out[o++] = 0;
    for (let x = 0; x < width; x++) {
      if (row[x * 4 + 3] !== 255) throw new Error('toOpaqueRgb: the image has transparent pixels');
      out[o++] = row[x * 4];
      out[o++] = row[x * 4 + 1];
      out[o++] = row[x * 4 + 2];
    }
    previous = row;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(out)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
