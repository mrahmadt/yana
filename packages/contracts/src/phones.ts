import { z } from 'zod';
import { MESSAGE_MAX, type ReplyMark, stateOf, type ToolCall } from './chat';
import type { NotificationKind } from './index';

// The phone app, once its person is signed in: what Yana Cloud's push relay gave it for this server (null when the
// person allows it no notifications). The phone's own push token stays with the relay.
export const PhoneInputSchema = z.strictObject({
  platform: z.enum(['ios', 'android']),
  relayToken: z.string().min(1).max(4096).nullable(),
  watchLink: z.uuid().optional(),
  // The app can show a notification of new ideas; one from before them cannot.
  ideas: z.literal(true).optional(),
});
export type PhoneInput = z.output<typeof PhoneInputSchema>;
// PUT /api/phone/widgets, from the iPhone's widgets themselves: the relay's token for pushes that make them ask again;
// null when none is left on the phone.
export const PhoneWidgetsSchema = z.strictObject({ relayToken: z.string().min(1).max(4096).nullable() });
// The secret with which the app speaks for itself when its page is closed (`Authorization: Bearer`).
// `person`: whose phone it is, so that nothing kept on it reaches another account.
export type PhoneRegistered = { secret: string; person: string };

// GET /api/phone/news/:id: what a push is about, by the message it names. `path`: where it is in Yana. `name`: null
// when the assistant is deleted. `text`: the start of a finished reply, a reminder or a routine's result, or a
// whole request for approval; empty otherwise. `answers`: what the person can do on the notification itself. `approval`: the request.
export type PhoneNews = {
  kind: Exclude<NotificationKind, 'ideas'>;
  name: string | null;
  group: string | null;
  text: string;
  path: string;
  answers?: 'reply' | 'snooze' | 'approval';
  approval?: string;
  // It answers a note spoken to the phone, and needs nothing: without a sound.
  quiet?: true;
};
// GET /api/phone/ideas/:space: the ideas of a space that the person has not seen. `name`: the space's. `text`: the title
// of the first one. `form`: which of the plural forms of the person's language the count takes, as the iPhone's
// notification extension cannot tell it.
export type PhoneIdeas = { kind: 'ideas'; name: string; text: string; path: string; count: number; form: string };

// GET /api/phone/glance, for a widget of the phone: how many chats wait for the person, as on Yana's icon, and what is
// newest in the newest three of them, over all spaces. `text` is empty as in `PhoneNews`; `at`: when the message came.
export type PhoneGlance = {
  waiting: number;
  chats: (Pick<PhoneNews, 'kind' | 'name' | 'group' | 'text' | 'path'> & { assistantId: string | null; at: string })[];
};

// POST /api/phone/news/:id/reply: the person's answer, written on the notification of a reply or a result. A reminder's
// (POST /api/phone/news/:id/snooze) is a `SnoozeSchema`.
export const PhoneReplySchema = z.strictObject({ text: z.string().trim().min(1).max(MESSAGE_MAX) });
// POST /api/phone/capture: a note the person spoke to the phone while the app stayed closed. It becomes a message to that
// assistant, or to the main one of that space; without either, or once it is deleted, to the one that `QuickNotes` says. `id`: the note's own, so that one sent twice arrives once.
// `at`: when it was spoken, as it can wait on the phone for a connection.
export const PhoneCaptureSchema = z.strictObject({
  text: z.string().trim().min(1).max(MESSAGE_MAX),
  assistantId: z.uuid().optional(),
  spaceId: z.uuid().optional(),
  id: z.uuid().optional(),
  at: z.iso.datetime().optional(),
});
// Who got it.
export type PhoneCaptured = { name: string };
// GET and PUT /api/phone/quick-notes: who gets the notes that the person speaks to a phone. `to`: the assistant they
// chose, or null: the main one of their first space. `spaces`: whom they can choose, the oldest space first and each
// space's main assistant first. The phone's buttons, which can have an assistant of their own, read it from
// GET /api/phone/targets.
export type QuickNotes = {
  to: string | null;
  spaces: { id: string; name: string; assistants: { id: string; name: string }[] }[];
};
export const QuickNotesSchema = z.strictObject({ to: z.uuid().nullable() });
// POST /api/phone/news/:id/approval.
export const PhoneApprovalSchema = z.strictObject({ approval: z.uuid(), decision: z.enum(['allow', 'deny']) });

// How much of a request a notification shows whole on every phone. An iPhone cuts a longer text at 256 UTF-16 units,
// without a sign that it did.
const REQUEST_CHARS = 240;
const REQUEST_LINES = 6;
// What a request may hold to be answered with yes or no alone. Any other card, such as one for a payment, a code or a
// login, or one with a warning, is answered in Yana; so is a new kind until it is named here.
const PLAIN = new Set(['id', 'action', 'detail', 'always', 'vaultUse', 'until']);

// The one request that a message waits for, whole, when a notification can show and answer it; else null.
export function requestOf(tools: ToolCall[]): { id: string; text: string } | null {
  const [call, another] = tools.filter((each) => each.status === 'waiting');
  const approval = call?.approval;
  if (!approval || another) return null;
  if (Object.entries(approval).some(([key, value]) => value !== undefined && !PLAIN.has(key))) return null;
  const action = approval.action.charAt(0).toLocaleUpperCase() + approval.action.slice(1);
  const text = [action, ...linesOf(approval.detail ?? '')].join('\n').trim();
  const fits = text.length <= REQUEST_CHARS && text.split('\n').length <= REQUEST_LINES;
  return fits ? { id: approval.id, text } : null;
}

// As the card shows it (AskDetail): what a tool would be sent, one line for each value, or the words as they are.
function linesOf(detail: string): string[] {
  try {
    const sent: unknown = JSON.parse(detail);
    if (typeof sent === 'object' && sent !== null && !Array.isArray(sent))
      return Object.entries(sent).map(
        ([name, value]) => `${name}: ${typeof value === 'string' && value ? value : JSON.stringify(value)}`,
      );
  } catch {}
  return detail ? [detail] : [];
}

// What changed between two marks of a reply that is worth a notification.
export function newsOf(
  before: ReplyMark | null,
  after: ReplyMark | null,
): Exclude<NotificationKind, 'waiting' | 'reminder' | 'result' | 'ideas'> | null {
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
