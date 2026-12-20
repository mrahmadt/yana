import { type RoutineRun, usageTokens } from '@app/contracts';
import type { TFunction } from 'i18next';
import { CircleCheck, CircleMinus, CircleStop, CircleX, SkipForward } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatDate, formatNumber, formatUsd } from '../i18n/format';

// Pieces of a run that History and Activity share.
type Translate = TFunction;

// "today 8:00 AM", "yesterday 8:00 AM", "Dec 18, 8:00 AM", in the routine's time zone. `title` starts with a capital.
export function dayTime(t: Translate, at: string, timeZone: string, title = false): string {
  const day = (when: number) =>
    formatDate(new Date(when), { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const now = Date.now();
  const which =
    day(Date.parse(at)) === day(now)
      ? 'today'
      : day(Date.parse(at)) === day(now - 86_400_000)
        ? 'yesterday'
        : day(Date.parse(at)) === day(now + 86_400_000)
          ? 'tomorrow'
          : 'other';
  const time = formatDate(at, { timeZone, timeStyle: 'short' });
  const sameYear =
    formatDate(at, { timeZone, year: 'numeric' }) === formatDate(new Date(now), { timeZone, year: 'numeric' });
  const date = formatDate(at, { timeZone, month: 'short', day: 'numeric', ...(!sameYear && { year: 'numeric' }) });
  const values = { time, date };
  if (title)
    return which === 'today'
      ? t('routines.dayTitle.today', values)
      : which === 'yesterday'
        ? t('routines.dayTitle.yesterday', values)
        : which === 'tomorrow'
          ? t('routines.dayTitle.tomorrow', values)
          : t('routines.dayTitle.other', values);
  return which === 'today'
    ? t('routines.day.today', values)
    : which === 'yesterday'
      ? t('routines.day.yesterday', values)
      : which === 'tomorrow'
        ? t('routines.day.tomorrow', values)
        : t('routines.day.other', values);
}

export function duration(t: Translate, from?: string, to?: string): string | null {
  if (!from || !to) return null;
  const seconds = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  return seconds < 120
    ? t('routines.runs.seconds', { amount: formatNumber(seconds) })
    : t('routines.runs.minutes', { amount: formatNumber(Math.round(seconds / 60)) });
}

export function RunUsage({ usage }: { usage: NonNullable<RoutineRun['usage']> }) {
  const { t } = useTranslation();
  const tokens = usageTokens(usage);
  return (
    <>
      {(usage.input !== null || usage.output !== null) && (
        <span>{t('routines.tokens', { count: tokens, amount: formatNumber(tokens) })}</span>
      )}
      <span>
        {usage.usd === null
          ? t('usage.noPrice')
          : t(usage.unpriced ? 'routines.partialEstimate' : 'routines.estimate', { amount: formatUsd(usage.usd) })}
      </span>
    </>
  );
}

export type Outcome = 'reported' | 'sent' | 'quiet' | 'failed' | 'skipped' | 'stopped';
export const outcomeOf = (run: RoutineRun, reminder: boolean): Outcome | null =>
  run.status === 'running' ? null : run.status === 'complete' ? (reminder ? 'sent' : 'reported') : run.status;
export const OUTCOME_ICON = {
  reported: CircleCheck,
  sent: CircleCheck,
  quiet: CircleMinus,
  failed: CircleX,
  skipped: SkipForward,
  stopped: CircleStop,
} as const;
export const OUTCOME_TONE: Record<Outcome, string> = {
  reported: 'ok',
  sent: 'ok',
  quiet: '',
  failed: 'error',
  skipped: '',
  stopped: '',
};
