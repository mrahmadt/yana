import { i18n } from '../i18n';

const DAY_MS = 86_400_000;

// Making a formatter is slow, and every message of a chat needs several each time the chat is drawn.
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify([locale, options]);
  const made = formatters.get(key) ?? new Intl.DateTimeFormat(locale, options);
  formatters.set(key, made);
  return made;
}

// When a reply was written, in the person's time zone: the time today, "Yesterday" and the time, else the date and
// the time, with the year when it is not this year. `full` is the whole date and time, for a tooltip.
export function replyTime(iso: string, now: Date, timeZone?: string, locale?: string): { short: string; full: string } {
  const at = new Date(iso);
  const day = (date: Date) =>
    formatter('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  const time = formatter(locale, { timeZone, hour: '2-digit', minute: '2-digit' }).format(at);
  const full = formatter(locale, { timeZone, dateStyle: 'full', timeStyle: 'short' }).format(at);
  const written = day(at);
  if (written === day(now)) return { short: time, full };
  if (written === day(new Date(now.getTime() - DAY_MS))) return { short: i18n.t('chat.yesterday', { time }), full };
  const sameYear = written.slice(0, 4) === day(now).slice(0, 4);
  const date = formatter(locale, {
    timeZone,
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(at);
  return { short: i18n.t('chat.dateAndTime', { date, time }), full };
}
