import { z } from 'zod';

// The assistant chat: its messages, what a page is told while it is open, and how a page puts the two together.

export const MESSAGE_MAX = 50_000;
export const SendMessageSchema = z.object({
  text: z.string().trim().min(1, 'Write a message').max(MESSAGE_MAX, 'This message is too long'),
});

// Stop and Try again name the try of the reply that the person saw, so that a late request cannot act on a later one.
export const ReplyAttemptSchema = z.object({ attempt: z.number().int().min(1) });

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
export type ChatEvent = { type: 'message'; chatId: string; message: ChatMessage } | ChatDelta | { type: 'ping' };

// Answers and events reach a page in any order, so a page never replaces what it has with what arrives: it keeps the
// one that says more. A later try wins; within a try an ended reply wins, and of two that are still being written the
// longer one.
function newer(current: ChatMessage, next: ChatMessage): ChatMessage {
  if (next.attempt !== current.attempt) return next.attempt > current.attempt ? next : current;
  if (current.status !== 'streaming') return current;
  if (next.status !== 'streaming') return next;
  return next.text.length > current.text.length ? next : current;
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
