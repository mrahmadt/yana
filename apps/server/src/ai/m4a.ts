// How long an M4A recording is, in milliseconds, from the movie header inside its `moov` box; null when it cannot be read.
export function m4aDuration(audio: Uint8Array): number | null {
  const bytes = Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength);
  const movie = box(bytes, 'moov');
  const header = movie && box(movie, 'mvhd');
  if (!header) return null;
  // Version 1 has 64-bit times.
  const long = header[0] === 1;
  if (header.length < (long ? 32 : 20)) return null;
  const scale = header.readUInt32BE(long ? 20 : 12);
  const length = long ? Number(header.readBigUInt64BE(24)) : header.readUInt32BE(16);
  return scale && length ? Math.round((length / scale) * 1000) : null;
}

// The content of the first box of this type.
function box(bytes: Buffer, type: string): Buffer | null {
  for (let at = 0; at + 8 <= bytes.length; ) {
    let size = bytes.readUInt32BE(at);
    let head = 8;
    if (size === 1 && at + 16 <= bytes.length) {
      size = Number(bytes.readBigUInt64BE(at + 8));
      head = 16;
    } else if (size === 0) size = bytes.length - at;
    if (size < head) return null;
    if (bytes.toString('latin1', at + 4, at + 8) === type) return bytes.subarray(at + head, at + size);
    at += size;
  }
  return null;
}
