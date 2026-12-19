// Use the same time zones as Settings, including fixed offsets like +0530. The database and the
// browser can both have a different idea of the local zone.
const formats = new Map<string, Intl.DateTimeFormat>();

export function localMinute(instant: Date, zone: string): string {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formats.set(zone, format);
  }
  const parts = format.formatToParts(instant);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}

// Start with yesterday's offset so a repeated minute means its first occurrence. Correct for a
// clock change if the minute exists; if skipped, use the same minute after the gap.
export function dueInstant(date: string, time: string, zone: string): Date {
  const wall = Date.parse(`${date}T${time}Z`);
  const local = (ms: number) => Date.parse(`${localMinute(new Date(ms), zone).replace(' ', 'T')}Z`);
  const yesterday = wall - 86_400_000;
  const first = wall + (yesterday - local(yesterday));
  const corrected = first + (wall - local(first));
  return new Date(corrected === first || local(corrected) === wall ? corrected : first);
}
