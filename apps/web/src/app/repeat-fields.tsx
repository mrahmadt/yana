import type { Repeat } from '@app/contracts';
import { useTranslation } from 'react-i18next';
import { Field } from '../components/ui';
import { formatDate, formatNumber } from '../i18n/format';

const patterns = ['once', 'daily', 'weekdays', 'weekly', 'monthly', 'interval'] as const;
const units = ['minutes', 'hours', 'days'] as const;
const days = [1, 2, 3, 4, 5, 6, 0];
const weekday = (day: number, style: 'short' | 'long') =>
  formatDate(new Date(Date.UTC(2023, 0, 1 + day)), { weekday: style, timeZone: 'UTC' });
const dayNames = (selected: number[], style: 'short' | 'long' = 'short') =>
  days
    .filter((day) => selected.includes(day))
    .map((day) => weekday(day, style))
    .join(', ');
const localTime = (time: string) => formatDate(`2000-01-01T${time}Z`, { timeZone: 'UTC', timeStyle: 'short' });

// `bare`: without the time of day, where that is shown beside it: "Every day".
export function RepeatDescription({
  repeat,
  time,
  paused = false,
  bare = false,
}: {
  repeat: Repeat;
  time: string;
  paused?: boolean;
  bare?: boolean;
}) {
  const { t } = useTranslation();
  if (bare)
    switch (repeat.kind) {
      case 'daily':
      case 'weekdays':
        return t(`routines.often.${repeat.kind}`);
      case 'weekly':
        return t('routines.often.weekly', { days: dayNames(repeat.days, repeat.days.length === 1 ? 'long' : 'short') });
      case 'monthly':
        return t('routines.often.monthly', { day: formatNumber(repeat.day) });
    }
  const at = localTime(time);
  let text: string;
  switch (repeat.kind) {
    case 'daily':
    case 'weekdays':
      text = t(`routines.schedule.${repeat.kind}`, { time: at });
      break;
    case 'weekly':
      text = t('routines.schedule.weekly', { days: dayNames(repeat.days), time: at });
      break;
    case 'monthly':
      text = t('routines.schedule.monthly', { day: formatNumber(repeat.day), time: at });
      break;
    case 'interval': {
      const interval = t(`routines.schedule.${repeat.unit}`, { count: repeat.every });
      text =
        repeat.days && repeat.until
          ? t('routines.schedule.window', {
              interval,
              start: at,
              end: localTime(repeat.until),
              days: dayNames(repeat.days),
            })
          : interval;
      break;
    }
  }
  return paused ? t('routines.schedule.paused', { schedule: text }) : text;
}

export function NextTimes({ times, timeZone }: { times: string[]; timeZone: string }) {
  const { t } = useTranslation();
  const year = formatDate(new Date(), { year: 'numeric', timeZone });
  const date = (at: string) =>
    formatDate(at, {
      timeZone,
      month: 'short',
      day: 'numeric',
      ...(formatDate(at, { timeZone, year: 'numeric' }) !== year && { year: 'numeric' }),
    });
  return (
    <span className="row supporting routine-times">
      {times.map((at, i) => {
        const previous = times[i - 1];
        const time = formatDate(at, { timeZone, timeStyle: 'short' });
        return (
          <time key={at} dateTime={at}>
            {previous && date(previous) === date(at) ? time : t('routines.when', { date: date(at), time })}
          </time>
        );
      })}
    </span>
  );
}

const initial = (kind: (typeof patterns)[number]): Repeat | null => {
  switch (kind) {
    case 'once':
      return null;
    case 'monthly':
      return { kind, day: 1 };
    case 'weekly':
      return { kind, days: [] };
    case 'interval':
      return { kind, unit: 'minutes', every: 30 };
    default:
      return { kind };
  }
};

type Fields = {
  repeat: Repeat | null;
  busy: boolean;
  set: (repeat: Repeat | null) => void;
};

export function RepeatPicker({ repeat, busy, set }: Fields) {
  const { t } = useTranslation();
  return (
    <Field label={t('routines.repeat')}>
      {(props) => (
        <select
          {...props}
          className="select"
          disabled={busy}
          value={repeat?.kind ?? 'once'}
          onChange={(e) => set(initial(e.target.value as (typeof patterns)[number]))}
        >
          {patterns.map((kind) => (
            <option key={kind} value={kind}>
              {t(`routines.patterns.${kind}`)}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

export function RepeatFields({ repeat, busy, set }: Fields) {
  const { t } = useTranslation();
  return (
    <>
      {repeat?.kind === 'monthly' && (
        <Field label={t('routines.monthDay')} hint={repeat.day > 28 && t('routines.skipMonth')}>
          {(props) => (
            <input
              {...props}
              className="input"
              type="number"
              min={1}
              max={31}
              required
              readOnly={busy}
              value={repeat.day || ''}
              onChange={(e) => set({ ...repeat, day: Number(e.target.value) })}
            />
          )}
        </Field>
      )}
      {repeat?.kind === 'interval' && (
        <div className="stack-8">
          <div className="routine-when">
            <Field
              label={t('routines.every')}
              error={
                !Number.isInteger(repeat.every) || repeat.every <= 0
                  ? t('routines.wholeNumber')
                  : repeat.unit === 'minutes' && repeat.every < 5
                    ? t('routines.minimum')
                    : null
              }
            >
              {(props) => (
                <input
                  {...props}
                  className="input"
                  type="number"
                  min={repeat.unit === 'minutes' ? 5 : 1}
                  required
                  readOnly={busy}
                  value={repeat.every || ''}
                  onChange={(e) => set({ ...repeat, every: Number(e.target.value) })}
                />
              )}
            </Field>
            <Field label={t('routines.unit')}>
              {(props) => (
                <select
                  {...props}
                  className="select"
                  disabled={busy}
                  value={repeat.unit}
                  onChange={(e) => {
                    const unit = e.target.value as (typeof units)[number];
                    set(unit === 'days' ? { kind: 'interval', unit, every: repeat.every } : { ...repeat, unit });
                  }}
                >
                  {units.map((unit) => (
                    <option key={unit} value={unit}>
                      {t(`routines.units.${unit}`)}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
          {repeat.unit !== 'days' && (
            <label className="check">
              <input
                type="checkbox"
                checked={!!repeat.days}
                disabled={busy}
                onChange={(e) =>
                  set(
                    e.target.checked
                      ? { ...repeat, days: [...days], until: '17:00' }
                      : { kind: 'interval', every: repeat.every, unit: repeat.unit },
                  )
                }
              />
              {t('routines.window')}
            </label>
          )}
        </div>
      )}
      {repeat && 'days' in repeat && repeat.days && (
        <fieldset className="plain-fieldset" disabled={busy}>
          <legend className="label">{t('routines.days')}</legend>
          <div className="row routine-days">
            {days.map((day) => {
              const selected = repeat.days ?? [];
              return (
                <label className="check" key={day}>
                  <input
                    type="checkbox"
                    aria-label={weekday(day, 'long')}
                    checked={selected.includes(day)}
                    onChange={(e) =>
                      set({
                        ...repeat,
                        days: e.target.checked ? [...selected, day] : selected.filter((d) => d !== day),
                      })
                    }
                  />
                  {weekday(day, 'short')}
                </label>
              );
            })}
          </div>
          {!repeat.days.length && <p className="supporting">{t('routines.pickDays')}</p>}
        </fieldset>
      )}
    </>
  );
}
