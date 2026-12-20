import {
  MESSAGE_MAX,
  type ModelRef,
  needsAttention,
  type ReminderInput,
  ROUTINE_LIMIT,
  type Routine,
  type RoutineHook,
  type RoutineInput,
  type RoutinePreview,
  RoutinePreviewSchema,
  type RoutineRun,
  type RoutineSchedule,
  type RoutinesView,
  routineOrder,
  scheduleOf,
  usageTokens,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, ChevronLeft, Globe2, History, KeyRound, Pencil, Play, Plus, Square, Trash2 } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useLocation, useOutletContext, useParams } from 'react-router';
import { ApiError, api, errorText } from '../api';
import { Loading, Waiting } from '../components/loading';
import { ConfirmDialog, Dialog, RowMenu } from '../components/overlay';
import { Button, Field, Notice, Switch } from '../components/ui';
import { formatDate, formatNumber, formatUsd } from '../i18n/format';
import { ModelFields } from '../setup/step-ai';
import { modelName, useModelChoices } from './model-names';
import { NextTimes, RepeatDescription, RepeatFields, RepeatPicker } from './repeat-fields';
import { HookDetails } from './routine-hook';
import { IDEAS, ideaStart, type RoutineStart } from './routine-ideas';
import { useAssistantDetail } from './settings-nav';
import { SettingsPage } from './settings-pages';
import type { ShellContext } from './shell';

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

const titleOf = (r: Routine) => r.name || r.message;

// The editor's views, and the summary lines whose Change opens one of them.
type View = 'type' | 'what' | 'when' | 'messages' | 'model' | 'summary';
type Line = 'message' | 'name' | 'when' | 'messages' | 'model' | 'openWork';
const STEPS: View[] = ['type', 'what', 'when'];
const LINE_VIEW: Record<Line, View> = {
  message: 'what',
  name: 'what',
  when: 'when',
  messages: 'messages',
  model: 'model',
  openWork: 'model',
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

function RunUsage({ usage }: { usage: NonNullable<RoutineRun['usage']> }) {
  const { t } = useTranslation();
  const tokens = usageTokens(usage);
  return (
    <div className="row supporting">
      <span>{t('routines.calls', { count: usage.calls, amount: formatNumber(usage.calls) })}</span>
      {(usage.input !== null || usage.output !== null) && (
        <span>{t('routines.tokens', { count: tokens, amount: formatNumber(tokens) })}</span>
      )}
      <span>
        {usage.usd === null
          ? t('usage.noPrice')
          : t(usage.unpriced ? 'routines.partialEstimate' : 'routines.estimate', { amount: formatUsd(usage.usd) })}
      </span>
    </div>
  );
}

function RunHistory({ path, userId }: { path: string; userId: string }) {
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
  if (!history.data.length) return <p className="supporting">{t('routines.noRuns')}</p>;
  return (
    <ul className="list">
      {history.data.map((run) => {
        const stamp = (at: string) =>
          formatDate(at, { timeZone: run.timeZone, dateStyle: 'medium', timeStyle: 'short' });
        const started = run.startedAt ?? run.firedAt;
        const neverStarted = !run.startedAt && run.status !== 'complete' && run.status !== 'quiet';
        const late = !run.manual && !neverStarted && Date.parse(started) >= Date.parse(run.dueAt) + 60_000;
        return (
          <li key={run.id}>
            <div className="stack-8">
              {(run.manual || run.startedAt || run.status !== 'complete') && (
                <span className="label">
                  {t(
                    run.status === 'running' && run.retryAt
                      ? 'routines.status.waiting'
                      : `routines.status.${run.status}`,
                  )}
                </span>
              )}
              <span>
                {t(
                  neverStarted
                    ? run.manual
                      ? 'routines.queuedAt'
                      : 'routines.scheduledFor'
                    : run.manual
                      ? 'routines.manual'
                      : 'routines.fired',
                  {
                    at: stamp(neverStarted && !run.manual ? run.dueAt : started),
                  },
                )}
              </span>
              {run.events > 0 && (
                <span className="supporting">{t('routines.webhook.events', { count: run.events })}</span>
              )}
              {run.retryAt && <span>{t('routines.retryAt', { at: stamp(run.retryAt) })}</span>}
              {run.retried && <span className="supporting">{t('routines.retried')}</span>}
              {/* A run that waits says why only when someone must act; an outage ends by itself. */}
              {run.failure && !(run.retryAt && run.failure === 'offline') && (
                <span>{t(`routines.failure.${run.failure}`)}</span>
              )}
              {late && <span className="supporting">{t('routines.due', { at: stamp(run.dueAt) })}</span>}
              {run.missed > 0 && <span>{t('routines.missed', { count: run.missed })}</span>}
              <span className="supporting">{run.timeZone}</span>
              {run.usage && <RunUsage usage={run.usage} />}
            </div>
          </li>
        );
      })}
    </ul>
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
  const queryKey = ['routines', userId, assistantId];
  const list = useQuery({
    queryKey,
    queryFn: () => api<RoutinesView>('GET', path),
    networkMode: 'always',
    refetchOnWindowFocus: true,
    refetchInterval: (query) => {
      const rows = query.state.data?.routines ?? [];
      if (rows.some((r) => r.kind === 'work' && r.running)) return 1500;
      return rows.some((r) => scheduleOf(r)?.enabled || (r.kind === 'work' && r.webhook && r.enabled)) ? 10000 : false;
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
  const [deleting, setDeleting] = useState<Routine | null>(null);
  const [sent, setSent] = useState<string>();
  const [acting, setActing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failedId, setFailedId] = useState<string>();
  const selected = useLocation().hash.slice(1);
  const hasSelection = list.data?.routines.some((r) => r.id === selected);
  useEffect(() => {
    if (hasSelection) document.getElementById(selected)?.scrollIntoView({ block: 'center' });
  }, [selected, hasSelection]);
  const failure = assistant.error ?? list.error;
  const retry = () => {
    void assistant.refetch();
    void list.refetch();
  };
  const missing = failure instanceof ApiError && (failure.status === 404 || failure.status === 403);
  if (missing) return <Notice tone="error">{t('common.notFound')}</Notice>;
  if (!list.data || !assistant.data) {
    if (failure)
      return (
        <Notice tone="error">
          {errorText(failure)}
          <Button onClick={retry}>{t('chat.tryAgain')}</Button>
        </Notice>
      );
    return <Loading shape="rows" label={t('routines.loading')} page />;
  }
  const { timeZone, routines } = list.data;
  const attention = routines.filter(needsAttention);
  const groups = attention.length
    ? [
        { label: t('routines.attention'), rows: attention },
        { label: t('routines.others'), rows: routines.filter((r) => !needsAttention(r)) },
      ]
    : [{ label: null, rows: routines }];
  const history = routines.find((row) => row.id === historyId);
  const hook = routines.find((row) => row.id === hookId);
  const chat = `/s/${assistant.data.spaceId}/a/${assistantId}`;
  const full = routines.length >= ROUTINE_LIMIT;
  const close = () => {
    setEditing(null);
    setIdea(null);
    setDeleting(null);
    setError(null);
  };

  const change = async (
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    id?: string,
    data?: RoutineInput | { enabled: boolean },
  ) => {
    if (busy) return;
    setBusy(true);
    setSent(undefined);
    setError(null);
    setFailedId(undefined);
    try {
      const saved = await api<Routine | undefined>(method, id ? `${path}/${id}` : path, data);
      // Keep the confirmed write even if the following refresh fails.
      await client.cancelQueries({ queryKey });
      client.setQueryData<RoutinesView>(queryKey, (view) => {
        if (!view) return view;
        const rows = view.routines.filter((row) => row.id !== (saved?.id ?? id));
        if (saved) rows.push(saved);
        rows.sort(routineOrder);
        return { ...view, routines: rows };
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
  const run = async (row: Routine) => {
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
  const runButton = (r: Routine) => {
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
    <SettingsPage
      group="assistant"
      groupName={assistant.data.name}
      title={t('settings.pages.assistant.routines')}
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
    >
      <div className="stack-8">
        <Zone timeZone={timeZone} />
        {(routines.length > 0 || list.data?.paused) && (
          <Switch
            label={t('routines.pauseAll.label')}
            description={
              list.data?.paused ? t('routines.pauseAll.on') : t('routines.pauseAll.hint', { name: assistant.data.name })
            }
            checked={!!list.data?.paused}
            busy={busy}
            onChange={(paused) => void pauseAll(paused)}
          />
        )}
        {full && <Notice>{t('routines.limit', { max: formatNumber(ROUTINE_LIMIT) })}</Notice>}
        {failure && (
          <Notice tone="error">
            {errorText(failure)}
            <Button onClick={retry}>{t('chat.tryAgain')}</Button>
          </Notice>
        )}
        {!editing && !deleting && !failedId && problem}
        {routines.length === 0 ? (
          <section className="stack-8 centered routines-empty">
            <CalendarPlus className="routines-empty-icon" size={32} aria-hidden="true" />
            <h2>{t('routines.empty')}</h2>
            <p className="supporting">{t('routines.example')}</p>
            {!failure && (
              <section className="stack-8 routine-ideas" aria-labelledby="routine-ideas">
                <h3 id="routine-ideas">{t('routines.ideas.title')}</h3>
                <ul className="routine-ideas-list">
                  {IDEAS.map((id) => (
                    <li key={id}>
                      <Button
                        className="routine-idea"
                        aria-labelledby={`routine-idea-${id}-name`}
                        disabled={busy}
                        aria-describedby={`routine-idea-${id}`}
                        onClick={() => {
                          setError(null);
                          setIdea(
                            ideaStart(
                              id,
                              { name: t(`routines.ideas.${id}.name`), message: t(`routines.ideas.${id}.message`) },
                              timeZone,
                            ),
                          );
                          setEditing('new');
                        }}
                      >
                        <span className="routine-idea-title" id={`routine-idea-${id}-name`}>
                          {t(`routines.ideas.${id}.name`)}
                        </span>
                        <span className="supporting" id={`routine-idea-${id}`}>
                          {t(`routines.ideas.${id}.description`)}
                        </span>
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </section>
        ) : (
          groups
            .filter((group) => group.rows.length > 0)
            .map((group) => (
              <section key={group.label} className="stack-8">
                {group.label && <h2>{group.label}</h2>}
                <ul className="list routines-list">
                  {group.rows.map((r) => {
                    const when = scheduleOf(r);
                    const webhook = r.kind === 'work' && r.webhook;
                    return (
                      <li key={r.id} id={r.id}>
                        <div className="grow stack-8">
                          {webhook && !r.autoPaused ? (
                            <Switch
                              label={titleOf(r)}
                              checked={r.enabled}
                              busy={busy}
                              description={t(r.enabled ? 'routines.webhook.when' : 'routines.webhook.paused')}
                              onChange={(enabled) => void change('PATCH', r.id, { enabled })}
                            />
                          ) : !when || when.done || (r.kind === 'work' && (r.running || r.autoPaused)) ? (
                            <div className="switch-text">
                              <span className="label" dir="auto">
                                {titleOf(r)}
                              </span>
                              {when && (
                                <span className="supporting">
                                  <When reminder={when} timeZone={timeZone} paused={!when.enabled} />
                                </span>
                              )}
                            </div>
                          ) : (
                            <Switch
                              label={titleOf(r)}
                              checked={when.enabled}
                              busy={busy}
                              description={<When reminder={when} timeZone={timeZone} paused={!when.enabled} />}
                              onChange={(enabled) => void change('PATCH', r.id, { enabled })}
                            />
                          )}
                          {r.kind === 'work' && needsAttention(r) && (
                            <div className="tight">
                              {r.failure && <p>{t(`routines.failure.${r.failure}`)}</p>}
                              {r.autoPaused && <p className="supporting">{t('routines.autoPaused')}</p>}
                            </div>
                          )}
                          {r.kind === 'work' && r.openWork && (
                            <p className="supporting">{t('routines.openWork.row')}</p>
                          )}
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
                          {r.kind === 'work' && (
                            <div className="row spread">
                              {r.running && r.retryAt ? (
                                <span role="status" className="tight">
                                  <span className="supporting">
                                    {t('routines.retryAt', {
                                      at: formatDate(r.retryAt, { timeZone, dateStyle: 'medium', timeStyle: 'short' }),
                                    })}
                                  </span>
                                  {(r.waitingFor === 'auth' || r.waitingFor === 'limit') && (
                                    <span className="supporting">{t(`routines.failure.${r.waitingFor}`)}</span>
                                  )}
                                </span>
                              ) : r.running ? (
                                <Waiting label={t('routines.status.running')} kite={assistant.data.kite} />
                              ) : r.autoPaused ? (
                                <Button
                                  variant="primary"
                                  disabled={busy}
                                  onClick={() => void change('PATCH', r.id, { enabled: true })}
                                >
                                  {t('routines.resume')}
                                </Button>
                              ) : (
                                <span className="row supporting" role="status">
                                  {r.lastStatus ? t(`routines.status.${r.lastStatus}`) : t('routines.onDemand')}
                                  {r.lastStatus === 'complete' && <Link to={chat}>{t('routines.openChat')}</Link>}
                                </span>
                              )}
                              {runButton(r)}
                            </div>
                          )}
                          {failedId === r.id && problem}
                          {sent === r.id && sentNotice}
                        </div>
                        <RowMenu
                          disabled={busy}
                          label={t('routines.moreActions', { name: titleOf(r) })}
                          items={[
                            ...(r.kind === 'work'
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
      </div>
      <Dialog open={!!history} title={t('routines.history')} onClose={() => setHistory(null)}>
        {history && (
          <>
            <div className="row spread">
              <strong dir="auto">{titleOf(history)}</strong>
              {runButton(history)}
            </div>
            {failedId === history.id && problem}
            {sent === history.id && sentNotice}
            <RunHistory path={`${path}/${history.id}/runs`} userId={userId} />
          </>
        )}
      </Dialog>
      <Dialog
        open={!!hook}
        busy={keyBusy}
        title={t('routines.webhook.address')}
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
            <HookDetails
              path={`${path}/${hook.id}`}
              userId={userId}
              admin={admin}
              onKey={() => void client.invalidateQueries({ queryKey })}
              onBusy={setKeyBusy}
            />
          </>
        )}
      </Dialog>
      <Dialog
        open={editing !== null}
        busy={busy}
        title={t(editing === 'new' ? 'routines.add' : editing?.kind === 'work' ? 'routines.editWork' : 'routines.edit')}
        onClose={close}
      >
        {editing && (
          <Editor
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
            save={(draft) => (editing === 'new' ? change('POST', undefined, draft) : change('PUT', editing.id, draft))}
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
                  <When reminder={scheduleOf(deleting)} timeZone={timeZone} />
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
    </SettingsPage>
  );
}

function Editor({
  reminder,
  start,
  assistantName,
  assistantModel,
  path,
  userId,
  timeZone,
  busy,
  error,
  save: onSave,
  onClose,
}: {
  reminder: Routine | 'new';
  // An idea's values for a new routine.
  start?: RoutineStart;
  assistantName: string;
  // The assistant's own model; null follows the server's default.
  assistantModel: ModelRef | null;
  path: string;
  userId: string;
  timeZone: string;
  busy: boolean;
  error: string | null;
  save: (draft: RoutineInput) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const task = reminder !== 'new' && reminder.kind === 'work' ? reminder : null;
  const [work, setWork] = useState(!!task || !!start?.work);
  const [trigger, setTrigger] = useState<'schedule' | 'manual' | 'webhook'>(
    task?.webhook ? 'webhook' : task && !task.schedule ? 'manual' : 'schedule',
  );
  const manual = trigger !== 'schedule';
  const [onlyWhenNeeded, setOnlyWhenNeeded] = useState(!!(task ? task.onlyWhenNeeded : start?.onlyWhenNeeded));
  const [openWork, setOpenWork] = useState(!!(task ? task.openWork : start?.openWork));
  const openWorkHint = useId();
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
  const scheduled = !work || !manual;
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
      (trigger === (task.webhook ? 'webhook' : task.schedule ? 'schedule' : 'manual') &&
        onlyWhenNeeded === task.onlyWhenNeeded &&
        endAfterReport === task.endAfterReport &&
        openWork === task.openWork &&
        sameModel(model, task.model)));
  const { date, time, repeat } = draft;
  const staysEnded =
    task?.schedule?.done &&
    date === original.date &&
    time === original.time &&
    JSON.stringify(repeat) === JSON.stringify(original.repeat);
  const schedule = { date, time, repeat, version: when?.occurrenceId };
  const windowed = repeat?.kind === 'interval' && repeat.days;
  const repeatProps = {
    repeat: repeat ?? null,
    busy,
    set: (rule: typeof repeat) => setDraft({ ...draft, repeat: rule }),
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
  const ready = Boolean(draft.message.trim() && (!scheduled || (valid && (!repeat || staysEnded || checked))));
  // Which view the dialog shows. A new routine steps through type, what and when, then the summary; an edit opens on
  // the summary, and Change opens one view that Done closes. Only Save on the summary writes.
  const fresh = reminder === 'new';
  const [view, setView] = useState<View>(fresh && !start ? 'type' : 'summary');
  // The summary line whose Change opened the view, or null while stepping through Add.
  const [from, setFrom] = useState<Line | null>(null);
  // The line whose Change button gets focus back on the summary.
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
  const whenReady = !scheduled || (valid && (!repeat || staysEnded || !!checked));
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
    if (work) {
      void onSave({
        kind: 'work',
        name: draft.name,
        message: draft.message,
        version: task?.occurrenceId,
        onlyWhenNeeded,
        endAfterReport: stopsAfterMatch,
        webhook: trigger === 'webhook',
        schedule: scheduled ? { ...schedule, expectedNext } : null,
        ...(openWork !== !!task?.openWork && { openWork }),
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
    go(view === 'type' ? 'what' : view === 'what' ? 'when' : 'summary');
  };
  const stopsAfterMatch = scheduled && !!repeat && onlyWhenNeeded && endAfterReport;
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
                onChange={(event) => setDraft({ ...draft, date: event.target.value })}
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
                onChange={(event) => setDraft({ ...draft, time: event.target.value })}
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
  const whenText = !scheduled ? (
    trigger === 'manual' ? (
      t('routines.steps.manual')
    ) : (
      <span className="tight">
        <span>{t('routines.steps.webhook')}</span>
        <span className="supporting">
          {!task?.webhook
            ? t('routines.summary.webhookNew')
            : callers.length
              ? t('routines.summary.callers', { names: callers.join(', ') })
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
  const lines: { line: Line | null; label: string; value: ReactNode }[] = [
    {
      line: null,
      label: t('routines.summary.type'),
      value: t(work ? 'routines.steps.work' : 'routines.steps.reminder'),
    },
    {
      line: 'message',
      label: t(work ? 'routines.instructions' : 'routines.message'),
      value: (
        <span className="routine-summary-text" dir="auto">
          {draft.message}
        </span>
      ),
    },
    {
      line: 'name',
      label: t('routines.summary.name'),
      value: draft.name?.trim() ? <span dir="auto">{draft.name}</span> : t('routines.summary.noName'),
    },
    {
      line: 'when',
      label: t('routines.summary.when'),
      value: (
        <>
          {whenText}
          {previewState()}
        </>
      ),
    },
    ...(work
      ? [
          {
            line: 'messages' as const,
            label: t('routines.summary.messages'),
            value: t(
              !onlyWhenNeeded
                ? 'routines.summary.everyRun'
                : stopsAfterMatch
                  ? 'routines.summary.untilMatch'
                  : 'routines.summary.whenNeeded',
            ),
          },
          { line: 'model' as const, label: t('routines.model.label'), value: modelText },
          {
            line: 'openWork' as const,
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
        ]
      : []),
  ];
  const leavesAddress = !!task?.webhook && trigger !== 'webhook' && (task.hasKey || task.hasGithub || task.hasStandard);
  const title = {
    type: t('routines.steps.typeTitle', { name: assistantName }),
    what: t(work ? 'routines.steps.whatWork' : 'routines.steps.whatReminder'),
    when: t(work ? 'routines.steps.whenWork' : 'routines.steps.whenReminder'),
    messages: t('routines.steps.messagesTitle'),
    model: t('routines.steps.modelTitle'),
    summary: t(fresh ? 'routines.summary.check' : 'routines.summary.details'),
  }[view];
  const step = STEPS.indexOf(view) + 1;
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
      <h3 className="routine-view-title" ref={heading} tabIndex={-1} id={`${ids}-title`}>
        {title}
      </h3>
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
      {view === 'what' && (
        <>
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
          {work && stepping && onlyWhenNeededBox}
        </>
      )}
      {view === 'when' && (
        <>
          {work && (
            <fieldset className="choice-cards" aria-labelledby={`${ids}-title`} disabled={busy}>
              {(['schedule', 'manual', 'webhook'] as const).map((kind) => (
                <label key={kind} className="choice-card">
                  <input
                    type="radio"
                    name={`${ids}-trigger`}
                    checked={trigger === kind}
                    onChange={() => setTrigger(kind)}
                  />
                  <span className="choice-card-text">
                    <span className="choice-card-title">{t(`routines.steps.${kind}`)}</span>
                    <span className="supporting">{t(`routines.steps.${kind}Hint`)}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {scheduled && scheduleFields}
          {leavesAddress && <Notice tone="warning">{t('routines.summary.leavesAddress')}</Notice>}
        </>
      )}
      {view === 'messages' && (
        <>
          {onlyWhenNeededBox}
          {scheduled && repeat && onlyWhenNeeded && (
            <label className="check">
              <input
                type="checkbox"
                checked={endAfterReport}
                disabled={busy}
                onChange={(e) => setEndAfterReport(e.target.checked)}
              />
              {t('routines.endAfterReport')}
            </label>
          )}
        </>
      )}
      {view === 'model' && (
        <>
          {choices.isPending ? (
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
        </>
      )}
      {view === 'summary' && (
        <>
          <ul className="routine-summary">
            {lines.map(({ line, label, value }) => (
              <li key={label} className="routine-summary-line">
                <div className="routine-summary-item">
                  <span className="label" id={`${ids}-${label}`}>
                    {label}
                  </span>
                  <div className="routine-summary-value">{value}</div>
                </div>
                {line && (
                  <Button
                    ref={(button) => {
                      if (button) changes.current.set(line, button);
                      else changes.current.delete(line);
                    }}
                    variant="tonal"
                    disabled={busy}
                    aria-label={t('routines.summary.change', { line: label })}
                    onClick={() => change(line)}
                  >
                    {t('routines.summary.changeShort')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {work && <p className="supporting">{t('routines.workHint', { name: assistantName })}</p>}
          {leavesAddress && <Notice tone="warning">{t('routines.summary.leavesAddress')}</Notice>}
          {error && <Notice tone="error">{error}</Notice>}
        </>
      )}
      <div className="row spread">
        {from ? (
          <span />
        ) : stepping && view !== 'type' ? (
          <Button disabled={busy} onClick={back}>
            <ChevronLeft size={16} aria-hidden="true" />
            {t('routines.steps.back')}
          </Button>
        ) : fresh && view === 'summary' ? (
          <Button disabled={busy} onClick={back}>
            <ChevronLeft size={16} aria-hidden="true" />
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
