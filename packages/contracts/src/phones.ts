import { z } from 'zod';
import { MESSAGE_MAX, type ReplyMark, stateOf } from './chat';
import type { NotificationKind } from './index';

// The phone app, once its person is signed in: what Yana Cloud's push relay gave it for this server (null when the
// person allows it no notifications). The phone's own push token stays with the relay.
export const PhoneInputSchema = z.strictObject({
  platform: z.enum(['ios', 'android']),
  relayToken: z.string().min(1).max(4096).nullable(),
});
export type PhoneInput = z.output<typeof PhoneInputSchema>;
// The secret with which the app speaks for itself when its page is closed (`Authorization: Bearer`).
export type PhoneRegistered = { secret: string };

// GET /api/phone/news/:id: what a push is about, by the message it names. `path`: where it is in Yana. `name`: null
// when the assistant is deleted. `text`: the start of a finished reply or of a reminder; empty for the other
// kinds. `answers`: what the person can do on the notification itself.
export type PhoneNews = {
  kind: NotificationKind;
  name: string | null;
  group: string | null;
  text: string;
  path: string;
  answers?: 'reply' | 'snooze';
};

// POST /api/phone/news/:id/reply: the person's answer, written on the notification of a reply. A reminder's
// (POST /api/phone/news/:id/snooze) is a `SnoozeSchema`.
export const PhoneReplySchema = z.strictObject({ text: z.string().trim().min(1).max(MESSAGE_MAX) });

// What changed between two marks of a reply that is worth a notification.
export function newsOf(
  before: ReplyMark | null,
  after: ReplyMark | null,
): Exclude<NotificationKind, 'waiting' | 'reminder'> | null {
  if (!after) return null;
  const sameReply = before?.id === after.id && before.attempt === after.attempt;
  if (sameReply && before.status === 'streaming' && after.status === 'complete') return 'replied';
  if (sameReply && before.status === 'streaming' && after.status === 'failed') return 'couldnt-finish';
  if (stateOf(after) === 'needs-you' && stateOf(before) !== 'needs-you') return 'needs-you';
  return null;
}

// The start of a reply as plain words, for the notification's second line.
export function preview(text: string, length = 140): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    // Table rules and horizontal rules, then headings, quotes and list bullets at the start of a line.
    .replace(/^[ \t|:-]+$/gm, ' ')
    .replace(/^[ \t]*(?:#{1,6}|>+|[-*+]|\d+\.)[ \t]+/gm, '')
    .replace(/\|/g, ' ')
    // Emphasis and code marks; an underscore only at the edge of a word, so snake_case stays.
    .replace(/\*+|`+|~~/g, '')
    .replace(/(^|[^\p{L}\p{N}_])_+|_+(?=[^\p{L}\p{N}_]|$)/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(plain);
  return chars.length > length
    ? `${chars
        .slice(0, length - 1)
        .join('')
        .trimEnd()}…`
    : plain;
}
