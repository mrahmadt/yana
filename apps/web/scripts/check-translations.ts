// Finds where a language's file does not match the English one: a missing or unknown key, a missing plural form, and
// other {{values}} or tags (docs/translating.md). It reads every file in src/locales, also of a language that is not
// turned on yet. It cannot see that an English text changed its meaning.
//
//   node scripts/check-translations.ts   fails on any difference
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const LOCALES = join(import.meta.dirname, '../src/locales');

// The values that hold a plural's number: `count`, or `amount` when the screen formats it.
const NUMBERS = new Set(['{{count}}', '{{amount}}']);

type Texts = Map<string, string>;

function textsOf(value: unknown, path = ''): Texts {
  if (typeof value !== 'object' || value === null) return new Map([[path, String(value)]]);
  return new Map(Object.entries(value).flatMap(([key, inner]) => [...textsOf(inner, path ? `${path}.${key}` : key)]));
}

// The {{values}} and the tags of a text, such as `{{name}}`, `<page>`, `</page>` and `<names/>`.
const partsOf = (text: string) =>
  new Set([
    ...[...text.matchAll(/\{\{\s*([^},\s]+)[^}]*\}\}/g)].map(([, name]) => `{{${name}}}`),
    ...(text.match(/<\/?[A-Za-z]\w*\s*\/?>/g) ?? []).map((tag) => tag.replace(/\s/g, '')),
  ]);

// What is wrong with a language's file, one line for each problem.
export function translationProblems(language: string, english: unknown, translated: unknown): string[] {
  const en = textsOf(english);
  const texts = textsOf(translated);
  const rules = new Intl.PluralRules(language);
  const forms = rules.resolvedOptions().pluralCategories;
  // A form for one number only, such as Arabic's "two", may say it in words and leave the number out.
  const small = Array.from({ length: 200 }, (_, n) => rules.select(n));
  const sayable = new Set(forms.filter((form) => small.filter((each) => each === form).length === 1));

  const problems: string[] = [];
  const known = new Set<string>();
  const compare = (key: string, source: string, optional: Set<string>, missing: string) => {
    known.add(key);
    const text = texts.get(key);
    if (!text?.trim()) {
      problems.push(`${language}: ${key}  ${missing}`);
      return;
    }
    const wanted = partsOf(source);
    const has = partsOf(text);
    const lacks = [...wanted].filter((part) => !has.has(part) && !optional.has(part));
    const extra = [...has].filter((part) => !wanted.has(part));
    if (lacks.length > 0) problems.push(`${language}: ${key}  lacks ${lacks.join(' ')} of the English text`);
    if (extra.length > 0) problems.push(`${language}: ${key}  has ${extra.join(' ')}, which the English text lacks`);
  };

  for (const [key, text] of en) {
    const base = key.replace(/_(one|other)$/, '');
    if (base === key || !en.has(`${base}_other`)) compare(key, text, new Set(), 'is missing');
    else if (key.endsWith('_other'))
      for (const form of forms)
        compare(`${base}_${form}`, text, sayable.has(form) ? NUMBERS : new Set(), `plural form "${form}" is missing`);
  }
  for (const key of texts.keys()) if (!known.has(key)) problems.push(`${language}: ${key}  is not a key of en.json`);
  return problems;
}

function main(): void {
  const read = (file: string): unknown => JSON.parse(readFileSync(join(LOCALES, file), 'utf8'));
  const english = read('en.json');
  const files = readdirSync(LOCALES).filter((file) => file.endsWith('.json') && file !== 'en.json');
  const problems = files.flatMap((file) => translationProblems(file.replace('.json', ''), english, read(file)));
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) {
    console.error(`\n${problems.length} problem(s) in the translations in src/locales. See docs/translating.md.`);
    process.exit(1);
  }
  console.log(`The translations match en.json: ${files.length} file(s).`);
}

if (import.meta.main) main();
