import type { DocumentSealed, DocumentType } from '@app/contracts';
import type { DocumentSecrets } from './kinds';

// The identity documents of the vault in the assistant's browser: what a fill_document step types, and how a site may
// show it afterwards.

export const DOCUMENT_PARTS = [
  'number',
  'full_name',
  'given_names',
  'family_name',
  'birth_date',
  'issue_date',
  'authority',
] as const;
export type DocumentPart = (typeof DOCUMENT_PARTS)[number];
export const PART_WORDS: Record<DocumentPart, string> = {
  number: 'number',
  full_name: 'full name',
  given_names: 'given names',
  family_name: 'family name',
  birth_date: 'date of birth',
  issue_date: 'issue date',
  authority: 'issuing authority',
};
export const TYPE_WORDS: Record<DocumentType, string> = {
  passport: 'passport',
  id: 'ID card',
  residence: 'residence permit',
  driving: 'driving licence',
  other: 'other document',
};
export const isDate = (part: DocumentPart | undefined) => part === 'birth_date' || part === 'issue_date';

// The parts that a document with these saved details can fill in.
export const partsOf = (saved: DocumentSealed[]): DocumentPart[] =>
  DOCUMENT_PARTS.filter((part) => {
    if (part === 'full_name') return saved.includes('given') || saved.includes('family');
    return saved.includes(FIELD[part]);
  });
const FIELD: Record<Exclude<DocumentPart, 'full_name'>, DocumentSealed> = {
  number: 'number',
  given_names: 'given',
  family_name: 'family',
  birth_date: 'birth',
  issue_date: 'issued',
  authority: 'authority',
};
export const partValue = (secrets: DocumentSecrets, part: DocumentPart) =>
  part === 'full_name' ? [secrets.given, secrets.family].filter(Boolean).join(' ') : secrets[FIELD[part]];

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

// A day as pages write it: in numbers in any order, and with the month's English name.
function dayForms(iso: string): string[] {
  const [year = '', month = '', day = ''] = iso.split('-');
  const d = `0?${Number(day)}`;
  const m = `0?${Number(month)}`;
  const name = MONTHS[Number(month) - 1] ?? '';
  const words = `(?:${name}|${name.slice(0, 3)}${month === '09' ? '|Sept' : ''})\\.?`;
  const to = '[\\s/.,-]{1,3}';
  return [
    `${d}${to}${m}${to}${year}`,
    `${m}${to}${d}${to}${year}`,
    `${year}${to}${m}${to}${d}`,
    `${d}(?:st|nd|rd|th)?${to}${words}${to}${year}`,
    `${words}${to}${d}(?:st|nd|rd|th)?${to}${year}`,
  ];
}

// What to hide on the pages of a site where the document was filled in. Not anywhere else: a name or a day alone is an
// everyday text. Names of one or two letters stay.
export function pageForms(secrets: DocumentSecrets): RegExp {
  const names = [
    [secrets.given, secrets.family],
    [secrets.family, secrets.given],
    [secrets.given],
    [secrets.family],
    [secrets.authority],
  ]
    .map((parts) => parts.filter(Boolean).join(' '))
    .filter((name) => name.length > 2)
    .map((name) => escaped(name).replaceAll('\\s+', ',?\\s+'));
  const days = [secrets.birth, secrets.issued].flatMap((day) => (day ? dayForms(day) : []));
  const forms = [...(secrets.number ? [escaped(secrets.number)] : []), ...days, ...names];
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${forms.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
}
