import { z } from 'zod';

// The assistant chat: its messages, what a page is told while it is open, and how a page puts the two together.

export const MESSAGE_MAX = 50_000;
export const SendMessageSchema = z.object({
  text: z.string().trim().min(1, 'Write a message').max(MESSAGE_MAX, 'This message is too long'),
});

// Stop and Try again name the try of the reply that the person saw, so that a late request cannot act on a later one.
export const ReplyAttemptSchema = z.object({ attempt: z.number().int().min(1) });

// A tool call of a reply, as the page shows it: never what the tool was given or gave back, which can hold what the
// person asked not to keep, only a line written for them. `offset`: the length of the reply's text when it was made.
export type ToolCall = {
  id: string;
  name: string;
  offset: number;
  status: 'running' | 'done' | 'failed';
  summary: string;
};

export type ChatMessage = {
  id: string;
  // The order of a chat's messages.
  seq: number;
  role: 'user' | 'assistant';
  text: string;
  status: 'complete' | 'streaming' | 'stopped' | 'failed';
  // Which try of a reply this is: 1, and one more for each Try again.
  attempt: number;
  // Why a reply failed, as a sentence for the person.
  error: string | null;
  // The reply's tool calls, in the order they were made.
  tools: ToolCall[];
  createdAt: string;
};
export type ChatView = { chatId: string; messages: ChatMessage[] };

// `offset`: the length of the reply's text before this piece, in UTF-16 units.
export type ChatDelta = {
  type: 'delta';
  chatId: string;
  messageId: string;
  attempt: number;
  offset: number;
  text: string;
};
export type ChatToolEvent = { type: 'tool'; chatId: string; messageId: string; attempt: number; call: ToolCall };
export type ChatEvent =
  | { type: 'message'; chatId: string; message: ChatMessage }
  | ChatDelta
  | ChatToolEvent
  | { type: 'ping' };

// The calls of two copies of the same reply, together: each once, in the order they were made. A call that has ended
// stays ended.
function mergeTools(current: ToolCall[], next: ToolCall[]): ToolCall[] {
  const merged = [...current];
  for (const call of next) {
    const index = merged.findIndex((item) => item.id === call.id);
    if (index === -1) merged.push(call);
    else if (merged[index]?.status === 'running') merged[index] = call;
  }
  return merged;
}

// Answers and events reach a page in any order, so a page never replaces what it has with what arrives: it keeps the
// one that says more. A later try wins; within a try an ended reply wins, and of two that are still being written the
// longer text, with the calls of both.
function newer(current: ChatMessage, next: ChatMessage): ChatMessage {
  if (next.attempt !== current.attempt) return next.attempt > current.attempt ? next : current;
  // An ended reply only gains calls afterwards, as when memory learns from it: the copy with more is the later one.
  if (current.status !== 'streaming' && next.status !== 'streaming')
    return next.tools.length > current.tools.length ? next : current;
  if (current.status !== 'streaming') return current;
  if (next.status !== 'streaming') return next;
  const longer = next.text.length > current.text.length ? next : current;
  return { ...longer, tools: mergeTools(current.tools, next.tools) };
}

// The messages with `incoming` added, each merged with the one the page already has, in the chat's order.
export function mergeMessages(messages: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map(messages.map((message) => [message.id, message]));
  for (const message of incoming) {
    const current = byId.get(message.id);
    byId.set(message.id, current ? newer(current, message) : message);
  }
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

// The messages with a piece of a reply's text added. `gap`: the page missed something, and loads the chat again.
export function applyDelta(messages: ChatMessage[], delta: ChatDelta): { messages: ChatMessage[]; gap: boolean } {
  const index = messages.findIndex((message) => message.id === delta.messageId);
  const message = messages[index];
  if (!message || delta.attempt > message.attempt) return { messages, gap: true };
  if (delta.attempt < message.attempt || message.status !== 'streaming') return { messages, gap: false };
  if (delta.offset > message.text.length) return { messages, gap: true };
  // A piece that the page partly has already: only what lies beyond its text is new.
  const fresh = delta.text.slice(message.text.length - delta.offset);
  if (fresh === '') return { messages, gap: false };
  const next = [...messages];
  next[index] = { ...message, text: message.text + fresh };
  return { messages: next, gap: false };
}

// The messages with a tool call of a reply added or brought up to date. `gap`: the page missed something, as for a
// piece of text.
export function applyTool(messages: ChatMessage[], event: ChatToolEvent): { messages: ChatMessage[]; gap: boolean } {
  const index = messages.findIndex((message) => message.id === event.messageId);
  const message = messages[index];
  if (!message || event.attempt > message.attempt) return { messages, gap: true };
  if (event.attempt < message.attempt || message.status !== 'streaming') return { messages, gap: false };
  // The text before a call comes before the call: a call past the text means that pieces were missed.
  if (event.call.offset > message.text.length) return { messages, gap: true };
  const tools = mergeTools(message.tools, [event.call]);
  const next = [...messages];
  next[index] = { ...message, tools };
  return { messages: next, gap: false };
}

// An assistant's memory as its Memory page shows it: Basic's notes, Advanced's facts, or only the mode.
export type MemoryFact = {
  id: string;
  content: string;
  kind: 'fact' | 'preference';
  // Who saved it: the assistant in a reply, the assistant learning after one, the person, or Basic's notes.
  source: 'chat' | 'learned' | 'person' | 'notes';
  updatedAt: string;
};
export type MemoryView =
  | { mode: 'basic'; notes: string; used: number; max: number }
  | { mode: 'advanced'; facts: MemoryFact[] }
  | { mode: 'mem0' };
