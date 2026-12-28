import type { ManagedChange, ManagedInstallation } from '@app/contracts';
import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router';
import { api, errorText } from '../api';
import type { ShellContext } from '../app/shell';
import { Dialog } from '../components/overlay';
import { PageHead } from '../components/page-head';
import { LoadProblem } from '../components/page-state';
import { Button, Notice } from '../components/ui';
import { useManaged, usePlugins } from './data';
import { type Action, managedActions, managedStatus } from './managed';
import { ManagedAccounts } from './managed-accounts';
import { PluginIcon, TierBadge } from './parts';

const path = '/api/plugins/managed';
type Prompt = {
  action: Exclude<Action, 'pause' | 'enable' | 'retry'>;
  id: string | undefined;
  revision: number | undefined;
  image: string | undefined;
};

export function ManagedPage() {
  const { t } = useTranslation();
  const { pluginId } = useParams();
  const { space } = useOutletContext<ShellContext>();
  const overview = useManaged();
  const plugins = usePlugins();
  const navigate = useNavigate();
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState('');
  if (!space || overview.isPending) return null;
  const base = `/s/${space.id}/plugins`;
  const back = (
    <Link className="icon-button" to={base} aria-label={t('plugins.back')}>
      <ArrowLeft size={18} className="flip-rtl" aria-hidden="true" />
    </Link>
  );
  const entry = overview.data?.catalog.find((item) => item.id === pluginId);
  const row = overview.data?.installations.find((item) => item.plugin === pluginId);
  if (!pluginId || (!entry && !row))
    return (
      <div className="page stack">
        {back}
        <LoadProblem
          title={t('plugins.loadFailed')}
          gone={t('plugins.notFound')}
          error={overview.error}
          busy={overview.isFetching}
          onRetry={() => void overview.refetch()}
        />
      </div>
    );
  const name = entry?.name ?? pluginId;
  const actions = managedActions(row, entry?.image);
  const current = { id: row?.id, revision: row?.revision, image: entry?.image };
  // Never apply a confirmation to a different installation, revision or release after a refresh.
  const stale =
    prompt &&
    (prompt.id !== row?.id ||
      prompt.revision !== row?.revision ||
      prompt.image !== entry?.image ||
      !(actions.includes(prompt.action) || (prompt.action === 'erase' && actions.includes('remove'))));
  const run = async (action: Action) => {
    if (busy || stale) return;
    setBusy(action);
    setError('');
    try {
      if (action === 'install' || action === 'reinstall') {
        if (!entry) return;
        await api<ManagedInstallation>('POST', path, { plugin: entry.id, image: entry.image });
      } else {
        if (!row) return;
        const revision = row.revision;
        let change: ManagedChange;
        switch (action) {
          case 'upgrade':
            if (!entry) return;
            change = { action, revision, image: entry.image };
            break;
          case 'reset':
            change = { action, revision, confirmDeleteData: true };
            break;
          case 'remove':
          case 'erase':
            change = { action: 'remove', revision, deleteData: action === 'erase' };
            break;
          default:
            change = { action, revision };
        }
        await api('POST', `${path}/${row.id}`, change);
      }
      if (action === 'remove' || action === 'erase') navigate(base, { replace: true });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPrompt(null);
      await overview.refetch();
      if (action === 'erase' || action === 'reset' || action === 'reinstall') await plugins.refetch();
      setBusy(null);
    }
  };
  const button = (action: Action) => {
    const danger = action === 'remove' || action === 'erase' || action === 'reset';
    const immediate = action === 'pause' || action === 'enable' || action === 'retry';
    return (
      <Button
        key={action}
        variant={
          danger
            ? 'danger-outline'
            : action === 'pause' || (action === 'upgrade' && row?.state !== 'attention')
              ? 'secondary'
              : 'primary'
        }
        busy={busy === action}
        disabled={!!busy || overview.isError}
        onClick={() => (immediate ? void run(action) : setPrompt({ ...current, action }))}
      >
        {t(`plugins.managed.${action}`)}
      </Button>
    );
  };
  const rows = actions.filter(
    (action) => action === 'upgrade' || action === 'remove' || action === 'erase' || action === 'reset',
  );
  const header = actions.filter((action) => !rows.some((item) => item === action));
  return (
    <div className="page stack-24">
      <PageHead
        back={
          <>
            {back}
            <PluginIcon plugin={entry ?? { id: pluginId, name }} />
          </>
        }
        title={<bdi>{name}</bdi>}
        intro={
          <span className="row" role="status">
            {row ? t(`plugins.managed.status.${managedStatus(row)}`) : t('plugins.managed.local')}
          </span>
        }
        action={<div className="row">{header.map(button)}</div>}
      />
      {overview.isError && (
        <LoadProblem
          error={overview.error}
          title={t('plugins.loadFailed')}
          busy={overview.isFetching}
          onRetry={() => void overview.refetch()}
        />
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {entry && (
        <div className="stack-8">
          <p dir="auto">{entry.summary}</p>
          <div className="row">
            <TierBadge tier={entry.tier} />
            <bdi>{entry.publisher}</bdi>
          </div>
        </div>
      )}
      {!overview.data?.configured ? (
        <Notice tone="warning">{t('plugins.managed.restricted')}</Notice>
      ) : (
        !entry && <Notice tone="warning">{t('plugins.managed.unlisted')}</Notice>
      )}
      {row?.state === 'attention' && (
        <Notice tone="warning">
          {t(actions.includes('upgrade') ? 'plugins.managed.fixed' : 'plugins.managed.stopped')}
        </Notice>
      )}
      {row?.state === 'paused' && <p>{t('plugins.managed.paused')}</p>}
      {row &&
        (plugins.isError ? (
          <LoadProblem error={plugins.error} busy={plugins.isFetching} onRetry={() => void plugins.refetch()} />
        ) : (
          plugins.data && (
            <ManagedAccounts
              key={`${row.id}:${row.revision}`}
              row={row}
              running={row.state === 'running' && !!overview.data?.configured}
              name={name}
              plugin={plugins.data.find((item) => item.id === row.id)}
              space={space}
            />
          )
        ))}
      {rows.length > 0 && (
        <ul className="card list package-list">
          {rows.map((action) => (
            <li key={action}>
              <div className="tight grow">
                <span className="label">{t(`plugins.managed.heading.${action}`)}</span>
                <span className="supporting">
                  {action === 'upgrade'
                    ? t('plugins.managed.available', { version: entry?.version ?? '' })
                    : t(`plugins.managed.hint.${action}`)}
                </span>
              </div>
              {button(action)}
            </li>
          ))}
        </ul>
      )}
      {prompt && (
        <Dialog open busy={!!busy} onClose={() => setPrompt(null)} title={t(`plugins.managed.${prompt.action}`)}>
          <div className="stack">
            <p>
              <bdi>{name}</bdi>
            </p>
            {stale ? (
              <Notice tone="warning">{t('plugins.managed.changed')}</Notice>
            ) : (
              <p>{t(`plugins.managed.confirm.${prompt.action}`, { version: entry?.version ?? '' })}</p>
            )}
            <div className="row">
              {!stale && (
                <Button
                  variant={
                    prompt.action === 'reset' || prompt.action === 'erase'
                      ? 'danger'
                      : prompt.action === 'remove'
                        ? 'secondary'
                        : 'primary'
                  }
                  busy={!!busy}
                  onClick={() => void run(prompt.action)}
                >
                  {prompt.action === 'remove'
                    ? t('plugins.managed.keep')
                    : prompt.action === 'reset'
                      ? t('plugins.managed.resetConfirm')
                      : prompt.action === 'erase'
                        ? t('plugins.managed.eraseConfirm')
                        : t(`plugins.managed.${prompt.action}`)}
                </Button>
              )}
              {!stale && prompt.action === 'remove' && (
                <Button
                  variant="danger-outline"
                  disabled={!!busy}
                  onClick={() => setPrompt({ ...prompt, action: 'erase' })}
                >
                  {t('plugins.managed.erase')}
                </Button>
              )}
              <Button variant="quiet" disabled={!!busy} onClick={() => setPrompt(null)}>
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
