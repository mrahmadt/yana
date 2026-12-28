import type { ReminderInput, Repeat, RoutineIdea } from '@app/contracts';

// A ready-made routine that fills in the Add form. Its words come from `routines.ideas.<id>` in en.json.
export type IdeaId = 'morningBrief' | 'checkIn' | 'planWeek' | 'stretch';
export type RoutineStart = {
  work: boolean;
  draft: ReminderInput;
  onlyWhenNeeded: boolean;
  openWork: boolean;
};

const ideas: { id: IdeaId; work: boolean; time: string; repeat: Repeat; onlyWhenNeeded?: true; openWork?: true }[] = [
  { id: 'morningBrief', work: true, time: '08:00', repeat: { kind: 'daily' }, onlyWhenNeeded: true, openWork: true },
  { id: 'checkIn', work: true, time: '08:00', repeat: { kind: 'daily' }, onlyWhenNeeded: true, openWork: true },
  { id: 'planWeek', work: false, time: '09:00', repeat: { kind: 'weekly', days: [0] } },
  {
    id: 'stretch',
    work: false,
    time: '09:00',
    repeat: { kind: 'interval', every: 2, unit: 'hours', days: [0, 1, 2, 3, 4, 5, 6], until: '17:00' },
  },
];

export const IDEAS = ideas.map((idea) => idea.id);

// Today's date in the space's time zone, in the Gregorian calendar, as YYYY-MM-DD.
export function todayIn(timeZone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

// The Add form's starting values for an idea: today as the start, as the server then finds the next time.
export function ideaStart(
  id: IdeaId,
  text: { name: string; message: string },
  timeZone: string,
  now = new Date(),
): RoutineStart {
  const idea = ideas.find((item) => item.id === id);
  if (!idea) throw new Error(`Unknown idea ${id}`);
  return {
    work: idea.work,
    draft: {
      name: text.name,
      message: text.message,
      date: todayIn(timeZone, now),
      time: idea.time,
      repeat: idea.repeat,
    },
    onlyWhenNeeded: !!idea.onlyWhenNeeded,
    openWork: !!idea.openWork,
  };
}

// The same for an idea that the AI made for this assistant.
export function ownIdeaStart(
  { work, name, message, time, repeat }: RoutineIdea,
  timeZone: string,
  now = new Date(),
): RoutineStart {
  return {
    work,
    draft: { name, message, date: todayIn(timeZone, now), time, repeat },
    onlyWhenNeeded: false,
    openWork: false,
  };
}
