// Leave inline code alone until emphasis has been removed. Underscores within a word (order_line_id) are literal.
export function withoutEmphasis(text: string): string {
  return text
    .replace(/(`[^`]*`)|(\*\*|\*|~~)(\S(?:[\s\S]*?\S)?)\2/g, '$1$3')
    .replace(/(`[^`]*`)|(?<![\p{L}\p{N}_])(__|_)(\S(?:[\s\S]*?\S)?)\2(?![\p{L}\p{N}_])/gu, '$1$3')
    .replace(/`([^`]*)`/g, '$1');
}

// A reply as words to read aloud: the Markdown's marks are dropped, and a block of code is named, not read.
export function speakable(markdown: string): string {
  return withoutEmphasis(
    markdown
      .replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm, 'Code block.\n')
      // An image is skipped; a link is read by its words.
      .replace(/!\[(?:[^\]\\\n]|\\.)*\]\((?:<[^>\n]*>|[^)]*)\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
      .replace(/^[ \t]{0,3}>[ \t]?/gm, '')
      .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, '')
      // A table's rows are read cell by cell; its line of dashes is skipped.
      .replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/gm, '')
      .replace(
        /^[ \t]*\|(.*)\|[ \t]*$/gm,
        (_row, cells: string) =>
          `${cells
            .split('|')
            .map((cell) => cell.trim())
            .filter(Boolean)
            .join(', ')}.`,
      )
      .replace(/^[-*_]{3,}[ \t]*$/gm, '')
      .replace(/\n{3,}/g, '\n\n'),
  ).trim();
}

// The text in pieces of at most `max` characters, cut after sentences where it can, then between words.
export function speechPieces(text: string, max: number): string[] {
  const sentences = text.match(/[^.!?؟。\n]+(?:[.!?؟。]+|\n+|$)/g) ?? [];
  const pieces: string[] = [];
  let current = '';
  const add = (part: string) => {
    if (current && current.length + part.length > max) {
      pieces.push(current.trim());
      current = '';
    }
    current += part;
  };
  for (const sentence of sentences) {
    if (sentence.length <= max) {
      add(sentence);
      continue;
    }
    for (const word of sentence.split(/(?<=\s)/)) {
      if (word.length <= max) add(word);
      else for (let start = 0; start < word.length; start += max) add(word.slice(start, start + max));
    }
  }
  if (current.trim()) pieces.push(current.trim());
  return pieces.filter((piece) => piece !== '');
}
