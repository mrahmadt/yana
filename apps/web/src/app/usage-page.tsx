import {
  type ServerUsage,
  type SpaceUsage,
  type SpaceView,
  type UsageAssistantRow,
  type UsageKindRow,
  type UsageModelRow,
  type UsagePeriod,
  type UsagePersonRow,
  type UsageTotals,
  usageTokens,
} from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { Archive, Info, UserRound } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useOutletContext, useParams } from 'react-router';
import { api, errorText } from '../api';
import { Kite } from '../components/kite';
import { Loading } from '../components/loading';
import { Disclosure } from '../components/overlay';
import { Tabs } from '../components/tabs';
import { Button, Notice } from '../components/ui';
import { formatDateRange, formatNumber, formatUsd } from '../i18n/format';
import { SettingsPage } from './settings-pages';
import type { ShellContext } from './shell';
import { PersonMark } from './sidebar';

const PERIODS: UsagePeriod[] = ['today', '30d', 'all'];

export function ServerUsagePage() {
  const { t } = useTranslation();
  return (
    <SettingsPage group="server" groupName={t('settings.groups.server')} title={t('settings.pages.server.usage')}>
      <Usage scope={{ kind: 'server' }} />
    </SettingsPage>
  );
}

export function SpaceUsagePage() {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const { spaceId } = useParams();
  const space = me.spaces.find((item) => item.id === spaceId);
  if (!space) return <Navigate to="/" replace />;
  return (
    <SettingsPage group="space" groupName={space.name} title={t('settings.pages.space.usage')}>
      <Usage key={space.id} scope={{ kind: 'space', space }} />
    </SettingsPage>
  );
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
    <div className="stack-24 usage">
      <div className="usage-period">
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
        {data?.from && (
          <span className="supporting">
            {t('usage.dates', { range: formatDateRange(data.from, data.to, data.timeZone), zone: data.timeZone })}
          </span>
        )}
      </div>
      {report.isPending ? (
        <Loading shape="rows" label={t('usage.loading')} />
      ) : report.isError || !data ? (
        <Notice tone="error">
          <p>{errorText(report.error)}</p>
          <div>
            <Button busy={report.isFetching} onClick={() => void report.refetch()}>
              {t('chat.tryAgain')}
            </Button>
          </div>
        </Notice>
      ) : data.total.calls === 0 ? (
        <Notice>
          <p>{t('usage.empty')}</p>
        </Notice>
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
          <Disclosure label={t('usage.calculation')}>
            <Calculation data={data} />
          </Disclosure>
        </>
      )}
    </div>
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

function Cost({ totals }: { totals: UsageTotals }) {
  const { t } = useTranslation();
  return totals.usd === null ? t('usage.noPrice') : formatUsd(totals.usd);
}

function Line({
  label,
  children,
  className = 'usage-line',
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Summary({ data }: { data: Report }) {
  const { t } = useTranslation();
  const { total } = data;
  const partial = total.unpriced > 0 && total.usd !== null;
  return (
    <div className="stack-8">
      <div className="usage-ledger">
        <dl className="usage-measure">
          <div className="usage-reading">
            <dt>{t('usage.tokens')}</dt>
            <dd>
              <Tokens totals={total} />
            </dd>
          </div>
          <Line label={t('usage.input')}>
            <Count value={total.input} />
          </Line>
          <Line label={t('usage.output')}>
            <Count value={total.output} />
          </Line>
        </dl>
        <dl className="usage-measure">
          <div className="usage-reading">
            <dt>{partial ? t('usage.partialCost') : t('usage.cost')}</dt>
            <dd>
              <Cost totals={total} />
            </dd>
          </div>
          {data.api.calls > 0 && (
            <Line label={t('usage.api')}>
              <Cost totals={data.api} />
            </Line>
          )}
          {data.plans.calls > 0 && (
            <Line label={t('usage.plans')}>
              <Cost totals={data.plans} />
            </Line>
          )}
        </dl>
      </div>
      {total.unpriced > 0 && (
        <p className="usage-partial label">
          <Info className="usage-icon" size={16} aria-hidden="true" />
          {t('usage.unpriced', { count: total.unpriced, amount: formatNumber(total.unpriced) })}
        </p>
      )}
      <p className="supporting">{t('usage.rates')}</p>
    </div>
  );
}

type Row = { key: string; label: ReactNode; totals: UsageTotals };

function rowsOf(data: Report, view: View, t: TFunction): Row[] {
  if (view === 'models')
    return data.models.map((row: UsageModelRow) => ({
      key: `${row.provider}\n${row.model}`,
      totals: row,
      label: (
        <>
          <bdi>{row.name}</bdi>
          <span className="supporting usage-route">
            {row.provider === 'chatgpt'
              ? t('usage.route.chatgpt')
              : row.provider === 'openai-compatible'
                ? t('usage.route.own')
                : (row.providerLabel ?? t('usage.route.gone'))}
          </span>
        </>
      ),
    }));
  if (view === 'activity' && 'activity' in data)
    return data.activity.map((row: UsageKindRow) => ({
      key: row.kind,
      totals: row,
      label: t(`usage.kinds.${row.kind}`),
    }));
  if (view === 'people' && 'people' in data)
    return data.people.map((row: UsagePersonRow) => ({
      key: row.userId ?? '',
      totals: row,
      label: (
        <span className="usage-identity">
          {row.name ? (
            <PersonMark name={row.name} photo={row.photo} />
          ) : (
            <span className="person-mark" aria-hidden="true">
              <UserRound size={14} />
            </span>
          )}
          <bdi>{row.name ?? t('usage.unassigned')}</bdi>
        </span>
      ),
    }));
  if (view === 'assistants' && 'assistants' in data)
    return data.assistants.map((row: UsageAssistantRow) => ({
      key: row.assistantId ?? '',
      totals: row,
      label: (
        <span className="usage-identity">
          {row.assistantId === null ? (
            <span className="usage-former" aria-hidden="true">
              <Archive size={16} />
            </span>
          ) : row.photo ? (
            <img className="usage-photo" src={row.photo} alt="" />
          ) : (
            <Kite kite={row.kite} id={row.assistantId} size="small" />
          )}
          <bdi>{row.name ?? t('usage.deleted')}</bdi>
        </span>
      ),
    }));
  return [];
}

function Breakdown({ data, view }: { data: Report; view: View }) {
  const { t } = useTranslation();
  return (
    <table className="usage-table" aria-label={t(`usage.views.${view}`)}>
      <thead>
        <tr>
          <th scope="col" className="usage-cell usage-head">
            {t(`usage.subject.${view}`)}
          </th>
          <th scope="col" className="usage-cell usage-head usage-number">
            {t('usage.tokenHeading')}
          </th>
          <th scope="col" className="usage-cell usage-head usage-number">
            {t('usage.costHeading')}
          </th>
        </tr>
      </thead>
      <tbody>
        {rowsOf(data, view, t).map((row) => (
          <tr key={row.key} className="usage-row">
            <th scope="row" className="usage-cell">
              {row.label}
            </th>
            <td className="usage-cell usage-number">
              <Tokens totals={row.totals} />
            </td>
            <td className="usage-cell usage-number">
              <Cost totals={row.totals} />
              {row.totals.unpriced > 0 && row.totals.usd !== null && (
                <span className="supporting usage-route">{t('usage.partial')}</span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Calculation({ data }: { data: Report }) {
  const { t } = useTranslation();
  return (
    <div className="stack usage-notes">
      <div className="stack-8">
        <h2 className="usage-heading">{t('usage.tokenHeading')}</h2>
        <p>{t('usage.tokenRule')}</p>
        <dl className="usage-cachelist">
          <Line label={t('usage.cacheRead')} className="usage-line usage-cachelist-line">
            <Count value={data.total.cacheRead} />
          </Line>
          <Line label={t('usage.cacheWrite')} className="usage-line usage-cachelist-line">
            <Count value={data.total.cacheWrite} />
          </Line>
        </dl>
      </div>
      <div className="stack-8">
        <h2 className="usage-heading">{t('usage.priceTitle')}</h2>
        <p>{t('usage.priceRule')}</p>
        <p>{t('usage.chatgptRule')}</p>
        <p>{t('usage.exceptions')}</p>
        {data.earlierEstimates && <p>{t('usage.earlier')}</p>}
      </div>
    </div>
  );
}
