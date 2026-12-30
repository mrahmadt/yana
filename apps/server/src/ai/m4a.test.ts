import { expect, it } from 'vitest';
import { m4aDuration } from './m4a';

const box = (type: string, ...content: Buffer[]) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + Buffer.concat(content).length);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, ...content]);
};
const numbers = (...values: number[]) => {
  const bytes = Buffer.alloc(values.length * 4);
  for (const [at, value] of values.entries()) bytes.writeUInt32BE(value, at * 4);
  return bytes;
};
const type = box('ftyp', Buffer.from('M4A '));

it('reads the length of a recording, with the header after the sound', () => {
  const sound = box('mdat', Buffer.alloc(50));
  expect(m4aDuration(Buffer.concat([type, sound, box('moov', box('mvhd', numbers(0, 0, 0, 16000, 40000)))]))).toBe(
    2500,
  );
});

it('reads 64-bit times, and a sound box with a 64-bit size', () => {
  const sound = Buffer.concat([numbers(1), Buffer.from('mdat'), numbers(0, 20), Buffer.alloc(4)]);
  const header = box('mvhd', Buffer.from([1, 0, 0, 0]), numbers(0, 0, 0, 0, 1000, 0, 61000));
  expect(m4aDuration(Buffer.concat([type, sound, box('moov', header)]))).toBe(61000);
});

it('gives null for what is not a whole recording', () => {
  for (const bytes of [Buffer.from([1, 2, 3]), type, box('moov', box('mvhd', numbers(0, 0)))])
    expect(m4aDuration(bytes)).toBeNull();
});
