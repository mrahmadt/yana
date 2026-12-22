import { type QuestionField, questionProblems } from '@app/contracts';
import { describe, expect, it } from 'vitest';
import { contentOf, firstOf } from './question-card';

const fields: QuestionField[] = [
  { name: 'room', label: 'Room', kind: 'text', required: true },
  { name: 'people', label: 'People', kind: 'number', integer: true, min: 1, required: true },
  { name: 'lunch', label: 'Lunch', kind: 'yesno', required: true },
  { name: 'when', label: 'When', kind: 'text', format: 'date-time', required: false },
  { name: 'extras', label: 'Extras', kind: 'choices', options: [{ value: 'tv', label: 'TV' }], required: false },
];

describe('a server’s question', () => {
  it('sends numbers and times as the server takes them, and nothing for an empty field', () => {
    const content = contentOf(fields, { room: 'Oak', people: '3', lunch: false, when: '2027-01-14T09:30', extras: [] });
    expect(content).toEqual({ room: 'Oak', people: 3, lunch: false, when: new Date('2027-01-14T09:30').toISOString() });
    expect(questionProblems(fields, content)).toEqual({});
  });

  it('shows a time of the server in the person’s zone, and sends the same time', () => {
    const when = fields.find((each) => each.name === 'when') as QuestionField;
    const shown = firstOf({ ...when, initial: '2027-01-14T09:30:00Z' });
    expect(shown).toMatch(/^2027-01-1\dT\d\d:\d\d$/);
    expect(contentOf(fields, { when: shown }).when).toBe('2027-01-14T09:30:00.000Z');
  });

  it('names what is missing or does not fit', () => {
    expect(
      questionProblems(fields, contentOf(fields, { room: '', people: '1.5', lunch: true, extras: ['tv'] })),
    ).toEqual({
      room: 'missing',
      people: 'invalid',
    });
    expect(questionProblems(fields, { room: 'Oak', people: 0, lunch: true, extras: ['pool'] })).toEqual({
      people: 'invalid',
      extras: 'invalid',
    });
  });
});
