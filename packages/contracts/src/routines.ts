import { z } from 'zod';
import { MESSAGE_MAX } from './chat';

export const ROUTINE_LIMIT = 50;

const days = z
  .array(z.number().int().min(0).max(6))
  .min(1, 'Choose at least one day.')
  .max(7)
  .refine((values) => new Set(values).size === values.length, 'Choose each day only once.');
const minute = z.iso.time({ precision: -1 });
export const RepeatSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('daily') }),
    z.strictObject({ kind: z.literal('weekdays') }),
    z.strictObject({ kind: z.literal('weekly'), days }),
    z.strictObject({ kind: z.literal('monthly'), day: z.number().int().min(1).max(31) }),
    z.strictObject({
      kind: z.literal('interval'),
      every: z.number().int().positive(),
      unit: z.enum(['minutes', 'hours', 'days']),
      days: days.optional(),
      until: minute.optional(),
    }),
  ])
  .refine(
    (r) => r.kind !== 'interval' || r.unit !== 'minutes' || r.every >= 5,
    'Reminders must be at least 5 minutes apart.',
  )
  .refine(
    (r) => r.kind !== 'interval' || (!r.until && !r.days) || (r.until && r.days && r.unit !== 'days'),
    'Choose the days and an end time for a window in minutes or hours.',
  );
export type Repeat = z.output<typeof RepeatSchema>;
export type LocalMinute = { date: string; time: string };

// A local date and minute in the assistant's space. The browser never supplies an offset or an owner.
const schedule = { date: z.iso.date(), time: minute, repeat: RepeatSchema.nullish(), version: z.uuid().optional() };
const validWindow = ({ time, repeat }: { time: string; repeat?: Repeat | null }) =>
  repeat?.kind !== 'interval' || !repeat.until || repeat.until > time;
const windowError = 'Choose an end time after the start time.';
export const RoutinePreviewSchema = z.object(schedule).refine(validWindow, windowError);
export const ReminderInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .nullish()
      .transform((name) => name || null),
    message: z
      .string()
      .max(MESSAGE_MAX)
      .refine((value) => value.trim().length > 0, 'Write a reminder'),
    ...schedule,
    // A preview is advisory until the write compares the first occurrence under lock.
    expectedNext: z.iso.datetime().optional(),
  })
  .refine(validWindow, windowError);
export const RoutineSwitchSchema = z.object({ enabled: z.boolean() });

export type ReminderInput = z.input<typeof ReminderInputSchema>;
export type ReminderDraft = z.output<typeof ReminderInputSchema>;
export type RoutinePreview = { timeZone: string; next: string[] };
export type Reminder = Omit<ReminderDraft, 'version' | 'expectedNext'> & {
  id: string;
  enabled: boolean;
  done: boolean;
  occurrenceId: string;
  start: LocalMinute | null;
  next?: string[];
};
export type RoutinesView = { timeZone: string; routines: Reminder[] };
export type RoutineRun = { id: string; dueAt: string; firedAt: string; timeZone: string; missed: number };
