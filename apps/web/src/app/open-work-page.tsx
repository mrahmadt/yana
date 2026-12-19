import type { AssistantView, OpenWorkItem, OpenWorkView } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { ListTodo, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { ApiError, api } from '../api';
import { Loading } from '../components/loading';
import { Disclosure, RowMenu } from '../components/overlay';
import { Button, Notice } from '../components/ui';
import { i18n } from '../i18n';
import { formatDate } from '../i18n/format';
import { SettingsPage } from './settings-pages';

export type OpenWorkChange =
  | { kind: 'status'; item: OpenWorkItem; status: 'open' | 'done' }
  | { kind: 'delete'; item: OpenWorkItem }
  | { kind: 'clear' };

// Sends one change of the page to the server. Returns the line to show when it failed, or null; the page reads the
// list again in every case, so an item that is gone (404) leaves the list with no line.
export async function changeOpenWork(
  assistantId: string,
  change: OpenWorkChange,
  request: typeof api = api,
): Promise<string | null> {
  const path = `/api/assistants/${assistantId}/open-work`;
  try {
    if (change.kind === 'status') await request('PATCH', `${path}/${change.item.id}`, { status: change.status });
    else if (change.kind === 'delete') await request('DELETE', `${path}/${change.item.id}`);
    else await request('DELETE', `${path}?status=done`);
    return null;
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) return null;
    // Opening again past the limit: the server's line ("Open work is full.").
    if (cause instanceof ApiError && cause.status === 409) return cause.message;
    return i18n.t('openWork.changeFailed');
  }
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
    refetchOnWindowFocus: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (assistant.isPending || list.isPending) return <Loading shape="rows" label={t('openWork.loading')} page />;
  if (!assistant.data || !list.data)
    return <Notice tone="error">{(assistant.error ?? list.error)?.message ?? t('common.notFound')}</Notice>;

  const change = async (next: OpenWorkChange) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setError(await changeOpenWork(assistantId, next));
    await list.refetch();
    setBusy(false);
  };

  return (
    <OpenWorkList name={assistant.data.name} items={list.data.items} busy={busy} error={error} onChange={change} />
  );
}

// The page as drawn from its list: open items, then the done ones folded away. Exported for tests.
export function OpenWorkList({
  name,
  items,
  busy = false,
  error = null,
  onChange,
}: {
  name: string;
  items: OpenWorkItem[];
  busy?: boolean;
  error?: string | null;
  onChange: (change: OpenWorkChange) => void;
}) {
  const { t } = useTranslation();
  // The server sends open items oldest first, then done items newest first.
  const open = items.filter((item) => item.status === 'open');
  const done = items.filter((item) => item.status === 'done');
  const row = (item: OpenWorkItem) => (
    <li key={item.id} className={item.status === 'done' ? 'done' : undefined}>
      <div className="grow open-work-item">
        <label className="check">
          <input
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
        {item.doneAt && (
          <p className="supporting open-work-notes">
            {t('openWork.doneOn', {
              date: formatDate(item.doneAt, { weekday: 'short', day: 'numeric', month: 'short' }),
            })}
          </p>
        )}
      </div>
      <RowMenu
        disabled={busy}
        label={t('openWork.moreActions', { title: item.title })}
        items={[
          {
            label: t('common.delete'),
            icon: <Trash2 size={16} aria-hidden="true" />,
            danger: true,
            onSelect: () => onChange({ kind: 'delete', item }),
          },
        ]}
      />
    </li>
  );

  return (
    <SettingsPage group="assistant" groupName={name} title={t('settings.pages.assistant.openWork')}>
      <p className="supporting">
        <Trans i18nKey="openWork.intro" values={{ name }} components={{ name: <bdi /> }} />
      </p>
      {error && <Notice tone="error">{error}</Notice>}
      {open.length === 0 ? (
        <section className="stack-8 centered routines-empty">
          <ListTodo className="routines-empty-icon" size={32} aria-hidden="true" />
          <h2>{t('openWork.empty')}</h2>
          <p className="supporting">
            <Trans i18nKey="openWork.emptyText" values={{ name }} components={{ name: <bdi /> }} />
          </p>
        </section>
      ) : (
        <section className="stack-8" aria-labelledby="open-work-open">
          <h2 id="open-work-open">{t('openWork.open', { count: open.length })}</h2>
          <ul className="list open-work-list">{open.map(row)}</ul>
        </section>
      )}
      {done.length > 0 && (
        <Disclosure label={t('openWork.done', { count: done.length })}>
          <ul className="list open-work-list">{done.map(row)}</ul>
          <div className="row">
            <Button variant="danger-outline" disabled={busy} onClick={() => onChange({ kind: 'clear' })}>
              <Trash2 size={16} aria-hidden="true" />
              {t('openWork.clearDone')}
            </Button>
          </div>
          <p className="supporting">{t('openWork.doneLeave')}</p>
        </Disclosure>
      )}
    </SettingsPage>
  );
}
