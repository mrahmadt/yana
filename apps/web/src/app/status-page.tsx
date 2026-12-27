import type { ServerStatusView, StatusComputer, StatusPart, StatusStorage } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  CircleAlert,
  CircleCheck,
  Cpu,
  Database,
  Gauge,
  HardDrive,
  Laptop,
  type LucideIcon,
  MemoryStick,
  Moon,
  Server,
  TriangleAlert,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { FilterChips } from '../components/filter-chips';
import { Kite } from '../components/kite';
import { Loading } from '../components/loading';
import { LoadProblem } from '../components/page-state';
import { Notice } from '../components/ui';
import { i18n } from '../i18n';
import { formatBytes, formatNumber, isolate, withoutMarks } from '../i18n/format';
import { SettingsPage } from './settings-pages';

const EVERY_MS = 5_000;
const STORAGE_EVERY_MS = 60_000;
// From this share on, something is almost full.
const FULL = 0.9;
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const SORTS = ['memory', 'cpu', 'storage'] as const;
type Sort = (typeof SORTS)[number];
const PART_ICONS: Record<StatusPart['part'], LucideIcon> = { server: Server, database: Database, computers: Laptop };

// Memory in steps of 1024, as the sizes of computers are: a computer of 8 GB shows 8 GB.
function formatMemory(bytes: number): string {
  const inGb = bytes >= GIB;
  const value = withoutMarks(formatNumber(bytes / (inGb ? GIB : MIB), { maximumFractionDigits: inGb ? 1 : 0 }));
  return isolate(i18n.t(inGb ? 'units.gigabytes' : 'units.megabytes', { value }));
}
const formatCpus = (cpus: number) => formatNumber(cpus, { maximumFractionDigits: cpus < 0.1 ? 2 : 1 });

function Meter({ label, share, warn }: { label: string; share: number; warn?: boolean }) {
  const percent = Math.round(Math.min(1, Math.max(0, share)) * 100);
  return (
    // biome-ignore lint/a11y/useSemanticElements: the native meter cannot take the Clarity look in every browser.
    <div
      className={`meter ${warn ? 'warning' : ''}`}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      <span style={{ inlineSize: `${percent}%` }} />
    </div>
  );
}

function Total({
  icon: Icon,
  label,
  value,
  share,
  text,
  warn,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  share: number;
  text: string;
  warn: boolean;
}) {
  return (
    <div className="status-total">
      <dt className="supporting">
        <Icon size={16} aria-hidden="true" />
        {label}
      </dt>
      <dd className="stack-8">
        <span className="status-number">{value}</span>
        <Meter label={label} share={share} warn={warn} />
        <span className={warn ? 'status-warning' : 'supporting'}>
          {warn && <TriangleAlert size={16} aria-hidden="true" />}
          {text}
        </span>
      </dd>
    </div>
  );
}

function Totals({ view }: { view: ServerStatusView }) {
  const { t } = useTranslation();
  const { cpus, memory, load, storage } = view;
  const percent = (share: number) => formatNumber(share, { style: 'percent', maximumFractionDigits: 0 });
  const amount = (each: { used: number; total: number }, format: (bytes: number) => string) => {
    const share = each.used / each.total;
    const values = { used: format(each.used), total: format(each.total) };
    return {
      value: percent(share),
      share,
      warn: share >= FULL,
      text: share >= FULL ? t('settings.status.almostFull', values) : t('settings.status.of', values),
    };
  };
  return (
    <dl className="card status-totals" aria-label={t('settings.status.server')}>
      <Total
        icon={Cpu}
        label={t('settings.status.cpu')}
        value={percent(cpus.used / cpus.total)}
        share={cpus.used / cpus.total}
        text={t('settings.status.cpusOf', { used: formatCpus(cpus.used), count: cpus.total })}
        warn={false}
      />
      <Total icon={MemoryStick} label={t('settings.status.memory')} {...amount(memory, formatMemory)} />
      <Total
        icon={Gauge}
        label={t('settings.status.load')}
        value={formatNumber(load, { maximumFractionDigits: 1 })}
        share={load / cpus.total}
        text={
          load > cpus.total
            ? t('settings.status.behind', { count: cpus.total })
            : t('settings.status.keepsUp', { count: cpus.total })
        }
        warn={load > cpus.total}
      />
      {storage && <Total icon={HardDrive} label={t('settings.status.storage')} {...amount(storage, formatBytes)} />}
    </dl>
  );
}

function State({ state, full }: { state: StatusComputer['state'] | 'running'; full?: boolean }) {
  const { t } = useTranslation();
  const [Icon, tone] =
    state === 'problem'
      ? [CircleAlert, 'danger']
      : full
        ? [TriangleAlert, 'warning']
        : state === 'asleep'
          ? [Moon, '']
          : state === 'starting'
            ? [Activity, '']
            : [CircleCheck, 'done'];
  return (
    <span className={`pill ${tone}`}>
      <Icon size={14} aria-hidden="true" />
      {t(`settings.status.states.${full && state !== 'problem' ? 'memoryFull' : state}`)}
    </span>
  );
}

type Row = {
  id: string;
  mark: ReactNode;
  name: string;
  under: string;
  state: ReactNode;
  // Not awake: it uses nothing, which is not the same as not measured.
  idle: boolean;
  cpu: number | null;
  cpuLimit: number | null;
  memory: number | null;
  memoryLimit: number | null;
  full: boolean;
  storage: number | undefined;
};

// `storage`: null while it is measured, undefined when it could not be.
export function Status({ view, storage }: { view: ServerStatusView; storage: StatusStorage | null | undefined }) {
  const { t } = useTranslation();
  const [sort, setSort] = useState<Sort>('memory');
  const rows: Row[] = [
    ...view.computers.map((each) => {
      const full = each.memory !== null && each.memoryLimit !== null && each.memory / each.memoryLimit >= FULL;
      return {
        ...each,
        id: each.assistantId,
        mark: <Kite kite={each.kite} id={each.assistantId} size="small" />,
        under: each.person,
        state: <State state={each.state} full={full} />,
        idle: each.state === 'asleep',
        cpu: each.cpus,
        full,
        storage: storage?.computers[each.assistantId],
      };
    }),
    ...view.parts.map((each) => {
      const Icon = PART_ICONS[each.part];
      return {
        id: each.part,
        mark: (
          <span className="status-part">
            <Icon size={16} aria-hidden="true" />
          </span>
        ),
        name: t(`settings.status.parts.${each.part}`),
        under: t('settings.status.partOfYana'),
        state: <State state="running" />,
        idle: false,
        cpu: each.cpus,
        cpuLimit: null,
        memory: each.memory,
        memoryLimit: null,
        full: false,
        storage: storage?.parts[each.part],
      };
    }),
  ].sort((a, b) => (b[sort] ?? -1) - (a[sort] ?? -1) || a.name.localeCompare(b.name));

  const cell = (
    row: Row,
    label: string,
    used: number | null,
    limit: number | null,
    whole: number,
    format: (value: number) => string,
    warn = false,
  ) => (
    <td data-label={label}>
      {used === null ? (
        <span className="supporting">{t(row.idle ? 'settings.status.notUsed' : 'settings.status.notMeasured')}</span>
      ) : (
        <div className="stack-4">
          <span>{limit ? t('settings.status.of', { used: format(used), total: format(limit) }) : format(used)}</span>
          <Meter label={label} share={used / (limit ?? whole)} warn={warn} />
        </div>
      )}
    </td>
  );
  const names = {
    memory: t('settings.status.memory'),
    cpu: t('settings.status.cpu'),
    storage: t('settings.status.storage'),
  };
  const head = (each: Sort) => (
    <th scope="col" aria-sort={sort === each ? 'descending' : undefined}>
      {names[each]}
    </th>
  );
  return (
    <div className="server-status stack-24">
      <Totals view={view} />
      {view.off ? (
        <Notice tone={view.off === 'not-set-up' ? 'information' : 'warning'}>
          {t(`settings.status.off.${view.off}`)}
        </Notice>
      ) : (
        <section className="stack-12">
          <div className="status-head">
            <h2>{t('settings.status.running')}</h2>
            <div className="row">
              <span className="supporting" aria-hidden="true">
                {t('settings.status.sort')}
              </span>
              <FilterChips
                label={t('settings.status.sort')}
                chips={SORTS.map((id) => ({ id, label: names[id] }))}
                chosen={sort}
                onChoose={setSort}
              />
            </div>
          </div>
          <div className="card status-table">
            <table>
              <thead>
                <tr>
                  <th scope="col">{t('settings.status.name')}</th>
                  <th scope="col">{t('settings.status.state')}</th>
                  {head('cpu')}
                  {head('memory')}
                  {head('storage')}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className={row.full ? 'full' : undefined}>
                    <th scope="row">
                      <div className="status-name">
                        {row.mark}
                        <span className="tight">
                          <span className="label" dir="auto">
                            {row.name}
                          </span>
                          <span className="supporting" dir="auto">
                            {row.under}
                          </span>
                        </span>
                      </div>
                    </th>
                    <td>{row.state}</td>
                    {cell(row, names.cpu, row.cpu, row.cpuLimit, view.cpus.total, formatCpus)}
                    {cell(row, names.memory, row.memory, row.memoryLimit, view.memory.total, formatMemory, row.full)}
                    <td data-label={names.storage}>
                      {row.storage === undefined ? (
                        <span className="supporting">
                          {t(storage === null ? 'settings.status.measuring' : 'settings.status.notMeasured')}
                        </span>
                      ) : (
                        formatBytes(row.storage)
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="supporting">{t('settings.status.bars')}</p>
          <p className="supporting">{t('settings.status.storageNote')}</p>
        </section>
      )}
    </div>
  );
}

export function StatusPage() {
  const { t } = useTranslation();
  // Measured only while the page is open, and kept nowhere.
  const query = useQuery({
    queryKey: ['settings', 'status'],
    queryFn: () => api<ServerStatusView>('GET', '/api/settings/status'),
    refetchInterval: EVERY_MS,
    gcTime: 0,
  });
  const storage = useQuery({
    enabled: query.data?.off === null,
    queryKey: ['settings', 'status', 'storage'],
    queryFn: () => api<StatusStorage>('GET', '/api/settings/status/storage'),
    refetchInterval: STORAGE_EVERY_MS,
    gcTime: 0,
  });
  return (
    <SettingsPage
      group="server"
      groupName={t('settings.groups.server')}
      title={t('settings.pages.server.status')}
      intro={t('settings.status.intro')}
      action={
        query.data && (
          <span className={`status ${query.isError ? 'status-warning' : 'passed'}`} role="status">
            {query.isError ? (
              <TriangleAlert size={16} aria-hidden="true" />
            ) : (
              <span className="live-dot" aria-hidden="true" />
            )}
            {t(query.isError ? 'settings.status.notLive' : 'settings.status.live')}
          </span>
        )
      }
    >
      {query.data ? (
        <Status view={query.data} storage={storage.data ?? (storage.isError ? undefined : null)} />
      ) : query.error ? (
        <LoadProblem error={query.error} busy={query.isFetching} onRetry={() => void query.refetch()} />
      ) : (
        <Loading label={t('settings.status.loading')} page />
      )}
    </SettingsPage>
  );
}
