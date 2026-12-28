import { i18n } from '../i18n';
import { formatDate, formatLocale, isolate } from '../i18n/format';

const DAY_MS = 86_400_000;

// Making a formatter is slow, and every message of a chat needs several each time the chat is drawn.
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify([locale, options]);
  const made = formatters.get(key) ?? new Intl.DateTimeFormat(locale, options);
  formatters.set(key, made);
  return made;
}

const dayOf = (date: Date, timeZone?: string) =>
  formatter('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);

// When a chat's newest message was written, as short as the side menu needs, in the person's time zone: the time today,
// the weekday in the last week, else the date.
export function listTime(iso: string, now: Date, timeZone?: string, locale = formatLocale()): string {
  const at = new Date(iso);
  const [written, today] = [dayOf(at, timeZone), dayOf(now, timeZone)];
  const days = Math.round((Date.parse(today) - Date.parse(written)) / DAY_MS);
  if (days <= 0) return formatter(locale, { timeZone, timeStyle: 'short' }).format(at);
  if (days < 7) return formatter(locale, { timeZone, weekday: 'short' }).format(at);
  const sameYear = written.slice(0, 4) === today.slice(0, 4);
  return formatter(locale, {
    timeZone,
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(at);
}

// When a reply was written, in the person's time zone: the time today, "Yesterday" and the time, else the date and
// the time, with the year when it is not this year. `full` is the whole date and time, for a tooltip.
export function replyTime(
  iso: string,
  now: Date,
  timeZone?: string,
  locale = formatLocale(),
): { short: string; full: string } {
  const at = new Date(iso);
  const day = (date: Date) => dayOf(date, timeZone);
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

// When a reminder is or was due, as people say it: "today at 5:00 PM", "Sat, Jan 2 at 9:00 AM". The year shows only half
// a year or more away, and the time zone only when it is not the device's.
export function reminderTime(
  iso: string,
  timeZone: string,
  now = new Date(),
  deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): string {
  const time = formatDate(iso, { timeZone, timeStyle: 'short' });
  const days = Math.round((Date.parse(dayOf(new Date(iso), timeZone)) - Date.parse(dayOf(now, timeZone))) / DAY_MS);
  const date = formatDate(iso, {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(Math.abs(days) > 182 && { year: 'numeric' }),
  });
  const when =
    days === 0
      ? i18n.t('routines.dueWhen.today', { time })
      : days === 1
        ? i18n.t('routines.dueWhen.tomorrow', { time })
        : days === -1
          ? i18n.t('routines.dueWhen.yesterday', { time })
          : i18n.t('routines.dueWhen.other', { date, time });
  return timeZone === deviceZone ? when : i18n.t('routines.dueWhen.zone', { when, zone: isolate(timeZone) });
}
