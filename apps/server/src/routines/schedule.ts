import type { LocalMinute, Repeat } from '@app/contracts';
import { BadRequestException } from '@nestjs/common';
import { dueInstant, localMinute } from './clock';

const MINUTE = 60000;
const DAY = 1440 * MINUTE;
const minutesOf = (rule: Extract<Repeat, { kind: 'interval' }>) =>
  rule.every * { minutes: 1, hours: 60, days: 1440 }[rule.unit];

// Calendar arithmetic takes place on a local, uniform clock. Convert to an instant only in the space's zone.
const wall = ({ date, time }: LocalMinute) => Date.parse(`${date}T${time}Z`);
const parts = (ms: number): LocalMinute => {
  const value = new Date(ms).toISOString();
  return { date: value.slice(0, 10), time: value.slice(11, 16) };
};
const instant = (ms: number, zone: string) => {
  const { date, time } = parts(ms);
  return dueInstant(date, time, zone).getTime();
};

// The first implicit interval advances the same local clock as all later intervals. Converting
// elapsed UTC time back to a repeated hour would run it an hour early.
export function intervalStart(sent: Date, rule: Extract<Repeat, { kind: 'interval' }>, zone: string) {
  const local = Date.parse(`${localMinute(sent, zone).replace(' ', 'T')}Z`);
  const first = local + minutesOf(rule) * MINUTE;
  if (first >= Date.parse('9999-12-31')) throw new BadRequestException('Choose a shorter repeat.');
  return parts(first);
}

function matches(date: Date, rule: Repeat) {
  const weekday = date.getUTCDay();
  switch (rule.kind) {
    case 'monthly':
      return rule.day === date.getUTCDate();
    case 'weekdays':
      return weekday > 0 && weekday < 6;
    case 'daily':
      return true;
    default:
      return !rule.days || rule.days.includes(weekday);
  }
}

// A day is normally one arithmetic progression. Only a day crossing a clock change needs individual
// conversions. A skipped time can coincide with a real one; count that instant only once.
function* batches(start: LocalMinute, rule: Repeat, zone: string, from: string) {
  const origin = wall(start);
  const firstTime = origin - Date.parse(start.date);
  const step = rule.kind === 'interval' ? minutesOf(rule) * MINUTE : DAY;
  const end =
    rule.kind === 'interval' && rule.until
      ? wall({ date: start.date, time: rule.until }) - Date.parse(start.date)
      : DAY;
  const continuous = rule.kind === 'interval' && !rule.until;
  for (let day = Math.max(Date.parse(from), Date.parse(start.date)); day <= Date.parse('9999-12-31'); day += DAY) {
    if (!matches(new Date(day), rule)) continue;
    const first = continuous ? origin + Math.max(0, Math.ceil((day - origin) / step)) * step : day + firstTime;
    if (first >= day + DAY) {
      day = Math.floor(first / DAY) * DAY - DAY;
      continue;
    }
    const count = Math.ceil((day + end - first) / step);
    const at = instant(first, zone);
    const span = (count - 1) * step;
    const until = rule.kind === 'interval' ? rule.until : undefined;
    const allowed = (stamp: number) => !until || localMinute(new Date(stamp), zone).slice(11) < until;
    if ((!span || instant(first + span, zone) === at + span) && allowed(at + span)) {
      yield { first, at, count, step };
      continue;
    }
    const times = new Map<number, number>();
    for (let i = 0; i < count; i++) {
      const local = first + i * step;
      times.set(instant(local, zone), local);
    }
    let previous = Number.NEGATIVE_INFINITY;
    for (const [time, local] of [...times].sort(([a], [b]) => a - b)) {
      if (time - previous < 5 * MINUTE || !allowed(time)) continue;
      previous = time;
      yield { first: local, at: time, count: 1, step };
    }
  }
}

type Slot = LocalMinute & { at: Date };
// With a pending minute, count from it through now for the timer. Without one, skip the past for
// creation, preview and resume. Never use the actual delivery time as a repeat's starting point.
export function schedule(start: LocalMinute, rule: Repeat, zone: string, now: Date, pending?: LocalMinute) {
  const next: Slot[] = [];
  const from = pending?.date ?? localMinute(now, zone).slice(0, 10);
  const lower = pending ? dueInstant(pending.date, pending.time, zone).getTime() : now.getTime() + 1;
  let dueAt: Date | undefined;
  let elapsed = 0;
  for (const { first, at, count, step } of batches(start, rule, zone, from)) {
    const begin = Math.max(0, Math.ceil((lower - at) / step));
    if (begin >= count) continue;
    const last = Math.min(count - 1, Math.floor((now.getTime() - at) / step));
    if (last >= begin) {
      elapsed += last - begin + 1;
      dueAt = new Date(at + step * last);
    }
    for (let i = Math.max(begin, last + 1); i < count; i++) {
      next.push({ ...parts(first + i * step), at: new Date(at + i * step) });
      if (next.length === 3) return { next, dueAt, missed: Math.max(0, elapsed - 1) };
    }
  }
  throw new BadRequestException('Choose a nearer start date or a shorter repeat.');
}

// Tool results use the server's language. The settings page formats these same parts in its own locale.
export function pattern(rule: Repeat, time: string) {
  const days = (values: number[]) =>
    values.map((day) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][day]).join(', ');
  switch (rule.kind) {
    case 'daily':
      return `Every day at ${time}`;
    case 'weekdays':
      return `Weekdays at ${time}`;
    case 'weekly':
      return `${days(rule.days)} at ${time}`;
    case 'monthly':
      return `Day ${rule.day} of every month at ${time}`;
    case 'interval': {
      const every = `Every ${rule.every === 1 ? rule.unit.slice(0, -1) : `${rule.every} ${rule.unit}`}`;
      return rule.days ? `${every} from ${time} until ${rule.until} on ${days(rule.days)}` : every;
    }
  }
}
