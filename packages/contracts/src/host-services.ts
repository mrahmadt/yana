import { z } from 'zod';

export const SPEECH_SERVICE = 'speech.transcribe.v1';
const id = z.string().min(1).max(512);
export const SpeechSettingsSchema = z.strictObject({
  version: z.uuid().nullable(),
  enabled: z.boolean(),
  minutes: z.int().min(1).max(1000000),
});
export type SpeechSettings = z.infer<typeof SpeechSettingsSchema>;
// The admin's dictation model, and who gets the audio. Null: the phones' own.
export type SpeechModel = { id: string; name: string; destination: string };
export type SpeechUsage = { usedMs: number; uncertain: number };
export type SpeechOverview = SpeechSettings & SpeechUsage & { model: SpeechModel | null };
export const SpeechChoicesSchema = z.strictObject({ kind: z.enum(['notes', 'rooms']), cursor: id.optional() });
export const SpeechPageSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id,
        label: z.string().min(1).max(512),
        revision: id.optional(),
        sentAt: z.int().positive().optional(),
        durationMs: z.int().positive().optional(),
      }),
    )
    .max(25),
  cursor: id.optional(),
});
export type SpeechPage = z.infer<typeof SpeechPageSchema>;
export const SpeechSelectionSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('off') }),
  z.strictObject({ mode: z.literal('manual'), sourceId: id, revision: id, durationMs: z.int().positive() }),
  z.strictObject({ mode: z.literal('selected'), rooms: z.array(id).min(1).max(100) }),
  z.strictObject({ mode: z.literal('all') }),
]);
export type SpeechSelection = z.infer<typeof SpeechSelectionSchema>;
export const SpeechConsentSchema = z.strictObject({
  version: z.uuid().nullable(),
  revision: z.int().nonnegative(),
  generation: z.uuid().nullable(),
  selection: SpeechSelectionSchema,
});
export type SpeechConsent = z.infer<typeof SpeechConsentSchema>;
export type SpeechAccount = SpeechUsage &
  Omit<SpeechConsent, 'selection'> & {
    mode: SpeechSelection['mode'];
    available: boolean;
    model: SpeechModel | null;
    minutes: number;
  };
