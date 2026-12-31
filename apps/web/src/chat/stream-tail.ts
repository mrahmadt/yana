// While a reply is being written, its unfinished end would show raw Markdown: an unclosed **strong**, `code` or
// ~~strikethrough~~ shows its marks, and a table shows its pipes until the line under its header has arrived. This
// settles only what the page shows of the newest piece; the saved text is never changed.

// The marks that close themselves, as they read from the inside out.
const PAIRS = ['**', '~~', '`'] as const;

// The line under a table's header, whole: GFM draws the table only once it has this line.
const TABLE_DIVIDER = /^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-*:?\s*\|?\s*$/;

// How many times `mark` is in `text`, counting from the left without overlaps, with where the last one starts.
function countOf(text: string, mark: string): { count: number; last: number } {
  let count = 0;
  let last = -1;
  for (let at = text.indexOf(mark); at !== -1; at = text.indexOf(mark, at + mark.length)) {
    count += 1;
    last = at;
  }
  return { count, last };
}

export function settleTail(text: string): string {
  // Inside a block of code nothing is a mark; an open fence runs to the end by itself.
  if (((text.match(/^\s{0,3}(```|~~~)/gm) ?? []).length ?? 0) % 2 === 1) return text;
  const from = text.lastIndexOf('\n\n');
  const tail = from === -1 ? text : text.slice(from + 2);
  // A table on its way: until the line under its header is whole, the pipes wait off the page, and the piece
  // before them is the end to settle instead.
  const lines = tail.split('\n');
  if (/^\s*\|/.test(lines[0] ?? '')) {
    const divider = lines.length > 1 && TABLE_DIVIDER.test(lines[1] ?? '');
    const whole = divider && (lines.length > 2 || tail.endsWith('\n'));
    if (!whole) return settleTail(text.slice(0, text.length - tail.length).replace(/\n+$/, ''));
  }
  // A pair still open in the tail closes for the page, the inner ones first, before any space or line at the very
  // end. A double backtick holds code with a backtick inside: where one is, single backticks are left alone.
  const open = PAIRS.flatMap((mark) => {
    if (mark === '`' && tail.includes('``')) return [];
    const { count, last } = countOf(tail, mark);
    return count % 2 === 1 ? [{ mark, last }] : [];
  });
  const closers = open
    .sort((a, b) => b.last - a.last)
    .map(({ mark }) => mark)
    .join('');
  if (!closers) return text;
  const trailing = text.match(/\s*$/)?.[0] ?? '';
  return text.slice(0, text.length - trailing.length) + closers + trailing;
}
