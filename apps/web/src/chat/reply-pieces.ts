import type { ToolCall } from '@app/contracts';

export type ReplyPiece = { kind: 'text'; text: string } | { kind: 'tools'; calls: ToolCall[] };

// A reply as the page shows it: its text, cut where each tool call was made, with the calls between the pieces. Calls
// made at the same place stay together, in the order they were made.
export function replyPieces(text: string, tools: ToolCall[]): ReplyPiece[] {
  const pieces: ReplyPiece[] = [];
  let from = 0;
  for (const call of tools) {
    const at = Math.min(Math.max(call.offset, from), text.length);
    if (at > from) pieces.push({ kind: 'text', text: text.slice(from, at) });
    from = at;
    const last = pieces.at(-1);
    if (last?.kind === 'tools') last.calls.push(call);
    else pieces.push({ kind: 'tools', calls: [call] });
  }
  if (from < text.length) pieces.push({ kind: 'text', text: text.slice(from) });
  return pieces;
}
