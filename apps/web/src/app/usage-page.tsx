import {
  type ServerUsage,
  type SpaceUsage,
  type SpaceView,
  type UsageAssistantRow,
  type UsageBar,
  type UsageKindRow,
  type UsageModelRow,
  type UsagePeriod,
  type UsagePersonRow,
  type UsageSeries,
  type UsageTotals,
  usageTokens,
} from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { Archive, Info, Lightbulb, UserRound } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useOutletContext, useParams } from 'react-router';
import { api } from '../api';
import { Kite } from '../components/kite';
import { Loading } from '../components/loading';
import { Disclosure } from '../components/overlay';
import { LoadProblem } from '../components/page-state';
import { Tabs } from '../components/tabs';
import { Notice } from '../components/ui';
import { formatDate, formatDateRange, formatNumber, formatUsd, formatUsdPlain } from '../i18n/format';
import { SettingsPage } from './settings-pages';
import type { ShellContext } from './shell';
import { PersonMark } from './sidebar';

const PERIODS: UsagePeriod[] = ['today', '30d', 'all'];

export function ServerUsagePage() {
  return <Usage scope={{ kind: 'server' }} />;
}

export function SpaceUsagePage() {
  const { me } = useOutletContext<ShellContext>();
  const { spaceId } = useParams();
  const space = me.spaces.find((item) => item.id === spaceId);
  if (!space) return <Navigate to="/" replace />;
  return <Usage key={space.id} scope={{ kind: 'space', space }} />;
}

type Scope = { kind: 'server' } | { kind: 'space'; space: SpaceView };
type View = 'models' | 'activity' | 'people' | 'assistants';
type Report = ServerUsage | SpaceUsage;

function Usage({ scope }: { scope: Scope }) {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const [period, setPeriod] = useState<UsagePeriod>('30d');
  const views: View[] = scope.kind === 'server' ? ['models', 'activity', 'people'] : ['assistants', 'models'];
  const [view, setView] = useState<View>(views[0] ?? 'models');
  const path = scope.kind === 'server' ? '/api/settings/usage' : `/api/spaces/${scope.space.id}/usage`;
  // The person, the scope and the period name the report: a late answer for another one never shows here.
  const report = useQuery({
    queryKey: ['usage', me.user.id, path, period],
    // Offline, the read fails and offers Try again rather than waiting without end.
    networkMode: 'always',
    queryFn: () => api<Report>('GET', `${path}?period=${period}`),
  });
  const data = report.data;
  return (
    <SettingsPage
      group={scope.kind}
      groupName={scope.kind === 'server' ? t('settings.groups.server') : scope.space.name}
      title={t('settings.pages.space.usage')}
      intro={scope.kind === 'server' ? t('usage.introServer') : t('usage.intro', { name: scope.space.name })}
      action={
        <select
          className="select"
          aria-label={t('usage.period')}
          value={period}
          onChange={(event) => setPeriod(event.target.value as UsagePeriod)}
        >
          {PERIODS.map((each) => (
            <option key={each} value={each}>
              {t(`usage.periods.${each}`)}
            </option>
          ))}
        </select>
      }
    >
      {report.isPending ? (
        <Loading shape="rows" label={t('usage.loading')} />
      ) : report.isError || !data ? (
        <LoadProblem
          error={report.error}
          title={t('usage.loadFailed')}
          busy={report.isFetching}
          onRetry={() => void report.refetch()}
        />
      ) : data.total.calls === 0 ? (
        <>
          <Notice>
            <p>{t('usage.empty')}</p>
          </Notice>
          <Voice data={data} />
        </>
      ) : (
        <>
          <Summary data={data} />
          <Tabs<View>
            label={t('usage.group')}
            tabs={views.map((id) => ({ id, label: t(`usage.views.${id}`) }))}
            selected={view}
            onSelect={setView}
          >
            <Breakdown data={data} view={view} />
          </Tabs>
          <Voice data={data} />
          <Disclosure label={t('usage.calculation')}>
            <Calculation data={data} />
          </Disclosure>
        </>
      )}
    </SettingsPage>
  );
}

// Tokens, or a dash when no call reported any.
function Count({ value }: { value: number | null }) {
  const { t } = useTranslation();
  return value === null ? (
    <>
      <span aria-hidden="true">{t('usage.missingCount')}</span>
      <span className="visually-hidden">{t('usage.countUnavailable')}</span>
    </>
  ) : (
    formatNumber(value)
  );
}

function Tokens({ totals }: { totals: UsageTotals }) {
  return totals.input === null && totals.output === null ? <Count value={null} /> : formatNumber(usageTokens(totals));
}

const costText = (t: TFunction, totals: UsageTotals) =>
  totals.usd === null ? t('usage.noPrice') : formatUsd(totals.usd);

function Cost({ totals }: { totals: UsageTotals }) {
  const { t } = useTranslation();
  return costText(t, totals);
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="usage-line">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

// What the period cost, or its tokens when nothing has a price, with a bar for each day.
function Summary({ data }: { data: Report }) {
  const { t } = useTranslation();
  const { total, series } = data;
  const priced = total.usd !== null;
  // The days since the use began in this period: a new server's average does not count the days before it.
  const began = series.bars.findIndex((bar) => bar.tokens > 0 || bar.usd !== null);
  const days =
    series.step === 'month' && data.from
      ? Math.ceil((Date.parse(data.to) - Date.parse(data.from)) / 86_400_000)
      : series.bars.length - Math.max(began, 0);
  return (
    <section className="card usage-summary">
      <div className="usage-top">
        <div>
          <span className="supporting">
            {t(!priced ? 'usage.tokens' : total.unpriced > 0 ? 'usage.partialCost' : 'usage.cost')}
          </span>
          <p className="usage-figure">{priced ? <Cost totals={total} /> : <Tokens totals={total} />}</p>
        </div>
        <div className="supporting">
          {priced && days > 1 && Number(total.usd) / days >= 0.01 && (
            <p>{t('usage.perDay', { amount: formatUsd(Number(total.usd) / days) })}</p>
          )}
          <p>{priced ? <TokenWords totals={total} /> : t('usage.noPrice')}</p>
        </div>
      </div>
      {series.bars.length > 1 && <Bars series={series} byCost={Number(total.usd) > 0} />}
      {data.plans.calls > 0 && (
        <p className="supporting">
          {data.api.calls > 0 && `${t('usage.split', { api: costText(t, data.api), plans: costText(t, data.plans) })} `}
          {t('usage.planRates')}
        </p>
      )}
      {total.unpriced > 0 && (
        <p className="usage-partial label">
          <Info className="usage-icon" size={16} aria-hidden="true" />
          {t('usage.unpriced', { count: total.unpriced, amount: formatNumber(total.unpriced) })}
        </p>
      )}
    </section>
  );
}

// Voice through the AI providers: its minutes and characters, as its price is not known.
function Voice({ data }: { data: Report }) {
  const { t } = useTranslation();
  const voice = 'voice' in data ? data.voice : null;
  if (!voice) return null;
  const { dictationMs, readAloudCharacters, plugins } = voice;
  const minutes = (ms: number) => formatNumber(ms / 60_000, { maximumFractionDigits: 1 });
  return (
    <section className="card stack-8">
      <h2 className="usage-heading">{t('usage.voice.title')}</h2>
      <dl className="usage-lines">
        <Line label={t('usage.voice.dictation')}>{t('usage.voice.minutes', { minutes: minutes(dictationMs) })}</Line>
        <Line label={t('usage.voice.readAloud')}>
          {t('usage.voice.characters', { count: readAloudCharacters, amount: formatNumber(readAloudCharacters) })}
        </Line>
        {plugins && (
          <>
            <Line label={t('usage.voice.plugins')}>{t('usage.voice.minutes', { minutes: minutes(plugins.ms) })}</Line>
            <Line label={t('usage.voice.month')}>
              {plugins.minutes === null
                ? t('usage.voice.minutes', { minutes: minutes(plugins.monthMs) })
                : t('usage.voice.limit', { minutes: minutes(plugins.monthMs), limit: formatNumber(plugins.minutes) })}
            </Line>
          </>
        )}
      </dl>
      <p className="supporting">{t('usage.voice.price')}</p>
    </section>
  );
}

function TokenWords({ totals }: { totals: UsageTotals }) {
  const { t } = useTranslation();
  if (totals.input === null && totals.output === null) return t('usage.countUnavailable');
  const tokens = usageTokens(totals);
  return t('routines.tokens', { count: tokens, amount: formatNumber(tokens) });
}

// A bar for each day or month, the last one being now.
function Bars({ series: { step, bars }, byCost }: { series: UsageSeries; byCost: boolean }) {
  const { t } = useTranslation();
  const value = (bar: UsageBar) => (byCost ? Number(bar.usd ?? 0) : bar.tokens);
  const words = (bar: UsageBar) =>
    byCost
      ? formatUsdPlain(bar.usd ?? 0)
      : t('routines.tokens', { count: bar.tokens, amount: formatNumber(bar.tokens) });
  const day = (date: string) =>
    formatDate(`${date}T00:00Z`, {
      timeZone: 'UTC',
      month: 'short',
      ...(step === 'day' ? { day: 'numeric' } : { year: 'numeric' }),
    });
  const first = bars[0];
  const top = bars.reduce((most, bar) => (value(bar) > value(most) ? bar : most), bars[0] as UsageBar);
  const middle = bars.length > 6 ? bars[Math.floor(bars.length / 2)] : undefined;
  if (!first || value(top) === 0) return null;
  return (
    <div>
      <div
        className="usage-bars"
        role="img"
        aria-label={t(`usage.chart.${step}`, { from: day(first.date), day: day(top.date), amount: words(top) })}
      >
        {bars.map((bar) => (
          <span key={bar.date} className="usage-bar" title={`${day(bar.date)}: ${words(bar)}`}>
            <span style={{ blockSize: `${(value(bar) / value(top)) * 100}%` }} />
          </span>
        ))}
      </div>
      <div className="usage-axis" aria-hidden="true">
        <span>{day(first.date)}</span>
        {middle && <span>{day(middle.date)}</span>}
        <span>{t(`usage.chart.now.${step}`)}</span>
      </div>
    </div>
  );
}

type Row = { key: string; mark?: ReactNode; name: string; detail?: string; totals: UsageTotals };

function rowsOf(data: Report, view: View, t: TFunction): Row[] {
  if (view === 'models')
    return data.models.map((row: UsageModelRow) => ({
      key: `${row.provider}\n${row.model}`,
      totals: row,
      name: row.name,
      detail:
        row.provider === 'chatgpt'
          ? t('usage.route.chatgpt')
          : row.provider === 'openai-compatible'
            ? t('usage.route.own')
            : (row.providerLabel ?? t('usage.route.gone')),
    }));
  if (view === 'activity' && 'activity' in data)
    return data.activity.map((row: UsageKindRow) => ({
      key: row.kind,
      totals: row,
      name: t(`usage.kinds.${row.kind}`),
    }));
  if (view === 'people' && 'people' in data)
    return data.people.map((row: UsagePersonRow) => ({
      key: row.userId ?? '',
      totals: row,
      name: row.name ?? t('usage.unassigned'),
      mark: row.name ? (
        <PersonMark name={row.name} photo={row.photo} />
      ) : (
        <span className="person-mark" aria-hidden="true">
          <UserRound size={14} />
        </span>
      ),
    }));
  if (view === 'assistants' && 'assistants' in data)
    return data.assistants.map((row: UsageAssistantRow) => ({
      key: row.ideas ? 'ideas' : (row.assistantId ?? ''),
      totals: row,
      name: row.ideas ? t('usage.kinds.ideas') : (row.name ?? t('usage.deleted')),
      mark:
        row.assistantId === null ? (
          <span className="usage-former" aria-hidden="true">
            {row.ideas ? <Lightbulb size={16} /> : <Archive size={16} />}
          </span>
        ) : row.photo ? (
          <img className="usage-photo" src={row.photo} alt="" />
        ) : (
          <Kite kite={row.kite} id={row.assistantId} size="small" />
        ),
    }));
  return [];
}

// Who or what used it, most first, with its share as a line: of the cost, or of the tokens where a price is missing.
function Breakdown({ data, view }: { data: Report; view: View }) {
  const { t } = useTranslation();
  const byCost = data.total.unpriced === 0 && Number(data.total.usd) > 0;
  const value = (totals: UsageTotals) => (byCost ? Number(totals.usd ?? 0) : usageTokens(totals));
  const all = value(data.total);
  return (
    <ul className="card list usage-rows">
      {rowsOf(data, view, t)
        .sort((a, b) => value(b.totals) - value(a.totals))
        .map((row) => (
          <li key={row.key}>
            {row.mark}
            <div className="usage-row">
              <span className="label">
                <bdi>{row.name}</bdi>
              </span>
              <span className="label usage-number">
                <Cost totals={row.totals} />
              </span>
              <span className="supporting">
                {row.detail && `${row.detail} · `}
                <TokenWords totals={row.totals} />
              </span>
              {row.totals.unpriced > 0 && row.totals.usd !== null && (
                <span className="supporting usage-number">{t('usage.partial')}</span>
              )}
              <span className="usage-share" aria-hidden="true">
                <span style={{ inlineSize: `${all > 0 ? (value(row.totals) / all) * 100 : 0}%` }} />
              </span>
            </div>
          </li>
        ))}
    </ul>
  );
}

function Calculation({ data }: { data: Report }) {
  const { t } = useTranslation();
  return (
    <div className="stack usage-notes">
      <div className="stack-8">
        <h2 className="usage-heading">{t('usage.tokenHeading')}</h2>
        <p>{t('usage.tokenRule')}</p>
        <dl className="usage-lines">
          <Line label={t('usage.input')}>
            <Count value={data.total.input} />
          </Line>
          <Line label={t('usage.output')}>
            <Count value={data.total.output} />
          </Line>
          <Line label={t('usage.cacheRead')}>
            <Count value={data.total.cacheRead} />
          </Line>
          <Line label={t('usage.cacheWrite')}>
            <Count value={data.total.cacheWrite} />
          </Line>
        </dl>
      </div>
      <div className="stack-8">
        <h2 className="usage-heading">{t('usage.priceTitle')}</h2>
        <p>{t('usage.rates')}</p>
        <p>{t('usage.priceRule')}</p>
        <p>{t('usage.chatgptRule')}</p>
        <p>{t('usage.exceptions')}</p>
        {data.earlierEstimates && <p>{t('usage.earlier')}</p>}
        {data.from && (
          <p>{t('usage.dates', { range: formatDateRange(data.from, data.to, data.timeZone), zone: data.timeZone })}</p>
        )}
      </div>
    </div>
  );
}
