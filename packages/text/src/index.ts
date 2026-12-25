import en from './locales/en.json' with { type: 'json' };
import type Resources from './resources';

// The texts that Yana's server writes for people, by key (docs/translating.md). The server writes the English and sends
// the key and its values beside it; the web shows the key's text in the person's language. `resources.d.ts` is generated
// from `locales/en.json`: run `pnpm --filter @app/web run text:types` after changing it.

type Texts = Resources['en'];
// "name_one" and "name_other" are one text, with the plural form that `count` picks.
type Base<K extends string> = K extends `${infer B}_${'one' | 'other'}` ? B : K;
type Section = keyof Texts & string;
export type TextKey = { [S in Section]: `${S}.${Base<keyof Texts[S] & string>}` }[Section];

type English<K extends string> = K extends `${infer S extends Section}.${infer N}`
  ? N extends keyof Texts[S]
    ? Texts[S][N]
    : `${N}_other` extends keyof Texts[S]
      ? Texts[S][`${N}_other`]
      : never
  : never;
type Names<T> = T extends `${string}{{${infer Name}}}${infer Rest}` ? Name | Names<Rest> : never;
// A value can be a text itself, such as "The server" in the place of a provider's name.
export type TextValues = Record<string, string | number | Said>;
// The values a text needs, as the arguments after its key: none for a text without any.
export type ValuesOf<K extends TextKey> = [Names<English<K>>] extends [never]
  ? []
  : [values: { [N in Names<English<K>>]: N extends 'count' ? number : string | number | Said }];

// A sentence for people, with its key and values. Without a key it is shown in English in every language.
export type Said = { message: string; textKey?: string; textValues?: TextValues };

const texts: Record<string, Record<string, string>> = en;
const plural = new Intl.PluralRules('en');

export function say<K extends TextKey>(key: K, ...[given]: ValuesOf<K>): Said {
  const values = given as TextValues | undefined;
  const [section = '', name = ''] = key.split('.');
  const english = texts[section]?.[name] ?? texts[section]?.[`${name}_${plural.select(Number(values?.count))}`] ?? key;
  const message = english.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    const value = values?.[name];
    return typeof value === 'object' ? value.message : String(value);
  });
  return { message, textKey: key, ...(values && { textValues: values }) };
}

// The same sentence with `change` done to its words, as to take a secret out of them.
export const changed = (said: Said, change: (words: string) => string): Said => ({
  ...said,
  message: change(said.message),
  ...(said.textValues && {
    textValues: Object.fromEntries(
      Object.entries(said.textValues).map(([name, value]) => [
        name,
        typeof value === 'string' ? change(value) : typeof value === 'object' ? changed(value, change) : value,
      ]),
    ),
  }),
});

// The English of a text.
export const text = <K extends TextKey>(key: K, ...values: ValuesOf<K>): string => say(key, ...values).message;

// The English of a text for a schema's message. A schema's problem holds only a sentence, so its key is remembered here
// for the answer (`saidOf`).
const problems = new Map<string, Said>();
export function problem<K extends TextKey>(key: K, ...values: ValuesOf<K>): string {
  const said = say(key, ...values);
  problems.set(said.message, said);
  return said.message;
}
export const saidOf = (message: string): Said => problems.get(message) ?? { message };

// Words that no screen shows, in English only: for a program that calls the API wrongly, or for an AI model.
export const untranslated = (message: string): Said => ({ message });

export { en };
