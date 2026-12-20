import {
  ACTIVITY_DAYS,
  ACTIVITY_PAGE,
  ACTIVITY_STATUSES,
  type ActivityPage as ActivityResult,
  type ActivityRun,
  type SpaceView,
} from '@app/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ChevronRight, Hourglass, Play, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useOutletContext } from 'react-router';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { Button, Field, Notice } from '../components/ui';
import { dayTime, duration, OUTCOME_ICON, OUTCOME_TONE, type Outcome, outcomeOf, RunUsage } from './routine-runs';
import { FirstSpace, type ShellContext } from './shell';

type Status = (typeof ACTIVITY_STATUSES)[number];
type Days = (typeof ACTIVITY_DAYS)[number];

export function ActivityPage() {
  const { space } = useOutletContext<ShellContext>();
  return space ? <Activity key={space.id} space={space} /> : <FirstSpace />;
}

// Your routine runs across the space's assistants, newest first. A run opens its routine's History.
function Activity({ space }: { space: SpaceView }) {
  const { t } = useTranslation();
  const { me, drawerButton } = useOutletContext<ShellContext>();
  const [status, setStatus] = useState<Status>('all');
  const [days, setDays] = useState<Days>(7);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  // Ask the server once typing pauses.
  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const runs = useInfiniteQuery({
    queryKey: ['routine-activity', me.user.id, space.id, status, days, q],
    queryFn: ({ pageParam }) =>
      api<ActivityResult>(
        'GET',
        `/api/spaces/${space.id}/routine-runs?${new URLSearchParams({
          status,
          days: String(days),
          q,
          offset: String(pageParam),
        })}`,
      ),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => (last.more ? pages.length * ACTIVITY_PAGE : undefined),
    networkMode: 'always',
    placeholderData: (previous) => previous,
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) => page.runs.some((run) => run.status === 'running')) ? 5000 : 30000,
  });
  // A new run between pages can repeat one at a page's edge.
  const seen = new Set<string>();
  const shown: ActivityRun[] = [];
  for (const page of runs.data?.pages ?? [])
    for (const run of page.runs)
      if (!seen.has(run.id)) {
        seen.add(run.id);
        shown.push(run);
      }
  const filtered = status !== 'all' || !!q;
  return (
    <div className="saved-page">
      <header className="page-head chat-head saved-head">
        {drawerButton}
        <div className="chat-title">
          <h1>{t('runActivity.title')}</h1>
          <div className="supporting chat-subtitle">
            <bdi className="nav-name">{space.name}</bdi>
          </div>
        </div>
      </header>
      <div className="saved-content stack">
        <p className="supporting">{t('runActivity.limit')}</p>
        <div className="activity-filters">
          <Field label={t('runActivity.result')}>
            {(props) => (
              <select
                {...props}
                className="select"
                value={status}
                onChange={(event) => setStatus(event.target.value as Status)}
              >
                {ACTIVITY_STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {t(`runActivity.status.${value}`)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('runActivity.period')}>
            {(props) => (
              <select
                {...props}
                className="select"
                value={days}
                onChange={(event) => setDays(Number(event.target.value) as Days)}
              >
                {ACTIVITY_DAYS.map((value) => (
                  <option key={value} value={value}>
                    {t(`runActivity.days.${value}`)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('runActivity.search')}>
            {(props) => (
              <div className="saved-search">
                <Search className="saved-search-icon" size={18} aria-hidden="true" />
                <input
                  {...props}
                  type="search"
                  ref={input}
                  className="input"
                  maxLength={200}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
                {search && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('runActivity.clearSearch')}
                    title={t('runActivity.clearSearch')}
                    onClick={() => {
                      setSearch('');
                      input.current?.focus();
                    }}
                  >
                    <X size={18} aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
          </Field>
        </div>
        {runs.isPending ? (
          <Loading shape="rows" label={t('runActivity.loading')} />
        ) : runs.isError && !runs.data ? (
          <Notice tone="error">
            <p>{errorText(runs.error) || t('runActivity.loadFailed')}</p>
            <Button busy={runs.isFetching} onClick={() => void runs.refetch()}>
              {t('chat.tryAgain')}
            </Button>
          </Notice>
        ) : shown.length === 0 ? (
          <div className="saved-empty stack-8" role="status">
            <h2>{t(filtered ? 'runActivity.noMatches' : 'runActivity.empty')}</h2>
            <p className="supporting">{t(filtered ? 'runActivity.noMatchesHint' : 'runActivity.emptyHint')}</p>
          </div>
        ) : (
          <>
            <ul className="list-plain saved-list" aria-busy={runs.isFetching}>
              {shown.map((run) => (
                <li key={run.id}>
                  <ActivityLine run={run} />
                </li>
              ))}
            </ul>
            {runs.hasNextPage && (
              <div className="row">
                <Button busy={runs.isFetchingNextPage} onClick={() => void runs.fetchNextPage()}>
                  {t('runActivity.more')}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function ActivityLine({ run }: { run: ActivityRun }) {
  const { t } = useTranslation();
  const name = run.name || run.message;
  const outcome = outcomeOf(run, run.kind !== 'work');
  const waiting = !outcome && !!run.retryAt;
  const Icon = outcome ? OUTCOME_ICON[outcome] : waiting ? Hourglass : Play;
  const tone = outcome ? OUTCOME_TONE[outcome] : waiting ? 'warning' : '';
  const started = run.startedAt ?? run.firedAt;
  const shown = outcome === 'skipped' || !run.startedAt ? run.dueAt : started;
  const result = outcome
    ? t(`routines.runs.${outcome as Outcome}`)
    : t(waiting ? 'runActivity.waiting' : 'runActivity.running');
  const took = duration(t, run.startedAt, run.finishedAt);
  return (
    <Link
      className="saved-row activity-row"
      to={`/settings/assistant/${run.assistantId}/routines?history=${run.routineId}`}
      aria-label={t('runActivity.open', { name })}
    >
      <span className={`routine-timeline-sign ${tone}`}>
        <Icon size={16} aria-hidden="true" />
      </span>
      <span className="grow saved-summary">
        <span className="saved-title" dir="auto">
          {name}
        </span>
        <span className="supporting">
          {t('runActivity.line', {
            result,
            when: dayTime(t, shown, run.timeZone, true),
            assistant: run.assistantName,
          })}
        </span>
        {waiting && run.retryAt && (
          <span className="supporting">{t('runActivity.nextTry', { at: dayTime(t, run.retryAt, run.timeZone) })}</span>
        )}
        {run.failure && <span className="supporting">{t(`routines.failure.${run.failure}`)}</span>}
        {(took || run.usage) && (
          <span className="routine-timeline-meta">
            {took && <span>{took}</span>}
            {run.usage && <RunUsage usage={run.usage} />}
          </span>
        )}
      </span>
      <ChevronRight className="saved-arrow flip-rtl" size={16} aria-hidden="true" />
    </Link>
  );
}
