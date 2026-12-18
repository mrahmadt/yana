import { z } from 'zod';
import { MESSAGE_MAX } from './chat';

export const ROUTINE_LIMIT = 50;

// A local date and minute in the assistant's space. The browser never supplies an offset or an owner.
export const ReminderInputSchema = z.object({
  name: z
    .string()
    .trim()
    .nullish()
    .transform((name) => name || null),
  message: z
    .string()
    .max(MESSAGE_MAX)
    .refine((value) => value.trim().length > 0, 'Write a reminder'),
  date: z.iso.date(),
  time: z.iso.time({ precision: -1 }),
});
export const RoutineSwitchSchema = z.object({ enabled: z.boolean() });

export type ReminderInput = z.input<typeof ReminderInputSchema>;
export type Reminder = z.output<typeof ReminderInputSchema> & { id: string; enabled: boolean; done: boolean };
export type RoutinesView = { timeZone: string; routines: Reminder[] };
export type RoutineRun = { id: string; dueAt: string; firedAt: string; timeZone: string };
