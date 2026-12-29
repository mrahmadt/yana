import { type AssistantWork, PAGE_CHECK, type PageWatch, PageWatchSchema, type PluginCheck } from '@app/contracts';
import type { TFunction } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field } from '../components/ui';
import { isolate } from '../i18n/format';
import { dayTime } from './routine-runs';

// The routines that start when a web page changes, or when a plugin has something new.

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

// "When Gmail (Work) has something new", then how often Yana looks.
export function PluginStartText({ check }: { check: PluginCheck }) {
  const { t } = useTranslation();
  return (
    <span className="tight">
      <span>{t('routines.plugin.starts', { plugin: isolate(pluginOf(check)) })}</span>
      <span>
        {check.delivery === 'push'
          ? t('routines.plugin.immediate')
          : t('routines.plugin.every', { every: everyText(t, check.every) })}
      </span>
    </span>
  );
}
const pluginOf = ({ plugin, account }: PluginCheck) => (account ? `${plugin} (${account})` : plugin);

// What Yana asks the plugin: the tool and its arguments, as the plugin names them.
export function PluginAsks({ check }: { check: PluginCheck }) {
  const input = Object.entries(check.input);
  return (
    <span className="tight">
      <bdi dir="ltr" className="reminder-text">
        {check.event ?? check.tool}
      </bdi>
      {input.map(([name, value]) => (
        <bdi key={name} className="supporting reminder-text">
          {name}: {typeof value === 'string' ? value : JSON.stringify(value)}
        </bdi>
      ))}
    </span>
  );
}

// The same in a row of the list, with what the last check found while the checks go on.
export function WatchRowText({ routine, timeZone }: { routine: AssistantWork; timeZone: string }) {
  const { t } = useTranslation();
  const { watch, check, lastCheck: last, enabled } = routine;
  const at = last ? dayTime(t, last.at, timeZone) : '';
  return (
    <span className="tight">
      {watch && <PageStartText watch={watch} />}
      {check && <PluginStartText check={check} />}
      {check?.delivery && last?.gapAt && (
        <span>{t('routines.plugin.gap', { at: dayTime(t, last.gapAt, timeZone) })}</span>
      )}
      {enabled && (
        <span>
          {!last
            ? t('routines.page.check.none')
            : last.found === 'failed'
              ? t(check ? 'routines.plugin.check.failed' : 'routines.page.check.failed', { at })
              : watch?.phrase
                ? t(last.says ? 'routines.page.check.says' : 'routines.page.check.waits', { at })
                : t(`routines.${check && last.found !== 'first' ? 'plugin' : 'page'}.check.${last.found as 'same'}`, {
                    at,
                  })}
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
      <OftenField value={value.every} busy={busy} onChange={(every) => onChange({ ...value, every })} />
    </div>
  );
}

export function OftenField({
  value,
  busy,
  onChange,
}: {
  value: number;
  busy: boolean;
  onChange: (every: number) => void;
}) {
  const { t } = useTranslation();
  const choices = EVERY.includes(value) ? EVERY : [...EVERY, value].sort((a, b) => a - b);
  return (
    <Field label={t('routines.page.often')}>
      {(props) => (
        <select
          {...props}
          className="select"
          disabled={busy}
          value={value}
          onChange={(event) => onChange(Number(event.target.value))}
        >
          {choices.map((minutes) => (
            <option key={minutes} value={minutes}>
              {everyText(t, minutes)}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}
