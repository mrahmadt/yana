import { z } from 'zod';
import { PhoneApprovalSchema, PhoneCaptureSchema } from './phones';

// A signed-in iPhone configures the Watch. Only the Watch's own credential goes to it.
const id = z.uuid().toLowerCase();
export const WatchLinkSchema = z.strictObject({ link: id });
// The removal key stays on the iPhone. It can only revoke this particular grant.
export type WatchGrant = { link: string; token: string; person: string; removalKey: string };
const choice = z.strictObject({ id, confirm: z.boolean() });
export const WatchButtonsSchema = z.strictObject({
  buttons: z
    .array(choice)
    .max(100)
    .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length),
});
export type WatchChoice = z.output<typeof choice>;
export type WatchRoutine = { id: string; name: string; assistant: string };
export type WatchSettings = { link: string | null; buttons: WatchChoice[]; routines: WatchRoutine[] };

// GET /api/watch. A decision without an approval ID must be opened on the phone.
type WatchMessage = { id: string; assistant: string; kite?: string };
export type WatchDecision = WatchMessage & { approval: string | null; text: string | null };
export type WatchReply = WatchMessage & { text: string; at: string };
export type WatchHome = {
  target: { assistantId: string; name: string; kite?: string } | null;
  buttons: (WatchChoice & WatchRoutine & { kite?: string })[];
  pending: WatchDecision[];
  replies: WatchReply[];
};

// No fallback to a different destination. A retry carries the original ID, assistant and time.
export const WatchCaptureSchema = PhoneCaptureSchema.omit({ spaceId: true }).required().extend({ id, assistantId: id });
export const WatchRunSchema = z.strictObject({ id, requestId: id, confirmed: z.boolean() });
export type WatchRun = z.output<typeof WatchRunSchema>;
export const WatchAnswerSchema = PhoneApprovalSchema.extend({ id, text: z.string().min(1).max(240) });
export type WatchAnswer = z.output<typeof WatchAnswerSchema>;
