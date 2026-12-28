import { describe, expect, it } from 'vitest';
import { parseRoutineIdeas } from './routine-ideas';

const idea = (n: number, more: object = {}) => ({
  kind: 'task',
  name: `Task ${n}`,
  message: `Do ${n}.`,
  repeat: 'daily',
  time: '08:00',
  ...more,
});
const answer = (...ideas: object[]) => JSON.stringify({ ideas });

describe('parseRoutineIdeas', () => {
  it('reads three tasks and reminders, also inside a code fence', () => {
    const text = answer(
      idea(1, { repeat: 'weekly', days: [0], day: null, time: '9:00' }),
      idea(2, { kind: 'reminder', repeat: 'monthly', days: null, day: 3, time: null }),
      idea(3, { repeat: 'weekdays' }),
      idea(4),
    );
    expect(parseRoutineIdeas(`\`\`\`json\n${text}\n\`\`\``)).toEqual([
      { work: true, name: 'Task 1', message: 'Do 1.', time: '09:00', repeat: { kind: 'weekly', days: [0] } },
      { work: false, name: 'Task 2', message: 'Do 2.', time: '09:00', repeat: { kind: 'monthly', day: 3 } },
      { work: true, name: 'Task 3', message: 'Do 3.', time: '08:00', repeat: { kind: 'weekdays' } },
    ]);
  });

  it('drops an idea that no routine may have, and refuses an answer without enough', () => {
    const wrong = [
      idea(9, { repeat: 'weekly', days: [] }),
      idea(9, { repeat: 'hourly' }),
      idea(9, { time: '25:00' }),
      idea(9, { message: ' ' }),
    ];
    expect(parseRoutineIdeas(answer(...wrong, idea(1), idea(2), idea(3)))?.map(({ name }) => name)).toEqual([
      'Task 1',
      'Task 2',
      'Task 3',
    ]);
    for (const each of wrong) expect(parseRoutineIdeas(answer(idea(1), idea(2), each))).toBeNull();
    expect(parseRoutineIdeas('I cannot help with that.')).toBeNull();
  });
});
