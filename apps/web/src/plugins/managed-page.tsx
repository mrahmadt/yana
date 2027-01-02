import type { ManagedChange, ManagedInstallation } from '@app/contracts';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useOutletContext, useParams } from 'react-router';
import { api, errorText } from '../api';
import type { ShellContext } from '../app/shell';
import { Dialog } from '../components/overlay';
import { PageHead } from '../components/page-head';
import { LoadProblem } from '../components/page-state';
import { Button, Notice } from '../components/ui';
import { PluginInfo } from './catalog-page';
import { ManagedConfiguration } from './configuration';
import { useManaged, usePlugins } from './data';
import { type Action, type ManagedPreview, managedActions, managedStatus, sameCredentialBinding } from './managed';
import { ManagedAccounts } from './managed-accounts';
import { ManagedKey } from './managed-key';
import { ManagedSkills } from './managed-skills';
import { ManagedUpgrade } from './managed-upgrade';
import { BackToPlugins, PluginIcon, TierBadge } from './parts';

const path = '/api/plugins/managed';
type Prompt = {
  plugin: string;
  action: Exclude<Action, 'pause' | 'enable' | 'retry'>;
  id: string | undefined;
  revision: number | undefined;
  image: string | undefined;
  preview?: ManagedPreview;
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
  const row = overview.data?.installations.find((item) => item.plugin === pluginId);
  const { refetch } = plugins;
  // Discovery and release changes finish after the lifecycle request returns.
  useEffect(() => {
    if (row?.policy?.access === 'installation') void refetch();
  }, [row, refetch]);
  if (!space || overview.isPending) return null;
  const base = `/s/${space.id}/plugins`;
  const back = <BackToPlugins base={base} />;
  const entry = overview.data?.catalog.find((item) => item.id === pluginId);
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
  const installation = row?.policy?.access === 'installation';
  const plugin = plugins.data?.find((item) => item.id === row?.id);
  const active = plugin?.installation;
  const replacing = !!(
    row &&
    active?.available &&
    active.image !== row.image &&
    entry?.image === row.image &&
    entry.policy &&
    sameCredentialBinding(active.policy, entry.policy)
  );
  const unavailable = !!entry?.hostServices?.required?.length;
  const current = { id: row?.id, revision: row?.revision, image: entry?.image, plugin: pluginId };
  const review = (action: Action) => action === 'install' || action === 'reinstall' || action === 'upgrade';
  const confirm = async (action: Prompt['action']) => {
    setError('');
    if (!review(action) || !entry || (!entry.companion && !(action === 'upgrade' && entry.access === 'installation')))
      return setPrompt({ ...current, action });
    setBusy(action);
    try {
      const preview = await api<ManagedPreview>('POST', `${path}/preview`, {
        plugin: entry.id,
        image: entry.image,
      });
      setPrompt({ ...current, action, preview });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };
  // Never apply a confirmation to a different installation, revision or release after a refresh.
  const stale =
    prompt &&
    (prompt.plugin !== pluginId ||
      prompt.id !== row?.id ||
      (review(prompt.action) && (unavailable || !!entry?.companion !== !!prompt.preview?.policy.companion)) ||
      prompt.revision !== row?.revision ||
      prompt.image !== entry?.image ||
      !(actions.includes(prompt.action) || (prompt.action === 'erase' && actions.includes('remove'))));
  const run = async (action: Action) => {
    if (busy || stale) return;
    setBusy(action);
    setError('');
    const reviewed = prompt?.preview?.policy.companion ? prompt.preview.skills : undefined;
    try {
      if (action === 'install' || action === 'reinstall') {
        if (!entry) return;
        await api<ManagedInstallation>('POST', path, { plugin: entry.id, image: entry.image, reviewed });
      } else {
        if (!row) return;
        const revision = row.revision;
        let change: ManagedChange;
        switch (action) {
          case 'upgrade':
            if (!entry) return;
            change = { action, revision, image: entry.image, reviewed };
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
        disabled={
          !!busy ||
          overview.isError ||
          (unavailable && review(action)) ||
          (installation && action === 'upgrade' && !plugins.data)
        }
        onClick={() => (immediate ? void run(action) : void confirm(action))}
      >
        {t(`plugins.managed.${action}`)}
      </Button>
    );
  };
  const rows = actions.filter(
    (action) => action === 'upgrade' || action === 'remove' || action === 'erase' || action === 'reset',
  );
  const header = actions.filter((action) => !rows.some((item) => item === action));
  const dialog = prompt && (
    <Dialog open busy={!!busy} onClose={() => setPrompt(null)} title={t(`plugins.managed.${prompt.action}`)}>
      <div className="stack">
        <p>
          <bdi>{name}</bdi>
        </p>
        {stale ? (
          <Notice tone="warning">{t('plugins.managed.changed')}</Notice>
        ) : (
          <>
            <p>
              {(review(prompt.action) ? entry?.access === 'installation' : installation)
                ? t(`plugins.managed.installation.${prompt.action}`, { version: entry?.version ?? '' })
                : t(`plugins.managed.confirm.${prompt.action}`, { version: entry?.version ?? '' })}
            </p>
            {installation && !review(prompt.action) && row?.keyState && row.keyState !== 'missing' && (
              <Notice tone="warning">{t('plugins.managed.deleteKey')}</Notice>
            )}
            {review(prompt.action) && entry?.access === 'installation' && (
              <>
                <p>{t('plugins.managed.noLogin')}</p>
                {prompt.action === 'upgrade' && prompt.preview && row && (
                  <ManagedUpgrade plugin={plugin} row={row} preview={prompt.preview} />
                )}
                {entry.settings && prompt.action !== 'upgrade' && (
                  <p>{t(prompt.action === 'reinstall' ? 'plugins.managed.reenter' : 'plugins.managed.afterInstall')}</p>
                )}
                <ManagedKey settings={prompt.preview?.policy.settings ?? entry.settings} name={name} />
                {prompt.preview && <ManagedSkills {...prompt.preview} />}
              </>
            )}
          </>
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
  );
  const problems = (
    <>
      {overview.isError && (
        <LoadProblem
          error={overview.error}
          title={t('plugins.loadFailed')}
          busy={overview.isFetching}
          onRetry={() => void overview.refetch()}
        />
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {unavailable && actions.some(review) && <Notice tone="warning">{t('plugins.managed.unavailable')}</Notice>}
    </>
  );
  // Not installed: what it is and does, with Install.
  if (entry && !row)
    return (
      <>
        <PluginInfo entry={entry} back={back} base={base} button={actions.map(button)} notices={problems}>
          {entry.access === 'installation' ? (
            <>
              <p>{t('plugins.managed.local')}</p>
              <p>{t('plugins.managed.noLogin')}</p>
            </>
          ) : (
            <p>{t('plugins.info.accountLater')}</p>
          )}
        </PluginInfo>
        {dialog}
      </>
    );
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
            {row && t(`plugins.managed.status.${managedStatus(row)}`)}
          </span>
        }
        action={<div className="row">{header.map(button)}</div>}
      />
      {problems}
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
      <ManagedConfiguration row={row} name={name} scope="installation" />
      {row && installation && row.desired !== 'retain' && row.desired !== 'delete' && (
        <ManagedKey
          key={`${row.id}:${row.revision}:${row.credentialRevision}`}
          settings={row.policy?.settings}
          name={plugin?.name ?? name}
          edit={{
            row,
            replacing,
            publisher:
              entry?.image === (active?.image ?? row.image)
                ? entry.publisher
                : ((active?.image ?? row.image).split('@')[0] ?? row.plugin),
            refresh: overview.refetch,
          }}
        />
      )}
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
              plugin={plugin}
              space={space}
            />
          )
        ))}
      {rows.length > 0 && (
        <ul className="card list package-list">
          {rows.map((action) => (
            <li key={action}>
              <div className="tight grow">
                <span className="label">
                  {installation && action === 'reset'
                    ? t('plugins.managed.resetTitle')
                    : t(`plugins.managed.heading.${action}`)}
                </span>
                <span className="supporting">
                  {action === 'upgrade'
                    ? t('plugins.managed.available', { version: entry?.version ?? '' })
                    : installation && action === 'reset'
                      ? t('plugins.managed.resetHint')
                      : t(`plugins.managed.hint.${action}`)}
                </span>
              </div>
              {button(action)}
            </li>
          ))}
        </ul>
      )}
      {dialog}
    </div>
  );
}
