import type { FileKind, OfficeKind } from '@app/contracts';

// What an uploaded text file is, decided by its content, not its name (pictures: `images.ts`).

// The kinds whose original is itself text.
export type TextKind = Exclude<FileKind, 'image' | 'pdf' | 'video' | 'other' | OfficeKind>;

export type TextFile = { text: string; encoding: 'utf-8' | 'utf-16le' | 'utf-16be' };

// The text of a file's bytes: UTF-8 with or without a BOM, or UTF-16 with a BOM. Null when they are not text: other
// encodings, a NUL, or more than 1% control characters besides tab, newline, carriage return and form feed.
export function textOf(bytes: Uint8Array): TextFile | null {
  let encoding: TextFile['encoding'] = 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
  let text: string;
  try {
    // A BOM is dropped by the decoder.
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  let control = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0) return null;
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13 && code !== 12) || code === 127) control += 1;
  }
  return control > text.length / 100 ? null : { text, encoding };
}

const CODE = new Set(
  'js mjs cjs jsx ts tsx py rb go rs java kt kts swift c h cc cpp hpp cs php sh bash zsh ps1 sql yaml yml toml ini xml html htm css scss vue svelte lua r pl dart'.split(
    ' ',
  ),
);

// Its kind, from its name once its content is known to be text.
export function kindOf(name: string): TextKind {
  const extension = /\.([^./\\]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
  if (extension === 'md' || extension === 'markdown') return 'markdown';
  if (extension === 'csv' || extension === 'tsv') return 'csv';
  if (extension === 'json') return 'json';
  return CODE.has(extension) ? 'code' : 'text';
}

const MEDIA: Record<TextKind, string> = {
  text: 'text/plain',
  markdown: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  code: 'text/plain',
};

// The type a download is sent with: the kind's, in the file's own encoding.
export const mediaTypeOf = (kind: TextKind, encoding: TextFile['encoding']) => `${MEDIA[kind]}; charset=${encoding}`;

// A name as it is shown and kept: one line, at most 255 characters, never empty.
export function cleanName(raw: string): string {
  const name = raw
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 255);
  return name || 'file.txt';
}

// The name of the original on disk: no separator, no leading dot, at most 200 bytes.
export function diskName(name: string): string {
  let safe = name.replace(/[/\\:*?"<>|]/g, '_').replace(/^\.+/, '_');
  while (Buffer.byteLength(safe) > 200) safe = safe.slice(0, -1);
  return safe || 'file';
}
