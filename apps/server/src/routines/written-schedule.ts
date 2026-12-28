import { type Repeat, RepeatSchema } from '@app/contracts';
import { z } from 'zod';

// The schedule of a routine that a model proposes, as it writes it: `days` for weekly, `day` for monthly.
export const WrittenSchedule = z.object({
  repeat: z.string(),
  days: z.array(z.number()).nullish(),
  day: z.number().nullish(),
  time: z.string().nullish(),
});
export type WrittenRepeat = Exclude<Repeat, { kind: 'interval' }>;

// The same as a routine holds it, or null when it is none that a routine may have. With no time: 09:00.
export function scheduleOfWritten(written: z.output<typeof WrittenSchedule>): {
  repeat: WrittenRepeat;
  time: string;
} | null {
  const repeat = RepeatSchema.safeParse(
    written.repeat === 'weekly'
      ? { kind: 'weekly', days: written.days ?? [] }
      : written.repeat === 'monthly'
        ? { kind: 'monthly', day: written.day }
        : { kind: written.repeat },
  );
  const time = (written.time?.trim() || '09:00').replace(/^(\d):/, '0$1:');
  if (!repeat.success || repeat.data.kind === 'interval' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  return { repeat: repeat.data, time };
}
