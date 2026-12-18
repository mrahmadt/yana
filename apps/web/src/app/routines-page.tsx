import {
  MESSAGE_MAX,
  type Reminder,
  type ReminderInput,
  ROUTINE_LIMIT,
  type RoutineRun,
  type RoutinesView,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Globe2, History, Pencil, Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useOutletContext, useParams } from 'react-router';
import { ApiError, api, errorText } from '../api';
import { Loading } from '../components/loading';
import { ConfirmDialog, Dialog, RowMenu } from '../components/overlay';
import { Button, Field, Notice, Switch } from '../components/ui';
import { formatDate, formatNumber } from '../i18n/format';
import { useAssistantDetail } from './settings-nav';
import { SettingsPage } from './settings-pages';
import type { ShellContext } from './shell';

export function RoutinesPage() {
  const { assistantId = '' } = useParams();
  const { me } = useOutletContext<ShellContext>();
  return <Routines key={`${me.user.id}:${assistantId}`} userId={me.user.id} assistantId={assistantId} />;
}

const titleOf = (r: Reminder) => r.name || r.message;

// Use UTC only as a formatting frame: 09:00 in the space must still read 09:00 on a device abroad.
function When({ reminder, timeZone, paused }: { reminder: Reminder; timeZone: string; paused?: boolean }) {
  const { t } = useTranslation();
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

function RunHistory({ path, userId }: { path: string; userId: string }) {
  const { t } = useTranslation();
  const history = useQuery({
    queryKey: ['routine-history', userId, path],
    queryFn: () => api<RoutineRun[]>('GET', path),
    networkMode: 'always',
    refetchInterval: 10000,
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
        const late = Date.parse(run.firedAt) >= Date.parse(run.dueAt) + 60_000;
        return (
          <li key={run.id}>
            <div className="stack-8">
              <span>{t('routines.fired', { at: stamp(run.firedAt) })}</span>
              {late && <span className="supporting">{t('routines.due', { at: stamp(run.dueAt) })}</span>}
              <span className="supporting">{run.timeZone}</span>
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

function Routines({ userId, assistantId }: { userId: string; assistantId: string }) {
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
    refetchInterval: (query) => (query.state.data?.routines.some((r) => r.enabled) ? 10_000 : false),
  });
  const [history, setHistory] = useState<Reminder | null>(null);
  const [editing, setEditing] = useState<Reminder | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Reminder | null>(null);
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
  const full = routines.length >= ROUTINE_LIMIT;
  const close = () => {
    setEditing(null);
    setDeleting(null);
    setError(null);
  };

  const change = async (
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    id?: string,
    data?: ReminderInput | { enabled: boolean },
  ) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setFailedId(undefined);
    try {
      const saved = await api<Reminder | undefined>(method, id ? `${path}/${id}` : path, data);
      // Keep the confirmed write even if the following refresh fails.
      await client.cancelQueries({ queryKey });
      client.setQueryData<RoutinesView>(queryKey, (view) => {
        if (!view) return view;
        const rows = view.routines.filter((row) => row.id !== (saved?.id ?? id));
        if (saved) rows.push(saved);
        rows.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
        return { ...view, routines: rows };
      });
      void client.invalidateQueries({ queryKey });
      if (method !== 'PATCH') close();
    } catch (e) {
      setError(errorText(e));
      if (method === 'PATCH') setFailedId(id);
      if (e instanceof ApiError && e.status === 404) void list.refetch();
    } finally {
      setBusy(false);
    }
  };
  const problem = error && <Notice tone="error">{error}</Notice>;
  return (
    <SettingsPage
      group="assistant"
      groupName={assistant.data.name}
      title={t('settings.pages.assistant.routines')}
      action={
        <Button
          variant="primary"
          disabled={full || busy}
          onClick={() => {
            setError(null);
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
          </section>
        ) : (
          <ul className="list routines-list">
            {routines.map((r) => (
              <li key={r.id} id={r.id}>
                <div className="grow stack-8">
                  {r.done ? (
                    <div className="switch-text">
                      <span className="label">{titleOf(r)}</span>
                      <span className="supporting">
                        <When reminder={r} timeZone={timeZone} />
                      </span>
                    </div>
                  ) : (
                    <Switch
                      label={titleOf(r)}
                      checked={r.enabled}
                      busy={busy}
                      description={<When reminder={r} timeZone={timeZone} paused={!r.enabled} />}
                      onChange={(enabled) => void change('PATCH', r.id, { enabled })}
                    />
                  )}
                  {failedId === r.id && problem}
                </div>
                <RowMenu
                  disabled={busy}
                  label={t('routines.moreActions', { name: titleOf(r) })}
                  items={[
                    {
                      label: t('routines.history'),
                      icon: <History size={16} aria-hidden="true" />,
                      onSelect: () => setHistory(r),
                    },
                    {
                      label: t('routines.edit'),
                      icon: <Pencil size={16} aria-hidden="true" />,
                      onSelect: () => {
                        setError(null);
                        setEditing(r);
                      },
                    },
                    {
                      label: t('routines.remove'),
                      icon: <Trash2 size={16} aria-hidden="true" />,
                      danger: true,
                      onSelect: () => {
                        setError(null);
                        setDeleting(r);
                      },
                    },
                  ]}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
      <Dialog open={history !== null} title={t('routines.history')} onClose={() => setHistory(null)}>
        {history && (
          <>
            <strong dir="auto">{titleOf(history)}</strong>
            <RunHistory path={`${path}/${history.id}/runs`} userId={userId} />
          </>
        )}
      </Dialog>
      <Dialog
        open={editing !== null}
        busy={busy}
        title={t(editing === 'new' ? 'routines.add' : 'routines.edit')}
        onClose={close}
      >
        {editing && (
          <Editor
            reminder={editing}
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
        title={t('routines.confirm')}
        body={
          deleting && (
            <>
              <div className="tight">
                <strong dir="auto">{titleOf(deleting)}</strong>
                <span className="supporting">
                  <When reminder={deleting} timeZone={timeZone} />
                </span>
              </div>
              <p>{t('routines.loss')}</p>
              {problem}
            </>
          )
        }
        confirmLabel={t('routines.remove')}
        busy={busy}
        onClose={close}
        onConfirm={() => deleting && void change('DELETE', deleting.id)}
      />
    </SettingsPage>
  );
}

function Editor({
  reminder,
  timeZone,
  busy,
  error,
  save,
  onClose,
}: {
  reminder: Reminder | 'new';
  timeZone: string;
  busy: boolean;
  error: string | null;
  save: (draft: ReminderInput) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<ReminderInput>(() =>
    reminder === 'new'
      ? { message: '', date: '', time: '' }
      : { name: reminder.name, message: reminder.message, date: reminder.date, time: reminder.time },
  );
  const ready = Boolean(draft.message.trim() && draft.date && draft.time);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready && !busy) void save(draft);
  };
  return (
    <form className="stack" onSubmit={submit}>
      <Field label={t('routines.message')}>
        {(props) => (
          <textarea
            {...props}
            className="textarea"
            rows={3}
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
      <div className="stack-8">
        <div className="routine-when">
          <Field label={t('routines.date')}>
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
          <Field label={t('routines.time')}>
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
        </div>
        <Zone timeZone={timeZone} />
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="row spread">
        <Button variant="quiet" disabled={busy} onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant="primary" busy={busy} disabled={!ready}>
          {t(reminder === 'new' ? 'routines.save' : 'common.save')}
        </Button>
      </div>
    </form>
  );
}
