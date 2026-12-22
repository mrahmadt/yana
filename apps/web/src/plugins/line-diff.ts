export type DiffLine = { kind: 'same' | 'new' | 'gone' | 'skipped'; text: string; count: number };

// The unchanged lines shown before and after a change.
const AROUND = 2;
// Above this many pairs of lines, the changed part is shown as all old, then all new.
const PAIRS_MAX = 4_000_000;

// Two texts as one list of lines: kept, new and gone ones. Long unchanged parts are one `skipped` line with their count.
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const old = a.slice(start, a.length - end);
  const now = b.slice(start, b.length - end);
  const lines: DiffLine[] = [];
  const add = (kind: DiffLine['kind'], texts: string[]) => {
    for (const text of texts) lines.push({ kind, text, count: 1 });
  };
  add('same', a.slice(0, start));
  if (old.length * now.length > PAIRS_MAX) {
    add('gone', old);
    add('new', now);
  } else {
    // The longest common part of what is left from each pair of lines on.
    const width = now.length + 1;
    const common = new Uint32Array((old.length + 1) * width);
    const at = (i: number, j: number) => common[i * width + j] ?? 0;
    for (let i = old.length - 1; i >= 0; i--)
      for (let j = now.length - 1; j >= 0; j--)
        common[i * width + j] = old[i] === now[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    let i = 0;
    let j = 0;
    while (i < old.length || j < now.length) {
      if (i < old.length && j < now.length && old[i] === now[j]) {
        add('same', [old[i++] ?? '']);
        j++;
      } else if (i < old.length && (j === now.length || at(i + 1, j) >= at(i, j + 1))) add('gone', [old[i++] ?? '']);
      else add('new', [now[j++] ?? '']);
    }
  }
  add('same', a.slice(a.length - end));
  const near = (n: number) => lines.slice(Math.max(0, n - AROUND), n + AROUND + 1).some((line) => line.kind !== 'same');
  const shown: DiffLine[] = [];
  lines.forEach((line, n) => {
    const last = shown.at(-1);
    if (near(n)) shown.push(line);
    else if (last?.kind === 'skipped') last.count++;
    else shown.push({ kind: 'skipped', text: '', count: 1 });
  });
  return shown;
}
