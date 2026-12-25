import { type AssistantWork, PAGE_CHECK, type PageWatch, PageWatchSchema } from '@app/contracts';
import type { TFunction } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field } from '../components/ui';
import { isolate } from '../i18n/format';
import { dayTime } from './routine-runs';

// The routines that start when a web page changes.

export type PageDraft = { url: string; phrase: string; every: number };
export const pageDraft = (watch?: PageWatch | null): PageDraft => ({
  url: watch?.url ?? '',
  phrase: watch?.phrase ?? '',
  every: watch?.every ?? PAGE_CHECK.usual,
});
export const pageOf = (draft: PageDraft) => PageWatchSchema.safeParse(draft).data ?? null;

const siteOf = (url: string) => new URL(url).hostname.replace(/^www\./, '');
const EVERY = [5, 15, 30, 60, 180, 360, 720, 1440];
const everyText = (t: TFunction, minutes: number) =>
  minutes % 1440 === 0
    ? t('routines.schedule.days', { count: minutes / 1440 })
    : minutes % 60 === 0
      ? t('routines.schedule.hours', { count: minutes / 60 })
      : t('routines.schedule.minutes', { count: minutes });

// "When example.com changes", then how often Yana looks.
export function PageStartText({ watch }: { watch: PageWatch }) {
  const { t } = useTranslation();
  const site = isolate(siteOf(watch.url));
  return (
    <span className="tight">
      <span>
        {watch.phrase
          ? t('routines.page.says', { site, words: isolate(watch.phrase) })
          : t('routines.page.changes', { site })}
      </span>
      <span>{t('routines.page.every', { every: everyText(t, watch.every) })}</span>
    </span>
  );
}

// The same in a row of the list, with what the last check found while the checks go on.
export function PageRowText({ routine, timeZone }: { routine: AssistantWork; timeZone: string }) {
  const { t } = useTranslation();
  const { watch, lastCheck: last, enabled } = routine;
  if (!watch) return null;
  const at = last ? dayTime(t, last.at, timeZone) : '';
  return (
    <span className="tight">
      <PageStartText watch={watch} />
      {enabled && (
        <span>
          {!last
            ? t('routines.page.check.none')
            : last.found === 'failed'
              ? t('routines.page.check.failed', { at })
              : watch.phrase
                ? t(last.says ? 'routines.page.check.says' : 'routines.page.check.waits', { at })
                : t(`routines.page.check.${last.found}`, { at })}
        </span>
      )}
    </span>
  );
}

// Which page, the words it must start to say, and how often Yana looks.
export function PageFields({
  value,
  busy,
  onChange,
}: {
  value: PageDraft;
  busy: boolean;
  onChange: (value: PageDraft) => void;
}) {
  const { t } = useTranslation();
  const [left, setLeft] = useState(false);
  const wrong = left && !!value.url.trim() && !pageOf(value);
  const choices = EVERY.includes(value.every) ? EVERY : [...EVERY, value.every].sort((a, b) => a - b);
  return (
    <div className="stack">
      <Field
        label={t('routines.page.address')}
        hint={t('routines.page.addressHint')}
        error={wrong ? t('routines.page.addressWrong') : null}
      >
        {(props) => (
          <input
            {...props}
            className="input"
            type="url"
            inputMode="url"
            dir="ltr"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            readOnly={busy}
            maxLength={2000}
            value={value.url}
            onBlur={() => setLeft(true)}
            onChange={(event) => onChange({ ...value, url: event.target.value })}
          />
        )}
      </Field>
      <Field label={t('routines.page.words')} hint={t('routines.page.wordsHint')}>
        {(props) => (
          <input
            {...props}
            className="input"
            dir="auto"
            readOnly={busy}
            maxLength={200}
            value={value.phrase}
            onChange={(event) => onChange({ ...value, phrase: event.target.value })}
          />
        )}
      </Field>
      <Field label={t('routines.page.often')}>
        {(props) => (
          <select
            {...props}
            className="select"
            disabled={busy}
            value={value.every}
            onChange={(event) => onChange({ ...value, every: Number(event.target.value) })}
          >
            {choices.map((minutes) => (
              <option key={minutes} value={minutes}>
                {everyText(t, minutes)}
              </option>
            ))}
          </select>
        )}
      </Field>
    </div>
  );
}
