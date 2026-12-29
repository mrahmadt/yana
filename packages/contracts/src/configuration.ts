import { z } from 'zod';

export const ImageSchema = z
  .string()
  .max(255)
  .regex(/^ghcr\.io(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*){2,}@sha256:[0-9a-f]{64}$/);

export const PlainTextSchema = z
  .string()
  .max(500)
  .regex(/^[^\p{Cc}<>]+$/u)
  .refine((text) => text.trim().length > 0);
export const LocalizedSchema = z.strictObject({ en: PlainTextSchema, ar: PlainTextSchema, es: PlainTextSchema });
export type Localized = z.output<typeof LocalizedSchema>;

const Scope = z.enum(['admin', 'installation', 'account', 'assistant']);
export type ConfigurationScope = z.output<typeof Scope>;
const FieldId = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)
  .refine((id) => {
    const name = id.replace(/[-_]/g, '').toLowerCase();
    return (
      !Object.hasOwn(Object.prototype, id) &&
      !/^(prototype|key|auth|authorization|cookie|env|environment|headers?|command|args|settings|hostservices|consent)$/.test(
        name,
      ) &&
      !/(apikey|privatekey|credential|password|secret|token|launch|transcription|speechconsent)/.test(name)
    );
  });
const Option = z
  .string()
  .max(128)
  .regex(/^[^\p{Cc}<>]+$/u)
  .refine((value) => value.trim() !== '' && !Object.hasOwn(Object.prototype, value));
const Options = z
  .array(Option)
  .min(1)
  .max(100)
  .refine((options) => new Set(options).size === options.length);
// Check raw keys before record parsing drops __proto__.
function boundedRecord(max: number) {
  return (input: unknown) => {
    if (!input || typeof input !== 'object' || Object.hasOwn(input, '__proto__') || Object.keys(input).length > max)
      return null;
    return input;
  };
}
const Labels = z.preprocess(boundedRecord(100), z.record(Option, LocalizedSchema));
const Text = z
  .string()
  .max(2048)
  .regex(/^[^\p{Cc}]+$/u)
  .refine((value) => value.trim().length > 0);
const Schema = z.union([
  z.strictObject({ type: z.literal('boolean'), default: z.boolean().optional() }),
  z
    .strictObject({ type: z.literal('integer'), minimum: z.int(), maximum: z.int(), default: z.int().optional() })
    .refine((s) => s.minimum <= s.maximum),
  z.strictObject({
    type: z.literal('string'),
    maxLength: z.int().min(1).max(2048),
    format: z.literal('uri').optional(),
    default: Text.optional(),
  }),
  z.strictObject({ type: z.literal('string'), enum: Options, labels: Labels, default: Option.optional() }),
  z.strictObject({
    type: z.literal('array'),
    items: z.strictObject({ type: z.literal('string'), enum: Options }),
    labels: Labels,
    maxItems: z.int().min(1).max(100),
    default: z.array(Option).max(100).optional(),
  }),
]);

export type ConfigurationValue = boolean | number | string | string[];
export type ConfigurationValues = Record<string, ConfigurationValue>;

function matches(schema: z.output<typeof Schema>, value: ConfigurationValue) {
  switch (schema.type) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'integer':
      return (
        typeof value === 'number' && Number.isSafeInteger(value) && value >= schema.minimum && value <= schema.maximum
      );
    case 'string': {
      if (typeof value !== 'string') return false;
      if ('enum' in schema) return schema.enum.includes(value);
      if (value.length > schema.maxLength || !Text.safeParse(value).success) return false;
      if (!schema.format) return true;
      const url = URL.parse(value);
      return /^https:\/\/[^/\s\\@]+(?:[/?#]|$)/i.test(value) && !!url && !url.username && !url.password;
    }
    case 'array':
      return (
        Array.isArray(value) &&
        value.length <= schema.maxItems &&
        new Set(value).size === value.length &&
        value.every((item) => schema.items.enum.includes(item))
      );
  }
}

const Field = z
  .strictObject({
    scope: Scope,
    label: LocalizedSchema,
    help: LocalizedSchema,
    required: z.boolean(),
    tools: z
      .array(z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/))
      .min(1)
      .max(100)
      .refine((tools) => new Set(tools).size === tools.length),
    schema: Schema,
  })
  .refine(({ schema }) => {
    if ('labels' in schema) {
      const options = schema.type === 'array' ? schema.items.enum : schema.enum;
      if (
        Object.keys(schema.labels).length !== options.length ||
        !options.every((option) => Object.hasOwn(schema.labels, option))
      )
        return false;
    }
    return schema.default === undefined || matches(schema, schema.default);
  });
export type ConfigurationField = z.output<typeof Field>;
export const ConfigurationFieldsSchema = z
  .preprocess(boundedRecord(50), z.record(FieldId, Field))
  .refine((fields) => Object.keys(fields).length > 0);
export type ConfigurationFields = z.output<typeof ConfigurationFieldsSchema>;

export function validConfiguration(
  fields: ConfigurationFields,
  scope: ConfigurationScope,
  values: ConfigurationValues,
): boolean {
  for (const [id, value] of Object.entries(values)) {
    const field = fields[id];
    if (!Object.hasOwn(fields, id) || !field || field.scope !== scope || !matches(field.schema, value)) return false;
  }
  return Object.entries(fields).every(
    ([id, field]) =>
      field.scope !== scope || !field.required || field.schema.default !== undefined || Object.hasOwn(values, id),
  );
}

export const ConfigurationSaveSchema = z.strictObject({
  image: ImageSchema,
  version: z.string().min(1).max(255).nullable(),
  values: z.preprocess(
    boundedRecord(50),
    z.record(FieldId, z.union([z.boolean(), z.int(), Text, z.array(Option).max(100)])),
  ),
});
export type ConfigurationView = z.output<typeof ConfigurationSaveSchema> & {
  fields: ConfigurationFields;
  scope: ConfigurationScope;
};
