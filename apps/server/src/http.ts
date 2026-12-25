import { type Said, saidOf, say, type TextKey, type ValuesOf } from '@app/text';
import type { z } from 'zod';
import { BadRequestException } from './errors';

// A text about one field of the request: the English names the field, as "name: Enter a name".
const named = (field: string, said: Said): Said => ({ ...said, message: `${field}: ${said.message}` });
export const sayOf = <K extends TextKey>(field: string, key: K, ...values: ValuesOf<K>): Said =>
  named(field, say(key, ...values));

// What a schema's problem says: the schema's own message, or Zod's for the problems that a person can meet in a form.
export function problemOf(issue: z.core.$ZodIssue): Said {
  const limit = Number(issue.code === 'too_big' ? issue.maximum : issue.code === 'too_small' ? issue.minimum : 0);
  const zods = [
    say('validation.url'),
    say('validation.textTooLong', { count: limit }),
    say('validation.textTooShort', { count: limit }),
    say('validation.numberTooBig', { limit }),
    say('validation.numberTooSmall', { limit }),
  ];
  return zods.find(({ message }) => message === issue.message) ?? saidOf(issue.message);
}

// Reads a request body with a schema. The first problem becomes the error's message.
export function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (!issue) throw new BadRequestException('validation.notValid');
    const field = issue.path.join('.');
    throw new BadRequestException(field ? named(field, problemOf(issue)) : problemOf(issue));
  }
  return parsed.data;
}
