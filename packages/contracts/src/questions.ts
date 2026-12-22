import { z } from 'zod';

// A question that a plugin's server asks the person during a call of its tool: a short form (`fields`), or a page to
// open (`url`). Its words come from the server.
export type QuestionField = {
  name: string;
  label: string;
  hint?: string;
  required: boolean;
  // `choices`: several of the options.
  kind: 'text' | 'number' | 'yesno' | 'choice' | 'choices';
  options?: { value: string; label: string }[];
  initial?: AnswerValue;
  integer?: true;
  // Of a number, a text's length, or how many choices.
  min?: number;
  max?: number;
  format?: 'email' | 'uri' | 'date' | 'date-time';
};
export type ServerQuestion = {
  // The server, with the account when it has several.
  server: string;
  message: string;
  fields?: QuestionField[];
  url?: string;
  // The server holds the call open: it waits minutes, not days.
  held?: true;
};
export type AnswerValue = string | number | boolean | string[];

export const QUESTION_FIELDS_MAX = 20;
export const QuestionAnswerSchema = z.object({
  action: z.enum(['accept', 'decline', 'cancel']),
  content: z
    .record(
      z.string().max(200),
      z.union([z.string().max(5_000), z.number(), z.boolean(), z.array(z.string()).max(200)]),
    )
    .optional(),
});
export type QuestionAnswer = z.output<typeof QuestionAnswerSchema>;

const FORMATS = {
  email: z.email(),
  uri: z.url(),
  date: z.iso.date(),
  'date-time': z.iso.datetime({ offset: true }),
};

function fits(field: QuestionField, value: AnswerValue): boolean {
  const within = (n: number) =>
    n >= (field.min ?? Number.NEGATIVE_INFINITY) && n <= (field.max ?? Number.POSITIVE_INFINITY);
  const offered = (one: string) => field.options?.some((option) => option.value === one) === true;
  if (field.kind === 'yesno') return typeof value === 'boolean';
  if (field.kind === 'number')
    return (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      (!field.integer || Number.isInteger(value)) &&
      within(value)
    );
  if (field.kind === 'choices') return Array.isArray(value) && value.every(offered) && within(value.length);
  if (typeof value !== 'string') return false;
  if (field.kind === 'choice') return offered(value);
  return within(value.length) && (!field.format || FORMATS[field.format].safeParse(value).success);
}

// What is wrong with a form's answers, by field: nothing given where it is required, or a value that does not fit.
export function questionProblems(
  fields: QuestionField[],
  content: Record<string, AnswerValue>,
): Record<string, 'missing' | 'invalid'> {
  const problems: Record<string, 'missing' | 'invalid'> = {};
  for (const field of fields) {
    const value = Object.hasOwn(content, field.name) ? content[field.name] : undefined;
    if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0 && field.required)) {
      if (field.required) problems[field.name] = 'missing';
    } else if (!fits(field, value)) problems[field.name] = 'invalid';
  }
  return problems;
}
