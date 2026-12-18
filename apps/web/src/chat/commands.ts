import { type ChatMessage, type ChatTokens, isCommandDraft, withoutEmphasis } from '@app/contracts';

// Cache activity is already part of input. A missing count makes the total unknown, not zero.
export function usageTotal({ input, output }: ChatTokens): number | null {
  return input === null || output === null ? null : input + output;
}

// Search returns the original message. Hide emphasis in a reply unless the person searched for the markup itself.
export function messageMatch({ text, role }: Pick<ChatMessage, 'text' | 'role'>, query: string) {
  // Match in place: lowercasing first can change the length of a character before the hit (such as İ).
  const literal = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
  const plain = role === 'assistant' ? withoutEmphasis(text) : text;
  const source = plain !== text && !literal.test(plain) ? text : plain;
  const match = literal.exec(source);
  if (!match) return { before: '', hit: '', after: source };
  return { before: source.slice(0, match.index), hit: match[0], after: source.slice(match.index + match[0].length) };
}

// In picker and help order. Custom text is only accepted by /find.
export const commands = [
  'help',
  'about',
  'usage',
  'compact',
  'find',
  'files',
  'settings',
  'stop',
  'reset-messages',
] as const;
export type Command = (typeof commands)[number];

// Only null means a normal message. A prefix can offer choices, but is not a request to run any of them.
export function commandDraft(draft: string) {
  if (!isCommandDraft(draft)) return null;
  const text = draft.trimStart().slice(1);
  const end = text.search(/\s/u);
  const name = (end < 0 ? text : text.slice(0, end)).toLowerCase();
  const argument = end < 0 ? '' : text.slice(end).trim();
  const command = commands.find((item) => item === name && (item === 'find' || !argument)) ?? null;
  const options = end < 0 ? commands.filter((item) => item.startsWith(name)) : [];
  return { command, argument, options };
}
