import type { AssistantView, OpenWorkItem, OpenWorkView } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { Bell, CalendarCheck, CalendarDays, ListTodo, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { ApiError, api } from '../api';
import { Loading } from '../components/loading';
import { Disclosure, RowMenu } from '../components/overlay';
import { PageHead } from '../components/page-head';
import { LoadProblem } from '../components/page-state';
import { Button, Notice } from '../components/ui';
import { i18n } from '../i18n';
import { formatDate } from '../i18n/format';
import { When } from './routines-page';

export type OpenWorkChange =
  | { kind: 'status'; item: OpenWorkItem; status: 'open' | 'done' }
  | { kind: 'delete'; item: OpenWorkItem }
  | { kind: 'clear' };

// Sends one change of the page to the server. `ok` when it went through; otherwise the line to show, or none for an
// item that is gone (404): the list read again shows that.
export async function changeOpenWork(
  assistantId: string,
  change: OpenWorkChange,
  request: typeof api = api,
): Promise<{ ok: boolean; line: string | null }> {
  const path = `/api/assistants/${assistantId}/open-work`;
  try {
    if (change.kind === 'status') await request('PATCH', `${path}/${change.item.id}`, { status: change.status });
    else if (change.kind === 'delete') await request('DELETE', `${path}/${change.item.id}`);
    else await request('DELETE', `${path}?status=done`);
    return { ok: true, line: null };
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) return { ok: false, line: null };
    // Opening again past the limit: the server's line ("Open work is full.").
    if (cause instanceof ApiError && cause.status === 409) return { ok: false, line: cause.message };
    return { ok: false, line: i18n.t('openWork.changeFailed') };
  }
}

// The page's changes, one at a time: each is sent, then the list is read again, whatever the answer. A change asked for
// while another runs does nothing (null). `reread` says whether the list could be read.
export function openWorkChanger(assistantId: string, request: typeof api, reread: () => Promise<boolean>) {
  let running = false;
  return async (change: OpenWorkChange) => {
    if (running) return null;
    running = true;
    try {
      const sent = await changeOpenWork(assistantId, change, request);
      return { ...sent, readOk: await reread() };
    } finally {
      running = false;
    }
  };
}

const day = (iso: string) => formatDate(iso, { weekday: 'short', day: 'numeric', month: 'short' });

const keyOf = (change: OpenWorkChange) => (change.kind === 'clear' ? 'clear' : change.item.id);

// Where focus goes once the list is read again: the changed row (or Clear done) when the change failed; else the next
// row of its group, the previous one, the group's heading or Done row, the page's heading. Exported for tests.
export function focusAfter(items: OpenWorkItem[], change: OpenWorkChange, ok: boolean, readOk = true): string[] {
  // The list could not be read again: Try again, which also brings its line into view.
  if (!readOk) return ['#open-work-retry', '.page h1'];
  const status = change.kind === 'clear' ? 'done' : change.item.status;
  const group = items.filter((item) => item.status === status);
  const at = group.findIndex((item) => change.kind !== 'clear' && item.id === change.item.id);
  const near = ok ? [group[at + 1], group[at - 1]] : [];
  const own = ok ? [] : [change.kind === 'clear' ? '#open-work-clear' : `#open-work-check-${change.item.id}`];
  return [
    ...own,
    ...near.flatMap((item) => (at >= 0 && item ? [`#open-work-check-${item.id}`] : [])),
    status === 'open' ? '#open-work-open' : '#open-work-done button',
    '.page h1',
  ];
}

// What an assistant owes the person: a promise for later, or work that goes on after a reply. In every memory mode.
export function OpenWorkPage() {
  const { t } = useTranslation();
  const { assistantId = '' } = useParams();
  const assistant = useQuery({
    queryKey: ['assistant', assistantId],
    queryFn: () => api<AssistantView>('GET', `/api/assistants/${assistantId}`),
  });
  const list = useQuery({
    queryKey: ['open-work', assistantId],
    queryFn: () => api<OpenWorkView>('GET', `/api/assistants/${assistantId}/open-work`),
    // Read when the page opens; a change the assistant makes meanwhile shows on the next visit.
    refetchOnMount: 'always',
    // Offline, the read fails at once instead of waiting for the connection, as on Routines and Usage.
    networkMode: 'always',
    refetchOnWindowFocus: false,
  });
  const reread = useRef(list.refetch);
  reread.current = list.refetch;
  const changer = useMemo(
    () => openWorkChanger(assistantId, api, async () => (await reread.current()).isSuccess),
    [assistantId],
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ key: string; line: string } | null>(null);
  const [said, setSaid] = useState('');
  const [focus, setFocus] = useState<string[] | null>(null);
  useEffect(() => {
    if (!focus) return;
    const target = focus.map((selector) => document.querySelector<HTMLElement>(selector)).find(Boolean);
    if (target && !target.matches('input, button')) target.tabIndex = -1;
    target?.focus();
    setFocus(null);
  }, [focus]);

  if (assistant.isPending || list.isPending) return <Loading shape="rows" label={t('openWork.loading')} page />;
  if (!assistant.data)
    return (
      <LoadProblem
        error={assistant.error}
        gone={t('pages.assistantGone')}
        whole
        busy={assistant.isFetching}
        onRetry={() => void assistant.refetch()}
      />
    );

  const change = async (next: OpenWorkChange) => {
    const before = list.data?.items ?? [];
    setBusy(true);
    setFailed(null);
    setSaid('');
    const result = await changer(next);
    if (!result) return;
    const after = outcomeOf(before, next, result);
    setFailed(after.failed);
    setSaid(after.said);
    setFocus(after.focus);
    setBusy(false);
  };

  return (
    <>
      <OpenWorkList
        name={assistant.data.name}
        items={list.data?.items ?? []}
        timeZone={list.data?.timeZone}
        busy={busy}
        failed={failed}
        readFailed={list.isError}
        onRetry={() => void list.refetch()}
        onChange={(next) => void change(next)}
      />
      <p role="status" className="visually-hidden">
        {said}
      </p>
    </>
  );
}

const announceKey = (change: OpenWorkChange) =>
  change.kind === 'status'
    ? change.status === 'done'
      ? 'done'
      : 'opened'
    : change.kind === 'delete'
      ? 'deleted'
      : 'cleared';

// What the page shows once a change is answered and the list read again: the failed line by its row, the words for a
// screen reader, and where focus goes. Exported for tests.
export function outcomeOf(
  before: OpenWorkItem[],
  change: OpenWorkChange,
  result: { ok: boolean; line: string | null; readOk?: boolean },
) {
  const readOk = result.readOk ?? true;
  return {
    failed: result.line ? { key: keyOf(change), line: result.line } : null,
    // A change whose list could not be read again is not announced: the page still shows the list before it.
    said:
      result.ok && readOk
        ? i18n.t(`openWork.announce.${announceKey(change)}`, {
            title: change.kind === 'clear' ? '' : change.item.title,
          })
        : '',
    focus: focusAfter(before, change, result.ok, readOk),
  };
}
// The page as drawn from its list: open items, then the done ones folded away. Exported for tests.
export function OpenWorkList({
  name,
  items,
  timeZone = 'UTC',
  busy = false,
  failed = null,
  readFailed = false,
  onRetry,
  onChange,
}: {
  name: string;
  items: OpenWorkItem[];
  // The space's, in which reminders are read.
  timeZone?: string;
  busy?: boolean;
  // The line of the change that failed, drawn by its row (or by Clear done).
  failed?: { key: string; line: string } | null;
  readFailed?: boolean;
  onRetry?: () => void;
  onChange: (change: OpenWorkChange) => void;
}) {
  const { t } = useTranslation();
  // The server sends open items oldest first, then done items newest first.
  const open = items.filter((item) => item.status === 'open');
  const done = items.filter((item) => item.status === 'done');
  const failedLine = (key: string, className = 'field-error') =>
    failed?.key === key && (
      <p className={className} role="alert">
        {failed.line}
      </p>
    );
  const row = (item: OpenWorkItem) => (
    <li key={item.id} className={item.status === 'done' ? 'done' : undefined}>
      <div className="grow open-work-item">
        <label className="check">
          <input
            id={`open-work-check-${item.id}`}
            type="checkbox"
            checked={item.status === 'done'}
            disabled={busy}
            onChange={(event) => onChange({ kind: 'status', item, status: event.target.checked ? 'done' : 'open' })}
          />
          <span className="open-work-title" dir="auto">
            {item.title}
          </span>
        </label>
        {item.notes && (
          <p className="supporting open-work-notes" dir="auto">
            {item.notes}
          </p>
        )}
        <p className="supporting open-work-notes open-work-meta">
          {item.doneAt ? (
            <span>
              <CalendarCheck className="open-work-icon" size={14} aria-hidden="true" />
              <span>{t('openWork.doneOn', { date: day(item.doneAt) })}</span>
            </span>
          ) : (
            <span>
              <CalendarDays className="open-work-icon" size={14} aria-hidden="true" />
              <span>{t('openWork.addedOn', { date: day(item.createdAt) })}</span>
            </span>
          )}
          {item.reminder && (
            <span>
              <Bell className="open-work-icon" size={14} aria-hidden="true" />
              <span>
                <Trans
                  i18nKey="openWork.reminder"
                  components={{
                    when: <When reminder={item.reminder} timeZone={timeZone} paused={!item.reminder.enabled} />,
                  }}
                />
              </span>
            </span>
          )}
        </p>
        {failedLine(item.id, 'field-error open-work-notes')}
      </div>
      <RowMenu
        disabled={busy}
        label={t('openWork.moreActions', { title: item.title })}
        items={[
          {
            label: t('common.delete'),
            icon: <Trash2 size={16} aria-hidden="true" />,
            danger: true,
            atOnce: true,
            onSelect: () => onChange({ kind: 'delete', item }),
          },
        ]}
      />
    </li>
  );

  return (
    <div className="page stack-24">
      <PageHead
        title={t('settings.pages.assistant.openWork')}
        intro={<Trans i18nKey="openWork.intro" values={{ name }} components={{ name: <bdi /> }} />}
      />
      {readFailed && (
        <Notice tone="error">
          {t('openWork.readFailed')}
          <div>
            <Button id="open-work-retry" onClick={onRetry}>
              {t('chat.tryAgain')}
            </Button>
          </div>
        </Notice>
      )}
      {open.length === 0 ? (
        // With the list unread, nothing is known to be open or not.
        !readFailed && (
          <section className="stack-8 centered routines-empty">
            <ListTodo className="routines-empty-icon" size={32} aria-hidden="true" />
            <h2 id="open-work-open">{t('openWork.empty')}</h2>
            <p className="supporting">
              <Trans i18nKey="openWork.emptyText" values={{ name }} components={{ name: <bdi /> }} />
            </p>
          </section>
        )
      ) : (
        <section className="card open-work-group" aria-labelledby="open-work-open">
          <h2 id="open-work-open" className="open-work-head">
            {t('openWork.open', { count: open.length })}
          </h2>
          <ul className="list open-work-list">{open.map(row)}</ul>
        </section>
      )}
      {done.length > 0 && (
        <div className="stack-8">
          <div id="open-work-done" className="card open-work-group">
            <Disclosure
              label={t('openWork.done', { count: done.length })}
              action={(open) =>
                open && (
                  <>
                    <Button
                      id="open-work-clear"
                      variant="danger-outline"
                      disabled={busy}
                      onClick={() => onChange({ kind: 'clear' })}
                    >
                      <Trash2 size={16} aria-hidden="true" />
                      {t('openWork.clearDone')}
                    </Button>
                    {failedLine('clear')}
                  </>
                )
              }
            >
              <ul className="list open-work-list">{done.map(row)}</ul>
            </Disclosure>
          </div>
          <p className="supporting">{t('openWork.doneLeave')}</p>
        </div>
      )}
    </div>
  );
}
