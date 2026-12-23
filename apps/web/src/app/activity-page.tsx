import {
  ACTIVITY_DAYS,
  ACTIVITY_PAGE,
  ACTIVITY_STATUSES,
  type ActivityPage as ActivityResult,
  type ActivityRun,
  type AssistantView,
  type SpaceView,
} from '@app/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Hourglass, Play, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useOutletContext } from 'react-router';
import { api, errorText } from '../api';
import { FilterChips } from '../components/filter-chips';
import { AssistantStack } from '../components/kite';
import { Loading } from '../components/loading';
import { PageHead } from '../components/page-head';
import { Button, Notice } from '../components/ui';
import { formatDate } from '../i18n/format';
import { problemOf } from './activity-problem';
import { assistantTab, useAssistants } from './data';
import { dayTime, OUTCOME_ICON, OUTCOME_TONE, type Outcome, outcomeOf } from './routine-runs';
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
  const { me } = useOutletContext<ShellContext>();
  const [status, setStatus] = useState<Status>('all');
  const [days, setDays] = useState<Days>(7);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [searching, setSearching] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  // Ask the server once typing pauses.
  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const assistants = useAssistants(space.id);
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
  // By the day each run was for, in its routine's time zone. The list is in the order they ran.
  const byDay: { day: string; runs: ActivityRun[] }[] = [];
  for (const run of shown) {
    const day = formatDate(shownAt(run), { timeZone: run.timeZone, dateStyle: 'full' });
    const group = byDay.find((each) => each.day === day);
    if (group) group.runs.push(run);
    else byDay.push({ day, runs: [run] });
  }
  const problem = filtered ? null : problemOf(shown);
  return (
    <div className="saved-page">
      <div className="saved-content stack-24">
        <PageHead
          title={t('runActivity.title')}
          intro={t('runActivity.intro')}
          action={
            <div className="activity-choices">
              <select
                className="select"
                aria-label={t('runActivity.period')}
                value={days}
                onChange={(event) => setDays(Number(event.target.value) as Days)}
              >
                {ACTIVITY_DAYS.map((value) => (
                  <option key={value} value={value}>
                    {t(`runActivity.days.${value}`)}
                  </option>
                ))}
              </select>
              <button
                ref={searchButton}
                type="button"
                className="icon-button"
                aria-label={t(searching ? 'runActivity.closeSearch' : 'runActivity.search')}
                title={t(searching ? 'runActivity.closeSearch' : 'runActivity.search')}
                aria-expanded={searching}
                onClick={() => {
                  setSearch('');
                  setSearching(!searching);
                }}
              >
                {searching ? <X size={18} aria-hidden="true" /> : <Search size={18} aria-hidden="true" />}
              </button>
            </div>
          }
        />
        <FilterChips
          label={t('runActivity.result')}
          chips={ACTIVITY_STATUSES.map((id) => ({ id, label: t(`runActivity.status.${id}`) }))}
          chosen={status}
          onChoose={setStatus}
        />
        {searching && (
          <div className="saved-search">
            <Search className="saved-search-icon" size={18} aria-hidden="true" />
            <input
              type="search"
              className="input"
              aria-label={t('runActivity.search')}
              placeholder={t('runActivity.searchHint')}
              maxLength={200}
              // biome-ignore lint/a11y/noAutofocus: the person asked to search.
              autoFocus
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return;
                setSearch('');
                setSearching(false);
                searchButton.current?.focus();
              }}
            />
          </div>
        )}
        {problem && (
          <Notice tone={problem.worked ? 'warning' : 'error'}>
            <p>
              <Trans
                i18nKey="runActivity.problem"
                values={{
                  name: problem.run.name || problem.run.message,
                  when: dayTime(t, shownAt(problem.run), problem.run.timeZone),
                }}
                components={{ name: <b dir="auto" /> }}
              />{' '}
              {problem.worked
                ? t('runActivity.workedSince')
                : problem.run.failure && t(`routines.failure.${problem.run.failure}`)}
            </p>
            <div>
              <Button onClick={() => setStatus('failed')}>{t('runActivity.showProblems')}</Button>
            </div>
          </Notice>
        )}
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
            {byDay.map(({ day, runs: ofDay }) => (
              <section key={day} className="stack-8">
                <h2 className="agenda-day">
                  <Day run={ofDay[0] as ActivityRun} />
                </h2>
                <ul className="agenda-list" aria-busy={runs.isFetching}>
                  {ofDay.map((run) => (
                    <li key={run.id}>
                      <ActivityLine
                        spaceId={space.id}
                        run={run}
                        assistant={assistants.data?.find((each) => each.id === run.assistantId)}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {runs.hasNextPage && (
              <div className="row">
                <Button busy={runs.isFetchingNextPage} onClick={() => void runs.fetchNextPage()}>
                  {t('runActivity.more')}
                </Button>
              </div>
            )}
            <p className="supporting">{t('runActivity.limit')}</p>
          </>
        )}
      </div>
    </div>
  );
}

// When a run was for: a skipped or waiting one has no start of its own.
const shownAt = (run: ActivityRun) => (run.status === 'skipped' || !run.startedAt ? run.dueAt : run.startedAt);

// "Today", "Yesterday" or "Friday December 18".
function Day({ run }: { run: ActivityRun }) {
  const { t } = useTranslation();
  const at = new Date(shownAt(run));
  const { timeZone } = run;
  const day = (when: Date | number) => formatDate(new Date(when), { timeZone, dateStyle: 'short' });
  const now = Date.now();
  const date = formatDate(at, {
    timeZone,
    month: 'long',
    day: 'numeric',
    ...(now - at.getTime() > 300 * 86_400_000 && { year: 'numeric' }),
  });
  if (day(at) === day(now)) return t('routines.groups.today');
  if (day(at) === day(now - 86_400_000)) return t('runActivity.yesterday');
  return (
    <>
      {formatDate(at, { timeZone, weekday: 'long' })} <span className="supporting">{date}</span>
    </>
  );
}

function ActivityLine({
  run,
  spaceId,
  assistant,
}: {
  run: ActivityRun;
  spaceId: string;
  assistant: AssistantView | undefined;
}) {
  const { t } = useTranslation();
  const outcome = outcomeOf(run, run.kind !== 'work');
  const waiting = !outcome && !!run.retryAt;
  const Icon = outcome ? OUTCOME_ICON[outcome] : waiting ? Hourglass : Play;
  const tone = outcome ? OUTCOME_TONE[outcome] : waiting ? 'warning' : '';
  const result = outcome
    ? t(`routines.runs.${outcome as Outcome}`)
    : t(waiting ? 'runActivity.waiting' : 'runActivity.running');
  return (
    <Link
      className="activity-row"
      to={`${assistantTab(spaceId, run.assistantId, 'routines')}?history=${run.routineId}`}
    >
      <span className={`routine-timeline-sign ${tone}`}>
        <Icon size={16} aria-hidden="true" />
      </span>
      <span className="grow activity-words">
        <span className="label" dir="auto">
          {run.name || run.message}
        </span>
        <span className="supporting">
          {result}
          {run.failure && `. ${t(`routines.failure.${run.failure}`)}`}
          {waiting && run.retryAt && `. ${t('runActivity.nextTry', { at: dayTime(t, run.retryAt, run.timeZone) })}`}
        </span>
      </span>
      {assistant ? (
        <AssistantStack assistants={[assistant]} />
      ) : (
        <span className="supporting">{run.assistantName}</span>
      )}
      <time className="supporting activity-time" dateTime={shownAt(run)}>
        {formatDate(shownAt(run), { timeZone: run.timeZone, timeStyle: 'short' })}
      </time>
    </Link>
  );
}
