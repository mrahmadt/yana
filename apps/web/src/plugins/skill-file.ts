// A skill file as the Agent Skills standard writes it: front matter between two lines of "---" with `name` and
// `description`, then the instructions. Only those two fields are read, each on one line, quoted or not. A file without
// front matter is all instructions.
export function readSkillFile(text: string): { name?: string; description?: string; instructions: string } {
  const normal = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(normal);
  if (!match) return { instructions: normal.trim() };
  const field = (key: string) => {
    const line = new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(match[1] ?? '')?.[1]?.trim();
    // A block value (`>` or `|`) spans lines this reader does not take.
    if (!line || /^[>|][+-]?$/.test(line)) return undefined;
    const quoted = /^(["'])(.*)\1$/.exec(line);
    return (quoted ? (quoted[2] ?? '') : line).trim() || undefined;
  };
  return { name: field('name'), description: field('description'), instructions: normal.slice(match[0].length).trim() };
}
