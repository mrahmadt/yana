import {
  type AnswerValue,
  QUESTION_FIELDS_MAX,
  type QuestionAnswer,
  type QuestionField,
  type ServerQuestion,
} from '@app/contracts';
import { plain } from './mcp';

// The questions of a call, saved with its step until the person has answered: each with the key its answer goes back
// under, and the server's own state. `again`: the server refused the call until a page is done, and the call is made
// again without answers.
export type ServerAsks = { requests: { key: string; question: ServerQuestion }[]; state?: string; again?: true };

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : {};
const text = (value: unknown, max: number) => (typeof value === 'string' ? plain(value, max) : '');
const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

// The options of a choice, as the protocol's forms write them: `enum` (with `enumNames`), or `oneOf`/`anyOf` of
// constants with titles.
function optionsOf(schema: Raw): { value: string; label: string }[] | null {
  const titled = Array.isArray(schema.oneOf) ? schema.oneOf : Array.isArray(schema.anyOf) ? schema.anyOf : null;
  if (titled)
    return titled.flatMap((each) => {
      const { const: value, title } = record(each);
      return typeof value === 'string' ? [{ value, label: text(title, 200) || value }] : [];
    });
  if (!Array.isArray(schema.enum)) return null;
  const names = Array.isArray(schema.enumNames) ? schema.enumNames : [];
  return schema.enum.flatMap((value, n) =>
    typeof value === 'string' ? [{ value, label: text(names[n], 200) || value }] : [],
  );
}

// Few and short enough for a card.
const few = (options: { value: string }[]) =>
  options.length <= 100 && options.every(({ value }) => value.length <= 200);

function fieldOf(name: string, raw: unknown, required: boolean): QuestionField | null {
  const schema = record(raw);
  const hint = text(schema.description, 500);
  const base = { name, label: text(schema.title, 200) || name, ...(hint && { hint }), required };
  const range = (low: unknown, high: unknown) => {
    const [min, max] = [number(low), number(high)];
    return { ...(min !== undefined && { min }), ...(max !== undefined && { max }) };
  };
  const initial = (ok: (value: unknown) => boolean) =>
    ok(schema.default) ? { initial: schema.default as AnswerValue } : {};
  const isText = (value: unknown) => typeof value === 'string';
  if (schema.type === 'boolean') return { ...base, kind: 'yesno', ...initial((value) => typeof value === 'boolean') };
  if (schema.type === 'number' || schema.type === 'integer')
    return {
      ...base,
      kind: 'number',
      ...(schema.type === 'integer' && { integer: true as const }),
      ...range(schema.minimum, schema.maximum),
      ...initial((value) => typeof value === 'number'),
    };
  if (schema.type === 'array') {
    const options = optionsOf(record(schema.items));
    if (!options?.length || !few(options)) return null;
    return {
      ...base,
      kind: 'choices',
      options,
      ...range(schema.minItems, schema.maxItems),
      ...initial((value) => Array.isArray(value) && value.every(isText)),
    };
  }
  if (schema.type !== 'string') return null;
  const options = optionsOf(schema);
  if (options)
    return options.length > 0 && few(options)
      ? { ...base, kind: 'choice', options, ...initial((value) => options.some((each) => each.value === value)) }
      : null;
  const format = (['email', 'uri', 'date', 'date-time'] as const).find((each) => each === schema.format);
  return {
    ...base,
    kind: 'text',
    ...(format && { format }),
    ...range(schema.minLength, schema.maxLength),
    ...initial(isText),
  };
}

// A server's request as the card shows it; null for one that Yana cannot show whole (a field of another kind, too many
// fields, or a page that is not https), which is answered with Cancel.
export function questionOf(params: unknown, server: string, allowLoopback = false): ServerQuestion | null {
  const raw = record(params);
  const message = text(raw.message, 2_000);
  if (raw.mode === 'url') {
    const url = URL.parse(String(raw.url ?? ''));
    if (!url || url.href.length > 2_000 || url.username || url.password) return null;
    if (url.protocol !== 'https:' && !(allowLoopback && url.protocol === 'http:' && url.hostname === '127.0.0.1'))
      return null;
    return { server, message, url: url.href };
  }
  const schema = record(raw.requestedSchema);
  const required = Array.isArray(schema.required) ? schema.required : [];
  const entries = Object.entries(record(schema.properties));
  if (entries.length > QUESTION_FIELDS_MAX) return null;
  if (entries.some(([name]) => name.length > 200)) return null;
  const fields = entries.map(([name, each]) => fieldOf(name, each, required.includes(name)));
  if (fields.some((field) => field === null)) return null;
  return { server, message, fields: fields as QuestionField[] };
}

// What the person typed in an answer, long enough to take out of what the server says back.
export const typedIn = (question: ServerQuestion, answer: QuestionAnswer): string[] =>
  (question.fields ?? []).flatMap((field) => {
    const value = answer.content?.[field.name];
    return field.kind === 'text' && typeof value === 'string' && value.length >= 6 ? [value] : [];
  });

// The answer as the server gets it: the values of the form's own fields, and only when it was sent.
export const answerFor = (question: ServerQuestion, { action, content }: QuestionAnswer) => ({
  action,
  ...(action === 'accept' &&
    question.fields && {
      content: Object.fromEntries(
        question.fields.flatMap(({ name }) =>
          content && Object.hasOwn(content, name) ? [[name, content[name] as AnswerValue]] : [],
        ),
      ),
    }),
});
