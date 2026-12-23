// Text that can be saved and sent as JSON: no NUL, and no half of a character left by a cut.
export const clean = (text: string) => text.replaceAll('\0', '').toWellFormed();

// A long output keeps its start and, longer, its end, where errors usually are.
export function cutOutput(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.4);
  const tail = max - head;
  return clean(`${text.slice(0, head)}\n[… ${text.length - head - tail} characters left out …]\n${text.slice(-tail)}`);
}
