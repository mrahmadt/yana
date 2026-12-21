// A skill file as the Agent Skills standard writes it: front matter between two lines of "---" with `name` and
// `description`, then the instructions. Only those two fields are read: on one line, quoted or not, or as a block
// (`>` folds its indented lines into one, `|` keeps them). A file without front matter is all instructions.
export function readSkillFile(text: string): { name?: string; description?: string; instructions: string } {
  const normal = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(normal);
  if (!match) return { instructions: normal.trim() };
  const lines = (match[1] ?? '').split('\n');
  const field = (key: string) => {
    const at = lines.findIndex((each) => each.startsWith(`${key}:`));
    const line = lines[at]?.slice(key.length + 1).trim();
    if (!line) return undefined;
    if (/^[>|][+-]?$/.test(line)) {
      const block: string[] = [];
      for (const next of lines.slice(at + 1)) {
        if (next.trim() && !/^[ \t]/.test(next)) break;
        block.push(next.trim());
      }
      const joined = line.startsWith('>') ? block.join(' ').replace(/ {2,}/g, ' ') : block.join('\n');
      return joined.trim() || undefined;
    }
    const quoted = /^(["'])(.*)\1$/.exec(line);
    return (quoted ? (quoted[2] ?? '') : line).trim() || undefined;
  };
  return { name: field('name'), description: field('description'), instructions: normal.slice(match[0].length).trim() };
}
