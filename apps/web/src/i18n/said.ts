import type { Said } from '@app/text';
import { i18n } from '.';
import { formatNumber, isolate } from './format';

// A sentence that the server wrote, in the language of the interface: the text of its key, else the server's English.
// In English it is always the server's own sentence, which may name the field ("name: Enter a name").
export function saidText({ message, textKey, textValues = {} }: Said): string {
  if (i18n.language === 'en' || !textKey) return message;
  const key = `server:${textKey}`;
  const values = Object.fromEntries(
    Object.entries(textValues).map(([name, value]) => [
      name,
      typeof value === 'string'
        ? isolate(value)
        : typeof value === 'object'
          ? // A sentence inside another one: the outer text has the full stop.
            saidText(value).replace(/\.$/, '')
          : // `count` stays a number: it picks the plural form.
            name === 'count'
            ? value
            : formatNumber(value),
    ]),
  );
  // The types know the web's own texts only.
  return i18n.exists(key, values) ? String(i18n.t(key as never, values)) : message;
}
