import {
  type AssistantDraft,
  isPageFailure,
  isToolFailure,
  MESSAGE_MAX,
  type ModelRef,
  PAGE_CHECK,
  type PlaceRoutine,
  type PlaceRoutineInput,
  type PluginSuggestion,
  type ReminderInput,
  ROUTINE_LIMIT,
  type Routine,
  type RoutineHook,
  type RoutineIdea,
  type RoutineInput,
  type RoutinePreview,
  RoutinePreviewSchema,
  type RoutineRun,
  type RoutineSchedule,
  type RoutinesView,
  routineOrder,
  scheduleOf,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  Bot,
  CalendarClock,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  CircleX,
  ClipboardList,
  Cpu,
  Eye,
  FileText,
  Filter,
  Globe2,
  Hand,
  History,
  Hourglass,
  KeyRound,
  type LucideIcon,
  MessageCircle,
  Monitor,
  Pencil,
  Play,
  Plus,
  Puzzle,
  ScrollText,
  Square,
  Trash2,
  TriangleAlert,
  Type,
  Webhook,
} from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useLocation, useOutletContext, useParams, useSearchParams } from 'react-router';
import { ApiError, api, errorText } from '../api';
import { Loading, Waiting } from '../components/loading';
import { ConfirmDialog, Dialog, RowMenu } from '../components/overlay';
import { PageHead } from '../components/page-head';
import { Gone, isGone, LoadProblem } from '../components/page-state';
import { Button, Field, Notice, Switch } from '../components/ui';
import { commaList, formatDate, formatNumber } from '../i18n/format';
import { askAi } from '../phone/ai-ask';
import { SuggestedAfterSave } from '../plugins/suggested';
import { ModelFields } from '../setup/step-ai';
import {
  AtPlaceForm,
  AtPlaces,
  groupPath,
  NO_PLACE,
  PlaceFields,
  PlaceStartText,
  usePlaces,
  WritesInGroup,
} from './at-place';
import { modelName, useModelChoices } from './model-names';
import { NextTimes, RepeatDescription, RepeatFields, RepeatPicker } from './repeat-fields';
import { type AgendaGroup, agenda, urgent } from './routine-agenda';
import { CheckFilter, HookDetails } from './routine-hook';
import { IDEAS, ideaStart, ownIdeaStart, type RoutineStart, usualStart } from './routine-ideas';
import { dayTime, duration, OUTCOME_ICON, OUTCOME_TONE, type Outcome, outcomeOf, RunUsage } from './routine-runs';
import { useAssistantDetail } from './settings-nav';
import type { ShellContext } from './shell';
import {
  OftenField,
  PageFields,
  PageStartText,
  PluginAsks,
  PluginStartText,
  pageDraft,
  pageOf,
  WatchRowText,
} from './watched-page';

export function RoutinesPage() {
  const { assistantId = '' } = useParams();
  const { me } = useOutletContext<ShellContext>();
  return (
    <Routines
      key={`${me.user.id}:${assistantId}`}
      userId={me.user.id}
      admin={me.user.role === 'admin'}
      assistantId={assistantId}
    />
  );
}

// A date in a time zone as "2026-12-23", to compare with a routine's.
const formatDay = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

const titleOf = (r: Routine | PlaceRoutine) => r.name || r.message;

// The editor's views, and the summary lines that open one of them.
type View = 'type' | 'what' | 'when' | 'messages' | 'model' | 'computer' | 'files' | 'summary';
type Line = 'message' | 'name' | 'when' | 'messages' | 'model' | 'openWork' | 'computer' | 'files';
type SummaryLine = { line: Line; Icon: LucideIcon; label: string; value: ReactNode };
const STEPS: View[] = ['type', 'what', 'when'];
const LINE_VIEW: Record<Line, View> = {
  message: 'what',
  name: 'what',
  when: 'when',
  messages: 'messages',
  model: 'model',
  openWork: 'model',
  computer: 'computer',
  files: 'files',
};
const sameModel = (a: ModelRef | null, b: ModelRef | null) =>
  a?.connectionId === b?.connectionId && a?.model === b?.model && (a?.effort ?? null) === (b?.effort ?? null);

// The timer moves a repeating task's next slot while the editor is open. Accept that new
// occurrence only when the saved instruction, settings and original local schedule still match.
function editingVersion(opened: Routine, latest: Routine | undefined) {
  if (opened.kind !== 'work' || latest?.kind !== 'work' || !opened.schedule?.repeat || !latest.schedule) return opened;
  const original = opened.schedule;
  const current = latest.schedule;
  return opened.name === latest.name &&
    opened.message === latest.message &&
    opened.onlyWhenNeeded === latest.onlyWhenNeeded &&
    opened.endAfterReport === latest.endAfterReport &&
    opened.webhook === latest.webhook &&
    opened.openWork === latest.openWork &&
    opened.computer === latest.computer &&
    opened.files === latest.files &&
    sameModel(opened.model, latest.model) &&
    original.enabled === current.enabled &&
    original.done === current.done &&
    original.start?.date === current.start?.date &&
    original.start?.time === current.start?.time &&
    JSON.stringify(original.repeat) === JSON.stringify(current.repeat)
    ? latest
    : opened;
}

// Use UTC only as a formatting frame: 09:00 in the space must still read 09:00 on a device abroad.
export function When({
  reminder,
  timeZone,
  paused,
}: {
  reminder: RoutineSchedule | null;
  timeZone: string;
  paused?: boolean;
}) {
  const { t } = useTranslation();
  if (!reminder) return t('routines.onDemand');
  if (reminder.done && reminder.repeat) return t('routines.ended');
  if (reminder.repeat && reminder.start)
    return (
      <span className="tight">
        <RepeatDescription repeat={reminder.repeat} time={reminder.start.time} paused={paused} />
        {!paused && reminder.next && <NextTimes times={reminder.next} timeZone={timeZone} />}
      </span>
    );
  const stamp = `${reminder.date}T${reminder.time}`;
  const at = `${stamp}Z`;
  const currentYear = formatDate(new Date(), { year: 'numeric', timeZone });
  const date = formatDate(at, {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(formatDate(at, { timeZone: 'UTC', year: 'numeric' }) !== currentYear && { year: 'numeric' }),
  });
  const time = formatDate(at, { timeZone: 'UTC', timeStyle: 'short' });
  return (
    <time dateTime={stamp}>
      {t(reminder.done ? 'routines.done' : paused ? 'routines.paused' : 'routines.when', { date, time })}
    </time>
  );
}

// The routine's last runs: what is happening now, a count of the results, then a timeline.
function RunHistory({
  path,
  userId,
  reminder,
  chat,
  stop,
}: {
  path: string;
  userId: string;
  reminder: boolean;
  chat: string;
  // Stop for the run that is working or waiting, or Run now when none is.
  stop: ReactNode;
}) {
  const { t } = useTranslation();
  const history = useQuery({
    queryKey: ['routine-history', userId, path],
    queryFn: () => api<RoutineRun[]>('GET', path),
    networkMode: 'always',
    refetchInterval: (query) => (query.state.data?.some((run) => run.status === 'running') ? 1500 : 10000),
  });
  if (history.isPending) return <Loading shape="rows" />;
  if (history.isError)
    return (
      <Notice tone="error">
        {errorText(history.error)}
        <Button onClick={() => void history.refetch()}>{t('chat.tryAgain')}</Button>
      </Notice>
    );
  const current = history.data.find((run) => run.status === 'running');
  const past = history.data.filter((run) => run.status !== 'running');
  const counts = new Map<Outcome, number>();
  for (const run of past) {
    const outcome = outcomeOf(run, reminder);
    if (outcome) counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  }
  const at = (run: RoutineRun, when: string) => formatDate(when, { timeZone: run.timeZone, timeStyle: 'short' });
  return (
    <div className="stack">
      {current ? (
        <div className={current.retryAt || current.asks ? 'routine-now waiting' : 'routine-now'} role="status">
          <div className="routine-now-head">
            <span className="routine-now-title">
              {current.asks ? (
                <Hand size={16} aria-hidden="true" />
              ) : current.retryAt ? (
                <Hourglass size={16} aria-hidden="true" />
              ) : (
                <Play size={16} aria-hidden="true" />
              )}
              {t(
                current.asks
                  ? 'routines.runs.nowAsks'
                  : current.retryAt
                    ? 'routines.runs.nowWaiting'
                    : 'routines.runs.nowRunning',
              )}
            </span>
            {stop}
          </div>
          <span>
            {t(current.manual ? 'routines.runs.startedByYouAt' : 'routines.runs.startedAt', {
              at: dayTime(t, current.startedAt ?? current.firedAt, current.timeZone),
            })}{' '}
            {current.retryAt && t('routines.runs.nextTry', { at: at(current, current.retryAt) })}
            {current.asks && <Link to={chat}>{t('routines.openChat')}</Link>}
          </span>
          {current.failure && current.failure !== 'offline' && (
            <span className="supporting">{t(`routines.failure.${current.failure}`)}</span>
          )}
        </div>
      ) : (
        <div className="row">{stop}</div>
      )}
      {counts.size > 0 && (
        <ul className="routine-counts" aria-label={t('routines.history')}>
          {[...counts].map(([outcome, count]) => {
            const Icon = OUTCOME_ICON[outcome];
            return (
              <li key={outcome} className={`routine-count ${OUTCOME_TONE[outcome]}`}>
                <Icon size={14} aria-hidden="true" />
                {t(`routines.runs.count.${outcome}`, { count })}
              </li>
            );
          })}
        </ul>
      )}
      {!history.data.length && <p className="supporting">{t('routines.noRuns')}</p>}
      {past.length > 0 && (
        <ol className="routine-timeline">
          {past.map((run) => {
            const outcome = outcomeOf(run, reminder) as Outcome;
            const Icon = OUTCOME_ICON[outcome];
            const started = run.startedAt ?? run.firedAt;
            const late = !run.manual && run.startedAt && Date.parse(run.startedAt) >= Date.parse(run.dueAt) + 60_000;
            const took = duration(t, run.startedAt, run.finishedAt);
            // A run that never started shows when it was due.
            const shown = outcome === 'skipped' || !run.startedAt ? run.dueAt : started;
            return (
              <li key={run.id} className="routine-run">
                <span className={`routine-timeline-sign ${OUTCOME_TONE[outcome]}`}>
                  <Icon size={16} aria-hidden="true" />
                </span>
                <div className="routine-timeline-body">
                  <div className="routine-timeline-head">
                    <span className="label">{t(`routines.runs.${outcome}`)}</span>
                    <span className="supporting">{dayTime(t, shown, run.timeZone, true)}</span>
                  </div>
                  {run.manual && <span className="supporting">{t('routines.runs.byYou')}</span>}
                  {run.events > 0 && (
                    <span className="supporting">{t('routines.webhook.events', { count: run.events })}</span>
                  )}
                  {outcome === 'skipped' && (
                    <span className="supporting">
                      {t(run.late ? 'routines.runs.skippedLate' : 'routines.runs.skippedWhy')}
                    </span>
                  )}
                  {run.failure && <span className="supporting">{t(`routines.failure.${run.failure}`)}</span>}
                  {run.retried && <span className="supporting">{t('routines.retried')}</span>}
                  {late && <span className="supporting">{t('routines.runs.late', { at: at(run, run.dueAt) })}</span>}
                  {run.missed > 0 && <span className="supporting">{t('routines.missed', { count: run.missed })}</span>}
                  {(took || run.usage || (outcome === 'reported' && !reminder)) && (
                    <span className="routine-timeline-meta">
                      {took && <span>{took}</span>}
                      {run.usage && <RunUsage usage={run.usage} />}
                      {outcome === 'reported' && <Link to={chat}>{t('routines.openChat')}</Link>}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

function Zone({ timeZone }: { timeZone: string }) {
  const { t } = useTranslation();
  return (
    <span className="row supporting">
      <Globe2 size={16} aria-hidden="true" />
      {t('routines.zone', { zone: timeZone })}
    </span>
  );
}

function Routines({ userId, admin, assistantId }: { userId: string; admin: boolean; assistantId: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const assistant = useAssistantDetail(assistantId, userId);
  const path = `/api/assistants/${assistantId}/routines`;
  const placePath = `/api/assistants/${assistantId}/place-routines`;
  const queryKey = ['routines', userId, assistantId];
  const list = useQuery({
    queryKey,
    queryFn: () => api<RoutinesView>('GET', path),
    networkMode: 'always',
    refetchOnWindowFocus: true,
    refetchInterval: (query) => {
      const rows = query.state.data?.routines ?? [];
      const starting = query.state.data?.atPlaces ?? [];
      if ([...rows, ...starting].some((r) => r.kind === 'work' && r.running)) return 1500;
      if (starting.some((r) => r.enabled)) return 10000;
      return rows.some(
        (r) => scheduleOf(r)?.enabled || (r.kind === 'work' && (r.webhook || r.watch || r.check) && r.enabled),
      )
        ? 10000
        : false;
    },
  });
  const [historyId, setHistory] = useState<string | null>(null);
  const [hookId, setHook] = useState<string | null>(null);
  const models = useModelChoices();
  const [keyBusy, setKeyBusy] = useState(false);
  const [editing, setEditing] = useState<Routine | 'new' | null>(null);
  // The idea that filled in a new routine; after it is saved the idea is gone, so focus moves to Add routine.
  const [idea, setIdea] = useState<RoutineStart | null>(null);
  const [focusAdd, setFocusAdd] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!focusAdd || editing) return;
    addRef.current?.focus();
    setFocusAdd(false);
  }, [focusAdd, editing]);
  const [editingAtPlace, setEditingAtPlace] = useState<PlaceRoutine | null>(null);
  const [deleting, setDeleting] = useState<Routine | PlaceRoutine | null>(null);
  const [sent, setSent] = useState<string>();
  const [acting, setActing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failedId, setFailedId] = useState<string>();
  const selected = useLocation().hash.slice(1);
  const listed = (id: string | null) =>
    !!id && !!list.data && [...list.data.routines, ...list.data.atPlaces].some((r) => r.id === id);
  const hasSelection = listed(selected);
  useEffect(() => {
    if (hasSelection) document.getElementById(selected)?.scrollIntoView({ block: 'center' });
  }, [selected, hasSelection]);
  // Activity opens a routine's History with `?history=<id>`; the address loses it once it is open.
  const [params, setParams] = useSearchParams();
  const wanted = params.get('history');
  const found = listed(wanted);
  useEffect(() => {
    if (!wanted || !list.data) return;
    if (found) setHistory(wanted);
    setParams(
      (old) => {
        old.delete('history');
        return old;
      },
      { replace: true },
    );
  }, [wanted, found, list.data, setParams]);
  // Plugins that fit a task as it was last saved.
  const [suggested, setSuggested] = useState<{ id: string; plugins: PluginSuggestion[] } | null>(null);
  const saves = useRef(0);
  const suggestFor = async (saved: Routine | PlaceRoutine, before?: string) => {
    if (saved.kind !== 'work' || saved.message === before || saved.group || assistant.data?.suggestions === false)
      return;
    saves.current += 1;
    const save = saves.current;
    setSuggested(null);
    try {
      const { plugins } = await api<AssistantDraft>('POST', '/api/assistants/draft', {
        mode: 'plugins',
        assistantId,
        goal: saved.message,
      });
      if (saves.current === save) setSuggested({ id: saved.id, plugins });
    } catch {
      // No suggestions, then: the routine is saved.
    }
  };
  const failure = assistant.error ?? list.error;
  const retry = () => {
    void assistant.refetch();
    void list.refetch();
  };
  if (isGone(failure)) return <Gone title={t('pages.assistantGone')} />;
  if (!list.data || !assistant.data) {
    if (failure)
      return (
        <LoadProblem
          error={failure}
          title={t('routines.loadFailed')}
          whole
          busy={assistant.isFetching || list.isFetching}
          onRetry={retry}
        />
      );
    return <Loading shape="rows" label={t('routines.loading')} page />;
  }
  const { timeZone, routines, atPlaces } = list.data;
  // The days are the space's own, wherever this device is.
  const today = formatDay(new Date(), timeZone);
  const groups = agenda(routines, today);
  const groupTitle = (group: AgendaGroup) =>
    group.kind === 'day' && group.date
      ? formatDate(`${group.date}T00:00Z`, { timeZone: 'UTC', weekday: 'long' })
      : t(`routines.groups.${group.kind as Exclude<AgendaGroup['kind'], 'day'>}`);
  const groupDay = ({ kind, date }: AgendaGroup) =>
    date &&
    formatDate(`${date}T00:00Z`, {
      timeZone: 'UTC',
      month: 'long',
      day: 'numeric',
      ...(kind !== 'day' && { weekday: 'long' }),
    });
  // At the start of a row: the time it comes next, or its date where the group is no day.
  const comesAt = (r: Routine, group: AgendaGroup): ReactNode => {
    const when = scheduleOf(r);
    if (!when || !(group.date || group.kind === 'later')) return null;
    const at = `${when.date}T${when.time}Z`;
    return (
      <time className="routine-time" dateTime={`${when.date}T${when.time}`}>
        {group.date
          ? formatDate(at, { timeZone: 'UTC', timeStyle: 'short' })
          : formatDate(at, {
              timeZone: 'UTC',
              month: 'short',
              day: 'numeric',
              // The year only where the day and month alone could be this year's.
              ...(Date.parse(when.date) - Date.parse(today) > 300 * 86_400_000 && { year: 'numeric' }),
            })}
      </time>
    );
  };
  // How often: the time of day only where the row does not start with it.
  const scheduleText = (r: Routine, group: AgendaGroup): ReactNode => {
    const when = scheduleOf(r);
    if (r.kind === 'work' && (r.watch || r.check)) return <WatchRowText routine={r} timeZone={timeZone} />;
    if (!when) return r.kind === 'work' ? t(r.webhook ? 'routines.row.webhook' : 'routines.row.manualOnly') : null;
    if (when.repeat && when.start)
      return <RepeatDescription repeat={when.repeat} time={when.start.time} bare={!!group.date} />;
    if (group.date) return t('routines.often.once');
    if (group.kind === 'later')
      return t('routines.often.onceAt', {
        time: formatDate(`${when.date}T${when.time}Z`, { timeZone: 'UTC', timeStyle: 'short' }),
      });
    return <When reminder={{ ...when, enabled: true, done: false }} timeZone={timeZone} />;
  };
  // What went wrong or is waiting, with a sign as well as words. What went well is in History.
  type Status = { tone: string; Icon: typeof CircleX; text: string };
  const statusOf = (r: Routine): Status | null => {
    if (r.kind !== 'work') return null;
    if (r.running && r.asks) return { tone: 'warning', Icon: Hand, text: t('routines.row.asks') };
    if (r.running && r.retryAt)
      return {
        tone: 'warning',
        Icon: Hourglass,
        text: t('routines.row.waiting', { at: dayTime(t, r.retryAt, timeZone) }),
      };
    if (r.autoPaused)
      return {
        tone: 'error',
        Icon: TriangleAlert,
        text: t(
          r.failure && isPageFailure(r.failure)
            ? 'routines.page.paused'
            : r.failure && isToolFailure(r.failure)
              ? 'routines.plugin.paused'
              : 'routines.row.autoPaused',
        ),
      };
    if (r.failure || r.lastStatus === 'failed')
      return {
        tone: 'error',
        Icon: CircleX,
        text: t('routines.row.failed', { at: r.lastRunAt ? dayTime(t, r.lastRunAt, timeZone) : '' }),
      };
    return null;
  };
  const history = [...routines, ...atPlaces].find((row) => row.id === historyId);
  const hook = routines.find((row) => row.id === hookId);
  const chat = `/s/${assistant.data.spaceId}/a/${assistantId}`;
  const total = routines.length + atPlaces.length;
  const full = total >= ROUTINE_LIMIT;
  const close = () => {
    setEditing(null);
    setEditingAtPlace(null);
    setIdea(null);
    setDeleting(null);
    setError(null);
  };

  const change = async (
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    id?: string,
    data?: RoutineInput | PlaceRoutineInput | { enabled: boolean },
    // Those that start at a place are written at an address of their own.
    base = path,
  ) => {
    if (busy) return;
    if (data && 'kind' in data && data.kind === 'work' && (await askAi()) === false) return;
    setBusy(true);
    setSent(undefined);
    setError(null);
    setFailedId(undefined);
    try {
      const old = [...routines, ...atPlaces].find((row) => row.id === id);
      const saved = await api<Routine | PlaceRoutine | undefined>(method, id ? `${base}/${id}` : base, data);
      if (saved && method !== 'PATCH') void suggestFor(saved, old?.message);
      // Keep the confirmed write even if the following refresh fails.
      await client.cancelQueries({ queryKey });
      client.setQueryData<RoutinesView>(queryKey, (view) => {
        if (!view) return view;
        const other = (row: { id: string }) => row.id !== (saved?.id ?? id);
        const rows = view.routines.filter(other);
        const starting = view.atPlaces.filter(other);
        if (saved && 'event' in saved) starting.push(saved);
        else if (saved) rows.push(saved);
        rows.sort(routineOrder);
        starting.sort((a, b) => (a.place?.name ?? '').localeCompare(b.place?.name ?? '') || a.id.localeCompare(b.id));
        return { ...view, routines: rows, atPlaces: starting };
      });
      void client.invalidateQueries({ queryKey });
      if (method === 'POST' && idea) setFocusAdd(true);
      if (method !== 'PATCH') close();
    } catch (e) {
      setError(errorText(e));
      if (method === 'PATCH') setFailedId(id);
      if (e instanceof ApiError && (e.status === 404 || e.status === 409)) void list.refetch();
      if (e instanceof ApiError && e.status === 409)
        void client.invalidateQueries({ queryKey: ['routine-preview', userId, path] });
    } finally {
      setBusy(false);
    }
  };
  const pauseAll = async (paused: boolean) => {
    if (busy) return;
    setBusy(true);
    setSent(undefined);
    setError(null);
    setFailedId(undefined);
    try {
      const view = await api<RoutinesView>('PUT', `${path}/paused`, { paused });
      await client.cancelQueries({ queryKey });
      client.setQueryData<RoutinesView>(queryKey, view);
    } catch (e) {
      setError(errorText(e));
      void list.refetch();
    } finally {
      setBusy(false);
    }
  };
  const run = async (row: Routine | PlaceRoutine) => {
    if (busy) return;
    const route = `${path}/${row.id}/runs`;
    const stop = row.kind === 'work' ? row.running : null;
    setActing(row.id);
    setBusy(true);
    setError(null);
    setFailedId(undefined);
    setSent(undefined);
    try {
      const result = await api<{ id: string } | undefined>('POST', stop ? `${route}/${stop}/stop` : route);
      await client.cancelQueries({ queryKey });
      if (row.kind === 'work') {
        const lastStatus: RoutineRun['status'] = stop ? 'stopped' : 'running';
        client.setQueryData<RoutinesView>(
          queryKey,
          (view) =>
            view && {
              ...view,
              routines: view.routines.map(
                (item): Routine =>
                  item.kind === 'work' && item.id === row.id
                    ? { ...item, running: result?.id ?? null, retryAt: null, waitingFor: null, lastStatus }
                    : item,
              ),
            },
        );
      } else setSent(row.id);
      void client.invalidateQueries({ queryKey: ['routine-history', userId, route] });
    } catch (cause) {
      setFailedId(row.id);
      setError(errorText(cause));
    } finally {
      void client.invalidateQueries({ queryKey });
      setBusy(false);
      setActing(undefined);
    }
  };
  const problem = error && <Notice tone="error">{error}</Notice>;
  const runButton = (r: Routine | PlaceRoutine) => {
    const stop = r.kind === 'work' && r.running;
    const Icon = stop ? Square : Play;
    return (
      <Button busy={acting === r.id} disabled={busy} onClick={() => void run(r)}>
        {acting !== r.id && <Icon size={16} aria-hidden="true" />}
        {t(stop ? 'chat.stop' : 'routines.run')}
      </Button>
    );
  };
  const sentNotice = (
    <span className="row supporting" role="status">
      {t('routines.sent')} <Link to={chat}>{t('routines.openChat')}</Link>
    </span>
  );
  return (
    <div className="page stack-24">
      <PageHead
        title={t('settings.pages.assistant.routines')}
        intro={t('routines.intro', { name: assistant.data.name })}
        action={
          <Button
            ref={addRef}
            variant="primary"
            disabled={full || busy}
            onClick={() => {
              setError(null);
              setIdea(null);
              setEditing('new');
            }}
          >
            <Plus size={16} aria-hidden="true" />
            {t('routines.add')}
          </Button>
        }
      />
      <div className="stack">
        {list.data.paused && <Notice>{t('routines.pauseAll.on')}</Notice>}
        {full && <Notice>{t('routines.limit', { max: formatNumber(ROUTINE_LIMIT) })}</Notice>}
        {failure && (
          <Notice tone="error">
            {errorText(failure)}
            <Button onClick={retry}>{t('chat.tryAgain')}</Button>
          </Notice>
        )}
        {!editing && !editingAtPlace && !deleting && !failedId && problem}
        {suggested && listed(suggested.id) && (
          <SuggestedAfterSave
            suggestions={suggested.plugins}
            assistantId={assistantId}
            intro={t('plugins.suggested.forRoutine')}
          />
        )}
        {total === 0 ? (
          <section className="stack-8 centered routines-empty">
            <CalendarPlus className="routines-empty-icon" size={32} aria-hidden="true" />
            <h2>{t('routines.empty')}</h2>
            <p className="supporting">{t('routines.example')}</p>
            {!failure && (
              <Ideas
                assistantId={assistantId}
                timeZone={timeZone}
                busy={busy}
                onPick={(start) => {
                  setError(null);
                  setIdea(start);
                  setEditing('new');
                }}
              />
            )}
          </section>
        ) : (
          groups.map((group) => (
            <section key={group.id} className="stack-8" aria-labelledby={`routines-${group.id}`}>
              <h2 className="agenda-day" id={`routines-${group.id}`}>
                {groupTitle(group)} {groupDay(group) && <span className="supporting">{groupDay(group)}</span>}
              </h2>
              <ul className="agenda-list">
                {group.rows.map((r) => {
                  const when = scheduleOf(r);
                  const webhook = r.kind === 'work' && r.webhook;
                  const running = r.kind === 'work' && !!r.running;
                  const autoPaused = r.kind === 'work' && r.autoPaused;
                  // Its own switch, as it has no schedule.
                  const standing = r.kind === 'work' && (r.webhook || !!r.watch || !!r.check);
                  const switchable = !running && !autoPaused && (standing || (!!when && !when.done));
                  const status = statusOf(r);
                  const TypeIcon =
                    r.kind !== 'work' ? Bell : webhook ? Webhook : r.watch ? Eye : r.check ? Puzzle : Bot;
                  const schedule = scheduleText(r, group);
                  const lines = (
                    <span className="routine-lines">
                      {schedule && <span>{schedule}</span>}
                      {running && !r.retryAt && !r.asks ? (
                        <Waiting label={t('routines.row.running')} kite={assistant.data.kite} />
                      ) : (
                        status && (
                          <span className={`routine-status ${status.tone}`} role="status">
                            <status.Icon className="routine-status-sign" size={15} aria-hidden="true" />
                            <span>{status.text}</span>
                          </span>
                        )
                      )}
                      {r.kind === 'work' && (r.autoPaused || r.failure || r.retryAt) && (
                        <span>
                          {r.running && r.retryAt
                            ? (r.waitingFor === 'auth' || r.waitingFor === 'limit') &&
                              t(`routines.failure.${r.waitingFor}`)
                            : r.failure && t(`routines.failure.${r.failure}`)}
                        </span>
                      )}
                    </span>
                  );
                  return (
                    <li key={r.id} id={r.id} className={urgent(r) ? 'routine-row attention' : 'routine-row'}>
                      {comesAt(r, group)}
                      <span className={`routine-type ${r.kind === 'work' ? 'task' : 'reminder'}`}>
                        <TypeIcon size={18} aria-hidden="true" />
                        <span className="visually-hidden">
                          {t(r.kind === 'work' ? 'routines.taskType' : 'routines.reminderType')}
                        </span>
                      </span>
                      <div className="grow stack-8">
                        {switchable ? (
                          <Switch
                            label={titleOf(r)}
                            checked={standing ? r.enabled : !!when?.enabled}
                            busy={busy}
                            description={lines}
                            onChange={(enabled) => void change('PATCH', r.id, { enabled })}
                          />
                        ) : (
                          <div className="switch-text">
                            <span className="label" dir="auto">
                              {titleOf(r)}
                            </span>
                            <span className="supporting">{lines}</span>
                          </div>
                        )}
                        {r.group && <WritesInGroup group={r.group} spaceId={assistant.data.spaceId} />}
                        {r.kind === 'work' && r.openWork && <p className="supporting">{t('routines.openWork.row')}</p>}
                        {r.kind !== 'work' && r.openWorkTitle && (
                          <p className="supporting">
                            <Trans
                              i18nKey="routines.openWork.reminder"
                              values={{ title: r.openWorkTitle }}
                              components={{ title: <bdi /> }}
                            />
                          </p>
                        )}
                        {r.kind === 'work' && r.model && (
                          <p className="supporting" role={r.modelMissing ? 'status' : undefined}>
                            {r.modelMissing
                              ? t('routines.model.missing')
                              : t('routines.model.row', { name: modelName(models.data, r.model) })}
                          </p>
                        )}
                        {r.kind === 'work' && r.webhook && !r.hasKey && !r.hasGithub && !r.hasStandard && (
                          <div className="row spread">
                            <span className="supporting">{t('routines.webhook.noKey')}</span>
                            <Button disabled={busy} onClick={() => setHook(r.id)}>
                              <KeyRound size={16} aria-hidden="true" />
                              {t('routines.webhook.address')}
                            </Button>
                          </div>
                        )}
                        {r.kind === 'work' && r.webhook && r.refused > 0 && r.refusedAt && (
                          <p className="supporting" role="status">
                            {t('routines.webhook.refused', {
                              count: r.refused,
                              at: formatDate(r.refusedAt, { timeZone, dateStyle: 'medium', timeStyle: 'short' }),
                            })}
                          </p>
                        )}
                        {r.kind === 'work' && (r.webhook || r.check) && r.filtered && r.ignored > 0 && r.ignoredAt && (
                          <p className="supporting">
                            {t(r.check ? 'routines.plugin.ignored' : 'routines.webhook.ignored', {
                              count: r.ignored,
                              at: dayTime(t, r.ignoredAt, timeZone),
                            })}
                          </p>
                        )}
                        {failedId === r.id && problem}
                        {sent === r.id && sentNotice}
                      </div>
                      {(autoPaused || running) && (
                        <span className="routine-row-action">
                          {autoPaused ? (
                            <Button
                              variant="tonal"
                              disabled={busy}
                              onClick={() => void change('PATCH', r.id, { enabled: true })}
                            >
                              {t('routines.resume')}
                            </Button>
                          ) : (
                            runButton(r)
                          )}
                        </span>
                      )}
                      <RowMenu
                        disabled={busy}
                        label={t('routines.moreActions', { name: titleOf(r) })}
                        items={[
                          ...(r.kind === 'work' && r.running
                            ? []
                            : [
                                {
                                  label: t('routines.run'),
                                  icon: <Play size={16} aria-hidden="true" />,
                                  onSelect: () => void run(r),
                                },
                              ]),
                          ...(webhook
                            ? [
                                {
                                  label: t('routines.webhook.address'),
                                  icon: <KeyRound size={16} aria-hidden="true" />,
                                  onSelect: () => setHook(r.id),
                                },
                              ]
                            : []),
                          ...(r.kind === 'work' && r.check
                            ? [
                                {
                                  label: t('routines.filter.title'),
                                  icon: <Filter size={16} aria-hidden="true" />,
                                  onSelect: () => setHook(r.id),
                                },
                              ]
                            : []),
                          {
                            label: t('routines.history'),
                            icon: <History size={16} aria-hidden="true" />,
                            onSelect: () => setHistory(r.id),
                          },
                          ...(r.kind === 'work' && r.running
                            ? []
                            : [
                                {
                                  label: t(r.kind === 'work' ? 'routines.editWork' : 'routines.edit'),
                                  icon: <Pencil size={16} aria-hidden="true" />,
                                  onSelect: () => {
                                    setError(null);
                                    setEditing(r);
                                  },
                                },
                                {
                                  label: t(r.kind === 'work' ? 'routines.removeWork' : 'routines.remove'),
                                  icon: <Trash2 size={16} aria-hidden="true" />,
                                  danger: true,
                                  onSelect: () => {
                                    setError(null);
                                    setDeleting(r);
                                  },
                                },
                              ]),
                        ]}
                      />
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
        <AtPlaces
          routines={atPlaces}
          kite={assistant.data.kite}
          busy={busy}
          message={(id) => (
            <>
              {failedId === id && problem}
              {sent === id && sentNotice}
            </>
          )}
          onSwitch={(r, enabled) => void change('PATCH', r.id, { enabled }, placePath)}
          onRun={(r) => void run(r)}
          onHistory={(r) => setHistory(r.id)}
          onEdit={(r) => {
            setError(null);
            setEditingAtPlace(r);
          }}
          onDelete={(r) => {
            setError(null);
            setDeleting(r);
          }}
        />
        <div className="routines-bar">
          <Zone timeZone={timeZone} />
          {(total > 0 || list.data.paused) && (
            <Switch
              label={t('routines.pauseAll.label')}
              checked={list.data.paused}
              busy={busy}
              onChange={(paused) => void pauseAll(paused)}
            />
          )}
        </div>
      </div>
      <Dialog
        open={!!history}
        title={history ? titleOf(history) : t('routines.history')}
        onClose={() => setHistory(null)}
      >
        {history && (
          <>
            <p className="supporting">{t('routines.runs.subtitle', { zone: timeZone })}</p>
            {failedId === history.id && problem}
            {sent === history.id && sentNotice}
            <RunHistory
              path={`${path}/${history.id}/runs`}
              userId={userId}
              reminder={history.kind !== 'work'}
              chat={history.group ? groupPath(assistant.data.spaceId, history.group.id) : chat}
              stop={runButton(history)}
            />
          </>
        )}
      </Dialog>
      <Dialog
        open={!!hook}
        busy={keyBusy}
        title={t(hook?.kind === 'work' && hook.check ? 'routines.filter.title' : 'routines.webhook.address')}
        onClose={() => {
          if (keyBusy) return;
          const row = hookId;
          const flags = row ? client.getQueryData<RoutineHook>(['routine-hook', userId, `${path}/${row}`]) : undefined;
          setHook(null);
          // Once a caller is set up, the row's Connect a service button goes away (perhaps only after the list
          // refreshes), so focus moves to the row's menu, which stays.
          if (row && (flags?.hasKey || flags?.hasGithub || flags?.hasStandard))
            requestAnimationFrame(() =>
              document.getElementById(row)?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus(),
            );
        }}
      >
        {hook?.kind === 'work' && (
          <>
            <strong dir="auto">{titleOf(hook)}</strong>
            {hook.check ? (
              <CheckFilter
                path={`${path}/${hook.id}`}
                userId={userId}
                onSaved={() => void client.invalidateQueries({ queryKey })}
                onBusy={setKeyBusy}
              />
            ) : (
              <HookDetails
                path={`${path}/${hook.id}`}
                userId={userId}
                admin={admin}
                onKey={() => void client.invalidateQueries({ queryKey })}
                onBusy={setKeyBusy}
              />
            )}
          </>
        )}
      </Dialog>
      <Dialog
        open={editing !== null}
        busy={busy}
        title={
          editing && editing !== 'new' ? <bdi className="routine-title">{titleOf(editing)}</bdi> : t('routines.add')
        }
        intro={
          editing && editing !== 'new' && t(editing.kind === 'work' ? 'routines.steps.work' : 'routines.steps.reminder')
        }
        icon={
          editing &&
          editing !== 'new' && (
            <span className="icon-tile" data-tone="information">
              {editing.kind === 'work' ? <Bot size={18} aria-hidden="true" /> : <Bell size={18} aria-hidden="true" />}
            </span>
          )
        }
        onClose={close}
      >
        {editing && (
          <Editor
            // An idea chosen in the first step fills in the form anew.
            key={idea ? 'idea' : 'own'}
            onIdea={setIdea}
            assistantId={assistantId}
            start={editing === 'new' ? (idea ?? undefined) : undefined}
            reminder={
              editing === 'new'
                ? editing
                : editingVersion(
                    editing,
                    routines.find((row) => row.id === editing.id),
                  )
            }
            assistantName={assistant.data.name}
            assistantModel={assistant.data.model}
            path={path}
            userId={userId}
            timeZone={timeZone}
            busy={busy}
            error={error}
            onClose={close}
            saveAtPlace={(input) => change('POST', undefined, input, placePath)}
            save={(draft) => (editing === 'new' ? change('POST', undefined, draft) : change('PUT', editing.id, draft))}
          />
        )}
      </Dialog>
      <Dialog
        open={editingAtPlace !== null}
        busy={busy}
        title={editingAtPlace && <bdi className="routine-title">{titleOf(editingAtPlace)}</bdi>}
        onClose={close}
      >
        {editingAtPlace && (
          <AtPlaceForm
            routine={editingAtPlace}
            busy={busy}
            error={error}
            onSave={(input) => void change('PUT', editingAtPlace.id, input, placePath)}
            onClose={close}
          />
        )}
      </Dialog>
      <ConfirmDialog
        open={deleting !== null}
        title={t(deleting?.kind === 'work' ? 'routines.confirmWork' : 'routines.confirm')}
        body={
          deleting && (
            <>
              <div className="tight">
                <strong dir="auto">{titleOf(deleting)}</strong>
                <span className="supporting">
                  {'event' in deleting ? (
                    <PlaceStartText name={deleting.place?.name ?? null} event={deleting.event} once={deleting.once} />
                  ) : (
                    <When reminder={scheduleOf(deleting)} timeZone={timeZone} />
                  )}
                </span>
              </div>
              <p>{t('routines.loss')}</p>
              {problem}
            </>
          )
        }
        confirmLabel={t(deleting?.kind === 'work' ? 'routines.removeWork' : 'routines.remove')}
        busy={busy}
        onClose={close}
        onConfirm={() => deleting && void change('DELETE', deleting.id)}
      />
    </div>
  );
}

// How long the saved ideas may take before the general ones show in their place.
const IDEAS_WAIT_MS = 500;

// Ideas for a routine: one press fills in the form, and nothing is saved yet.
// They are the assistant's own, made from its instructions, with Morning brief; the general ones show while its own are
// being made, and when it has none.
function Ideas({
  assistantId,
  timeZone,
  busy,
  onPick,
}: {
  assistantId: string;
  timeZone: string;
  busy: boolean;
  onPick: (start: RoutineStart) => void;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const own = useQuery({
    queryKey: ['routine-ideas', assistantId],
    queryFn: () => api<RoutineIdea[]>('GET', `/api/assistants/${assistantId}/routine-ideas`),
    // Asked again each time the ideas show: the instructions may have changed.
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), IDEAS_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  const general = IDEAS.map((id) => {
    const name = t(`routines.ideas.${id}.name`);
    return {
      id,
      name,
      about: t(`routines.ideas.${id}.description`) as ReactNode,
      start: () => ideaStart(id, { name, message: t(`routines.ideas.${id}.message`) }, timeZone),
    };
  });
  const ideas = own.data?.length
    ? [
        ...own.data.map((idea) => ({
          name: idea.name,
          about: <RepeatDescription repeat={idea.repeat} time={idea.time} />,
          start: () => ownIdeaStart(idea, timeZone),
        })),
        ...general.filter(({ id }) => id === 'morningBrief'),
      ]
    : general;
  const waiting = own.isPending && !waited;
  return (
    <section className={`stack-8 routine-ideas ${waiting ? 'waiting' : ''}`} aria-labelledby={ids}>
      <h3 id={ids}>{t('routines.ideas.title')}</h3>
      <ul className="routine-ideas-list">
        {ideas.map(({ name, about, start }, index) => (
          // By place, so that the focus stays when the assistant's own ideas take the place of the general ones.
          // biome-ignore lint/suspicious/noArrayIndexKey: the places are what stays.
          <li key={index}>
            <Button
              className="routine-idea"
              aria-labelledby={`${ids}-${index}-name`}
              disabled={busy}
              aria-describedby={`${ids}-${index}`}
              onClick={() => onPick(start())}
            >
              <span className="routine-idea-title" id={`${ids}-${index}-name`} dir="auto">
                {name}
              </span>
              <span className="supporting" id={`${ids}-${index}`}>
                {about}
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Editor({
  reminder,
  start,
  onIdea,
  assistantId,
  assistantName,
  assistantModel,
  path,
  userId,
  timeZone,
  busy,
  error,
  save: onSave,
  saveAtPlace,
  onClose,
}: {
  reminder: Routine | 'new';
  // An idea's values for a new routine.
  start?: RoutineStart;
  onIdea: (start: RoutineStart) => void;
  assistantId: string;
  assistantName: string;
  // The assistant's own model; null follows the server's default.
  assistantModel: ModelRef | null;
  path: string;
  userId: string;
  timeZone: string;
  busy: boolean;
  error: string | null;
  save: (draft: RoutineInput) => Promise<void>;
  // A new one that starts at a saved place.
  saveAtPlace: (input: PlaceRoutineInput) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const task = reminder !== 'new' && reminder.kind === 'work' ? reminder : null;
  const [work, setWork] = useState(!!task || !!start?.work);
  const started = task?.webhook
    ? 'webhook'
    : task?.watch
      ? 'page'
      : task?.check
        ? 'plugin'
        : task && !task.schedule
          ? 'manual'
          : 'schedule';
  const [trigger, setTrigger] = useState<'schedule' | 'manual' | 'webhook' | 'place' | 'page' | 'plugin'>(started);
  // A plugin's check is made in chat: here it can only be made more or less often.
  const [checkEvery, setCheckEvery] = useState(task?.check?.every ?? PAGE_CHECK.usual);
  const check = trigger === 'plugin' && task?.check ? { ...task.check, every: checkEvery } : null;
  const [page, setPage] = useState(() => pageDraft(task?.watch));
  const watch = trigger === 'page' && work ? pageOf(page) : null;
  const atPlace = trigger === 'place';
  const [there, setThere] = useState(NO_PLACE);
  const placeName = usePlaces().data?.find((place) => place.id === there.placeId)?.name ?? null;
  const [onlyWhenNeeded, setOnlyWhenNeeded] = useState(!!(task ? task.onlyWhenNeeded : start?.onlyWhenNeeded));
  const [openWork, setOpenWork] = useState(!!(task ? task.openWork : start?.openWork));
  const openWorkHint = useId();
  const [computer, setComputer] = useState(!!task?.computer);
  const computerHint = useId();
  const [readsFiles, setReadsFiles] = useState(!!task?.files);
  const filesHint = useId();
  const [endAfterReport, setEndAfterReport] = useState(!!task?.endAfterReport);
  const [model, setModel] = useState<ModelRef | null>(task?.model ?? null);
  const choices = useModelChoices(work);
  // The assistant's own model while a connection lists it, else the server's, as the run chooses.
  const listed = choices.data?.connections
    .find((item) => item.id === assistantModel?.connectionId)
    ?.models.some((item) => item.id === assistantModel?.model);
  const effective = (listed && assistantModel) || choices.data?.defaults.model || null;
  const inherited = effective
    ? t('routines.model.assistant', { name: modelName(choices.data, effective) })
    : t('routines.model.assistantPlain');
  const watching = trigger === 'page' && work;
  // One that its checks paused starts again when it gets another page or other words.
  const otherPage = !!watch && (watch.url !== task?.watch?.url || watch.phrase !== task.watch.phrase);
  const scheduled = trigger === 'schedule' || (!work && !atPlace);
  const when = reminder === 'new' ? null : scheduleOf(reminder);
  const [original] = useState<ReminderInput>(() =>
    reminder === 'new'
      ? (start?.draft ?? { message: '', date: '', time: '' })
      : {
          name: reminder.name,
          message: reminder.message,
          date: when?.start?.date ?? when?.date ?? '',
          time: when?.start?.time ?? when?.time ?? '',
          repeat: when?.repeat,
          version: when?.occurrenceId,
        },
  );
  const [draft, setDraft] = useState(original);
  // An edit with nothing changed: Save stays off.
  const unchanged =
    reminder !== 'new' &&
    JSON.stringify(draft) === JSON.stringify(original) &&
    (!task ||
      (trigger === started &&
        check?.every === task.check?.every &&
        (trigger !== 'page' || JSON.stringify(watch) === JSON.stringify(pageOf(pageDraft(task.watch)))) &&
        onlyWhenNeeded === task.onlyWhenNeeded &&
        endAfterReport === task.endAfterReport &&
        openWork === task.openWork &&
        computer === task.computer &&
        readsFiles === task.files &&
        sameModel(model, task.model)));
  const { date, time, repeat } = draft;
  const staysEnded =
    task?.schedule?.done &&
    date === original.date &&
    time === original.time &&
    JSON.stringify(repeat) === JSON.stringify(original.repeat);
  const schedule = { date, time, repeat, version: when?.occurrenceId };
  const windowed = repeat?.kind === 'interval' && repeat.days;
  // The date and time of a new schedule fill themselves in, until the person chooses their own.
  const [ownStart, setOwnStart] = useState(!!original.date);
  const usual = (rule: typeof repeat) => (ownStart ? {} : usualStart(rule, timeZone));
  const startOf = (rule: typeof repeat) => (rule?.kind === 'interval' ? `interval ${!!rule.days}` : rule?.kind);
  const repeatProps = {
    repeat: repeat ?? null,
    busy,
    set: (rule: typeof repeat) =>
      setDraft({ ...draft, repeat: rule, ...(startOf(rule) !== startOf(repeat) && usual(rule)) }),
  };
  const valid = RoutinePreviewSchema.safeParse(schedule).success;
  const preview = useQuery({
    queryKey: ['routine-preview', userId, path, timeZone, schedule],
    queryFn: () => api<RoutinePreview>('POST', `${path}/preview`, schedule),
    enabled: scheduled && !!repeat && valid && !staysEnded,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    networkMode: 'always',
    refetchInterval: (query) => {
      const first = query.state.data?.next[0];
      return first ? Math.max(500, Math.min(60000, Date.parse(first) - Date.now() + 50)) : false;
    },
  });
  const checked = valid && !staysEnded && !preview.isFetching && !preview.isError && preview.data;
  const ready = Boolean(
    draft.message.trim() &&
      (!atPlace || placeName) &&
      (!watching || watch) &&
      (!scheduled || (valid && (!repeat || staysEnded || checked))),
  );
  // Which view the dialog shows. A new routine steps through type, what and when, then the summary; an edit opens on
  // the summary, and pressing a line opens one view that Done closes. Only Save on the summary writes.
  const fresh = reminder === 'new';
  const [view, setView] = useState<View>(fresh && !start ? 'type' : 'summary');
  // The summary line that opened the view, or null while stepping through Add.
  const [from, setFrom] = useState<Line | null>(null);
  // The line that gets the focus back on the summary.
  const [returnTo, setReturnTo] = useState<Line | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const changes = useRef(new Map<Line, HTMLButtonElement>());
  useEffect(() => {
    // After the dialog has opened (its own effect runs after this one), move focus into the view.
    const frame = requestAnimationFrame(() => {
      const button = view === 'summary' && returnTo ? changes.current.get(returnTo) : undefined;
      (button ?? heading.current)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [view, returnTo]);
  const ids = useId();
  const stepping = fresh && from === null && STEPS.includes(view);
  const whenReady = atPlace
    ? !!placeName
    : watching
      ? !!watch
      : !scheduled || (valid && (!repeat || staysEnded || !!checked));
  const stepReady = view === 'what' ? !!draft.message.trim() : view === 'when' ? whenReady : true;
  const go = (next: View, back: Line | null = null) => {
    setReturnTo(back);
    setView(next);
  };
  const change = (line: Line) => {
    setFrom(line);
    go(LINE_VIEW[line]);
  };
  const done = () => {
    const line = from;
    setFrom(null);
    go('summary', line);
  };
  const back = () => go(view === 'summary' ? 'when' : view === 'when' ? 'what' : 'type');
  const save = () => {
    if (!ready || busy || unchanged) return;
    const expectedNext = repeat && checked ? checked.next[0] : undefined;
    if (scheduled && repeat && !staysEnded && (!expectedNext || Date.parse(expectedNext) <= Date.now())) {
      void preview.refetch();
      return;
    }
    if (atPlace) {
      const { name, message } = draft;
      void saveAtPlace({ kind: work ? 'work' : 'reminder', name, message, ...there, onlyWhenNeeded });
    } else if (work) {
      void onSave({
        kind: 'work',
        name: draft.name,
        message: draft.message,
        version: task?.occurrenceId,
        onlyWhenNeeded,
        endAfterReport: stopsAfterMatch,
        webhook: trigger === 'webhook',
        watch,
        check: check && { every: check.every },
        schedule: scheduled ? { ...schedule, expectedNext } : null,
        ...(openWork !== !!task?.openWork && { openWork }),
        ...((trigger === 'webhook' || watching || check) && { computer, files: readsFiles }),
        // Sent only when changed: an edit never re-sends a model that may have gone meanwhile.
        ...(!sameModel(model, task?.model ?? null) && { model }),
      });
    } else void onSave({ ...draft, expectedNext });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (view === 'summary') return save();
    if (!stepReady) return;
    if (from) return done();
    if (view === 'what') setDraft({ ...draft, ...usual(repeat) });
    go(view === 'type' ? 'what' : view === 'what' ? 'when' : 'summary');
  };
  const stopsAfterMatch = ((scheduled && !!repeat) || watching || !!check) && onlyWhenNeeded && endAfterReport;
  // The status that Save will give it, by the server's rules: a finished schedule that changes starts again; an
  // unchanged one stays Done or Ended; a task that moves onto a schedule starts enabled.
  const savedSchedule = task ? task.schedule : when;
  const scheduleChanged =
    date !== original.date || time !== original.time || JSON.stringify(repeat) !== JSON.stringify(original.repeat);
  const finished = !!savedSchedule?.done && !scheduleChanged;
  const paused = !!savedSchedule && !savedSchedule.enabled && !savedSchedule.done;
  const scheduleFields = (
    <>
      <RepeatPicker {...repeatProps} />
      <RepeatFields {...repeatProps} />
      <div className="stack-8">
        <div className={windowed ? 'routine-when routine-window' : 'routine-when'}>
          <Field label={t(repeat ? 'routines.start' : 'routines.date')}>
            {(props) => (
              <input
                {...props}
                className="input"
                type="date"
                required
                readOnly={busy}
                value={draft.date}
                onChange={(event) => {
                  setOwnStart(true);
                  setDraft({ ...draft, date: event.target.value });
                }}
              />
            )}
          </Field>
          <Field label={t(windowed ? 'routines.from' : 'routines.time')}>
            {(props) => (
              <input
                {...props}
                className="input"
                type="time"
                required
                readOnly={busy}
                value={draft.time}
                onChange={(event) => {
                  setOwnStart(true);
                  setDraft({ ...draft, time: event.target.value });
                }}
              />
            )}
          </Field>
          {repeat?.kind === 'interval' && windowed && (
            <Field
              label={t('routines.until')}
              error={
                !repeat.until ? t('routines.missingEnd') : time && time >= repeat.until ? t('routines.laterEnd') : null
              }
            >
              {(props) => (
                <input
                  {...props}
                  className="input"
                  type="time"
                  required
                  readOnly={busy}
                  value={repeat.until ?? ''}
                  onChange={(e) => setDraft({ ...draft, repeat: { ...repeat, until: e.target.value } })}
                />
              )}
            </Field>
          )}
        </div>
        <Zone timeZone={checked ? checked.timeZone : timeZone} />
      </div>
      {staysEnded && <Notice>{t('routines.endedHint')}</Notice>}
      {repeat && checked && (
        <div className="stack-8" role="status">
          <span className="label">
            <RepeatDescription repeat={repeat} time={time} />
          </span>
          <span className="supporting">{t('routines.next')}</span>
          <NextTimes times={checked.next} timeZone={checked.timeZone} />
        </div>
      )}
      {previewState()}
    </>
  );
  // The preview's loading and failure, on the When view and on the summary alike.
  function previewState() {
    if (!scheduled || !repeat || !valid || staysEnded) return null;
    if (preview.isFetching && !checked) return <Loading shape="rows" />;
    if (preview.isError)
      return (
        <Notice tone="error">
          {errorText(preview.error)}
          <Button onClick={() => void preview.refetch()}>{t('chat.tryAgain')}</Button>
        </Notice>
      );
    return null;
  }
  const onlyWhenNeededBox = (
    <label className="check">
      <input
        type="checkbox"
        checked={onlyWhenNeeded}
        disabled={busy}
        onChange={(e) => setOnlyWhenNeeded(e.target.checked)}
      />
      {t('routines.onlyWhenNeeded')}
    </label>
  );
  const offered =
    !model ||
    !choices.data ||
    choices.data.connections.some(
      (item) =>
        item.id === model.connectionId &&
        item.models.some((m) => m.id === model.model && (!model.effort || m.efforts.includes(model.effort))),
    );
  const modelText = !model
    ? inherited
    : !offered
      ? t('routines.model.gone', { name: model.model })
      : model.effort
        ? t('routines.summary.modelEffort', {
            name: modelName(choices.data, model),
            effort: t(`setup.ai.effort.names.${model.effort}`),
          })
        : modelName(choices.data, model);
  const callers = task
    ? [
        task.hasGithub && t('routines.connect.github'),
        task.hasStandard && t('routines.connect.standard'),
        task.hasKey && t('routines.connect.key'),
      ].filter((item) => typeof item === 'string')
    : [];
  const whenText = atPlace ? (
    <PlaceStartText name={placeName} event={there.event} once={there.once} />
  ) : watching ? (
    watch && (
      <span className="tight">
        <PageStartText watch={watch} />
        <bdi className="supporting reminder-text" dir="ltr">
          {watch.url}
        </bdi>
        {task?.watch && !task.enabled && !(task.autoPaused && otherPage) && (
          <span className="supporting">{t('routines.proposal.paused')}</span>
        )}
      </span>
    )
  ) : check ? (
    <span className="tight">
      <PluginStartText check={check} />
      {!task?.enabled && <span className="supporting">{t('routines.proposal.paused')}</span>}
    </span>
  ) : !scheduled ? (
    trigger === 'manual' ? (
      t('routines.steps.manual')
    ) : (
      <span className="tight">
        <span>{t('routines.steps.webhook')}</span>
        <span className="supporting">
          {!task?.webhook
            ? t('routines.summary.webhookNew')
            : callers.length
              ? t('routines.summary.callers', { names: commaList(callers) })
              : t('routines.summary.noCallers')}
        </span>
        {task?.webhook && !task.enabled && <span className="supporting">{t('routines.webhook.paused')}</span>}
      </span>
    )
  ) : finished && repeat ? (
    t('routines.ended')
  ) : repeat ? (
    <span className="tight">
      <RepeatDescription repeat={repeat} time={time} paused={paused} />
      {!paused && checked && <NextTimes times={checked.next} timeZone={checked.timeZone} />}
    </span>
  ) : (
    <When
      reminder={{ date, time, start: null, repeat: null, enabled: !paused, done: finished } as RoutineSchedule}
      timeZone={timeZone}
      paused={paused}
    />
  );
  // First what it does and when, then what most people leave alone.
  const what: SummaryLine = {
    line: 'message',
    Icon: ScrollText,
    label: t(work ? 'routines.summary.does' : 'routines.summary.says'),
    value: (
      <span className="routine-summary-text" dir="auto">
        {draft.message}
      </span>
    ),
  };
  const named: SummaryLine = {
    line: 'name',
    Icon: Type,
    label: t('routines.summary.name'),
    value: draft.name?.trim() ? <span dir="auto">{draft.name}</span> : t('routines.summary.noName'),
  };
  const timed: SummaryLine = {
    line: 'when',
    Icon: CalendarClock,
    label: t('routines.summary.when'),
    value: whenText,
  };
  const groups: SummaryLine[][] = !work
    ? [[timed, what], [named]]
    : [
        [
          timed,
          what,
          {
            line: 'messages',
            Icon: MessageCircle,
            label: t('routines.summary.messages'),
            value: t(
              !onlyWhenNeeded
                ? 'routines.summary.everyRun'
                : stopsAfterMatch
                  ? watching || check
                    ? 'routines.page.untilMatch'
                    : 'routines.summary.untilMatch'
                  : 'routines.summary.whenNeeded',
            ),
          },
        ],
        // One that starts at a place uses the assistant's model and does not read open work.
        atPlace
          ? [named]
          : [
              named,
              { line: 'model', Icon: Cpu, label: t('routines.model.label'), value: modelText },
              {
                line: 'openWork',
                Icon: ClipboardList,
                label: t('routines.summary.openWork'),
                value: openWork ? (
                  <span className="tight">
                    <span>{t('routines.summary.openWorkOn')}</span>
                    <span className="supporting">{t('routines.openWork.hint', { name: assistantName })}</span>
                  </span>
                ) : (
                  t('routines.summary.openWorkOff')
                ),
              },
              ...(trigger === 'webhook' || watching || check
                ? [
                    {
                      line: 'computer' as const,
                      Icon: Monitor,
                      label: t('routines.computer.label'),
                      value: t(computer ? 'routines.computer.on' : 'routines.computer.off'),
                    },
                    {
                      line: 'files' as const,
                      Icon: FileText,
                      label: t('routines.files.label'),
                      value: t(readsFiles ? 'routines.files.on' : 'routines.files.off'),
                    },
                  ]
                : []),
            ],
      ];
  const leavesAddress = !!task?.webhook && trigger !== 'webhook' && (task.hasKey || task.hasGithub || task.hasStandard);
  const title = {
    type: t('routines.steps.typeTitle', { name: assistantName }),
    what: t(
      from === 'name' ? 'routines.steps.nameTitle' : work ? 'routines.steps.whatWork' : 'routines.steps.whatReminder',
    ),
    when: t(work ? 'routines.steps.whenWork' : 'routines.steps.whenReminder'),
    messages: t('routines.steps.messagesTitle'),
    model: t(from === 'openWork' ? 'routines.steps.openWorkTitle' : 'routines.steps.modelTitle'),
    computer: t('routines.computer.title'),
    files: t('routines.files.title'),
    // An edit's lines need no title of their own: the dialog has the routine's name.
    summary: fresh && t('routines.summary.check'),
  }[view];
  const step = STEPS.indexOf(view) + 1;
  // An existing routine does not move to a place: it is deleted and added again.
  const triggers = [
    'schedule' as const,
    ...(fresh ? (['place'] as const) : []),
    ...(work ? ([...(task?.check ? (['plugin'] as const) : []), 'page', 'manual', 'webhook'] as const) : []),
  ];
  return (
    <form className="stack" onSubmit={submit} noValidate>
      {stepping && (
        <div className="routine-steps">
          <div className="routine-steps-bar" aria-hidden="true">
            {STEPS.map((item, at) => (
              <span key={item} className={at < step ? 'on' : undefined} />
            ))}
          </div>
          <span className="supporting">{t('routines.steps.count', { step, total: STEPS.length })}</span>
        </div>
      )}
      {title && (
        <h3 className="routine-view-title" ref={heading} tabIndex={-1} id={`${ids}-title`}>
          {title}
        </h3>
      )}
      {view === 'type' && (
        <fieldset className="choice-cards" aria-labelledby={`${ids}-title`} disabled={busy}>
          {(['reminder', 'work'] as const).map((kind) => (
            <label key={kind} className="choice-card">
              <input
                type="radio"
                name={`${ids}-type`}
                checked={work === (kind === 'work')}
                onChange={() => setWork(kind === 'work')}
              />
              <span className="choice-card-text">
                <span className="choice-card-title">{t(`routines.steps.${kind}Choice`)}</span>
                <span className="supporting">{t(`routines.steps.${kind}ChoiceHint`)}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {view === 'type' && !start && <Ideas assistantId={assistantId} timeZone={timeZone} busy={busy} onPick={onIdea} />}
      {view === 'what' && (
        <>
          {from !== 'name' && (
            <Field
              label={t(work ? 'routines.instructions' : 'routines.message')}
              hint={t(work ? 'routines.workHint' : 'routines.reminderHint', { name: assistantName })}
            >
              {(props) => (
                <textarea
                  {...props}
                  className="textarea"
                  rows={work ? 4 : 3}
                  dir="auto"
                  required
                  readOnly={busy}
                  maxLength={MESSAGE_MAX}
                  value={draft.message}
                  onChange={(event) => setDraft({ ...draft, message: event.target.value })}
                />
              )}
            </Field>
          )}
          {from !== 'message' && (
            <Field label={t('routines.name')}>
              {(props) => (
                <input
                  {...props}
                  className="input"
                  dir="auto"
                  readOnly={busy}
                  value={draft.name ?? ''}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              )}
            </Field>
          )}
          {work && stepping && onlyWhenNeededBox}
        </>
      )}
      {view === 'when' && (
        <>
          {(work || fresh) && (
            <fieldset className="choice-cards" aria-labelledby={`${ids}-title`} disabled={busy}>
              {triggers.map((kind) => (
                <label key={kind} className="choice-card">
                  <input
                    type="radio"
                    name={`${ids}-trigger`}
                    checked={kind === 'schedule' ? scheduled : trigger === kind}
                    onChange={() => {
                      setTrigger(kind);
                      if (kind === 'schedule') setDraft({ ...draft, ...usual(repeat) });
                      // Allowed for one kind of start only: others can write on a page than call an address.
                      setComputer(!!task?.computer && kind === started);
                      setReadsFiles(!!task?.files && kind === started);
                      // Pages change in ways that matter to nobody: a new one starts with a message only when needed.
                      if (kind === 'page' && fresh) setOnlyWhenNeeded(true);
                    }}
                  />
                  <span className="choice-card-text">
                    <span className="choice-card-title">{t(`routines.steps.${kind}`)}</span>
                    <span className="supporting">{t(`routines.steps.${kind}Hint`)}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {atPlace && <PlaceFields value={there} busy={busy} onChange={setThere} />}
          {watching && (
            <PageFields
              value={page}
              busy={busy}
              onChange={(next) => {
                setPage(next);
                // Others write on another page: the computer and the files are allowed again for it.
                if (next.url !== page.url) {
                  const samePage = pageOf(next)?.url === task?.watch?.url;
                  setComputer(!!task?.computer && samePage);
                  setReadsFiles(!!task?.files && samePage);
                }
              }}
            />
          )}
          {check && (
            <>
              <div className="stack-8">
                <span className="label">{t(check.delivery ? 'routines.plugin.event' : 'routines.plugin.asks')}</span>
                <PluginAsks check={check} />
                <p className="supporting">{t('routines.plugin.asksHint', { name: assistantName })}</p>
              </div>
              {check.delivery === 'push' ? (
                <p>{t('routines.plugin.immediate')}</p>
              ) : (
                <OftenField value={checkEvery} busy={busy} onChange={setCheckEvery} />
              )}
            </>
          )}
          {scheduled && scheduleFields}
          {leavesAddress && <Notice tone="warning">{t('routines.summary.leavesAddress')}</Notice>}
        </>
      )}
      {view === 'messages' && (
        <>
          {onlyWhenNeededBox}
          {((scheduled && repeat) || watching || check) && onlyWhenNeeded && (
            <label className="check">
              <input
                type="checkbox"
                checked={endAfterReport}
                disabled={busy}
                onChange={(e) => setEndAfterReport(e.target.checked)}
              />
              {t(watching || check ? 'routines.page.endAfterReport' : 'routines.endAfterReport')}
            </label>
          )}
        </>
      )}
      {view === 'model' && (
        <>
          {from === 'openWork' ? null : choices.isPending ? (
            <Loading shape="rows" />
          ) : !choices.data ? (
            <Notice tone="error">
              {t('routines.model.failed')}
              <Button onClick={() => void choices.refetch()}>{t('chat.tryAgain')}</Button>
            </Notice>
          ) : (
            <ModelFields
              label={t('routines.model.label')}
              hint={t('routines.model.hint')}
              empty={inherited}
              emptyEffort={t('routines.model.assistantEffort')}
              missing={model ? t('routines.model.gone', { name: model.model }) : undefined}
              connections={choices.data.connections}
              value={model}
              disabled={busy}
              onChange={setModel}
            />
          )}
          {from !== 'model' && (
            <div className="tight">
              <label className="check">
                <input
                  type="checkbox"
                  checked={openWork}
                  disabled={busy}
                  aria-describedby={openWorkHint}
                  onChange={(e) => setOpenWork(e.target.checked)}
                />
                {t('routines.openWork.label')}
              </label>
              <p className="supporting" id={openWorkHint}>
                {t('routines.openWork.hint', { name: assistantName })}
              </p>
            </div>
          )}
        </>
      )}
      {view === 'computer' && (
        <div className="tight">
          <label className="check">
            <input
              type="checkbox"
              checked={computer}
              disabled={busy}
              aria-describedby={computerHint}
              onChange={(e) => setComputer(e.target.checked)}
            />
            {t('routines.computer.label')}
          </label>
          <p className="supporting" id={computerHint}>
            {t(
              watching
                ? 'routines.page.computerHint'
                : check
                  ? 'routines.plugin.computerHint'
                  : 'routines.computer.hint',
              { name: assistantName },
            )}
          </p>
        </div>
      )}
      {view === 'files' && (
        <div className="tight">
          <label className="check">
            <input
              type="checkbox"
              checked={readsFiles}
              disabled={busy}
              aria-describedby={filesHint}
              onChange={(e) => setReadsFiles(e.target.checked)}
            />
            {t('routines.files.label')}
          </label>
          <p className="supporting" id={filesHint}>
            {t(watching ? 'routines.page.filesHint' : check ? 'routines.plugin.filesHint' : 'routines.files.hint', {
              name: assistantName,
            })}
          </p>
        </div>
      )}
      {view === 'summary' && (
        <>
          {fresh && (
            <p className="row supporting">
              {work ? <Bot size={16} aria-hidden="true" /> : <Bell size={16} aria-hidden="true" />}
              {t(work ? 'routines.steps.work' : 'routines.steps.reminder')}
            </p>
          )}
          {groups.map((group) => (
            <ul key={group[0]?.line} className="card row-card routine-summary">
              {group.map(({ line, Icon, label, value }) => (
                <li key={line}>
                  <button
                    ref={(button) => {
                      if (button) changes.current.set(line, button);
                      else changes.current.delete(line);
                    }}
                    type="button"
                    className="row-card-row"
                    disabled={busy}
                    onClick={() => change(line)}
                  >
                    <Icon size={18} aria-hidden="true" />
                    <span className="tight grow">
                      <span className="supporting">{label}</span>
                      <span className="routine-summary-value">{value}</span>
                    </span>
                    <ChevronRight className="flip-rtl" size={16} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ))}
          {previewState()}
          {work && <p className="supporting">{t('routines.workHint', { name: assistantName })}</p>}
          {leavesAddress && <Notice tone="warning">{t('routines.summary.leavesAddress')}</Notice>}
          {error && (
            // The summary can be longer than the dialog: a save that failed shows why.
            <div ref={(shown) => shown?.scrollIntoView({ block: 'nearest' })}>
              <Notice tone="error">{error}</Notice>
            </div>
          )}
        </>
      )}
      <div className="row spread vault-foot">
        {from ? (
          <span />
        ) : stepping && view !== 'type' ? (
          <Button disabled={busy} onClick={back}>
            <ChevronLeft size={16} className="flip-rtl" aria-hidden="true" />
            {t('routines.steps.back')}
          </Button>
        ) : fresh && view === 'summary' ? (
          <Button disabled={busy} onClick={back}>
            <ChevronLeft size={16} className="flip-rtl" aria-hidden="true" />
            {t('routines.steps.back')}
          </Button>
        ) : (
          <Button variant="quiet" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
        )}
        {view === 'summary' ? (
          <Button type="submit" variant="primary" busy={busy} disabled={!ready || unchanged}>
            {t(fresh ? (work ? 'routines.steps.saveTask' : 'routines.save') : 'common.save')}
          </Button>
        ) : from ? (
          <Button type="submit" disabled={busy || !stepReady}>
            {t('routines.steps.done')}
          </Button>
        ) : (
          <Button type="submit" variant="primary" disabled={busy || !stepReady}>
            {t('routines.steps.continue')}
          </Button>
        )}
      </div>
    </form>
  );
}
