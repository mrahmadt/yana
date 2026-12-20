import type { HookFilter } from '@app/contracts';

// The value at a dotted path of a parsed JSON body; a number in the path also indexes a list.
function at(body: unknown, path: string): unknown {
  let value = body;
  for (const part of path.split('.')) {
    if (value === null || typeof value !== 'object') return undefined;
    if (!Object.hasOwn(value, part)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

// A text, number or yes/no equals one of the values, whatever its capitals. A list matches when one of its items does.
function equals(value: unknown, wanted: string[]): boolean {
  if (Array.isArray(value)) return value.some((item) => !Array.isArray(item) && equals(item, wanted));
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') return false;
  const text = String(value).trim().toLowerCase();
  return wanted.some((item) => item.trim().toLowerCase() === text);
}

// Whether a request may start the task: every part of the filter that is set must match. GitHub events apply to
// requests signed by GitHub only; `event` is null for the others.
export function matchesFilter(filter: HookFilter | null, body: string, github: boolean, event: string | null) {
  if (!filter) return true;
  if (github && filter.events.length && !(event && (filter.events as string[]).includes(event))) return false;
  if (filter.words.length) {
    const text = body.toLowerCase();
    if (!filter.words.some((word) => text.includes(word.toLowerCase()))) return false;
  }
  if (filter.fields.length) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return false;
    }
    if (!filter.fields.every((field) => equals(at(parsed, field.path), field.values))) return false;
  }
  return true;
}

// Nothing set is no filter.
export const filterOrNull = (filter: HookFilter | null) =>
  filter && (filter.words.length || filter.fields.length || filter.events.length) ? filter : null;
