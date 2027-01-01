import type { BackupsView, UpdateRun, UpdatesView } from '@app/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, errorText } from '../api';
import { copyText } from '../chat/clipboard';
import { Markdown } from '../chat/markdown';
import { Loading, Waiting } from '../components/loading';
import { ConfirmDialog } from '../components/overlay';
import { LoadProblem } from '../components/page-state';
import { Button, Notice } from '../components/ui';
import { formatDate } from '../i18n/format';
import { backupTime } from './backups-page';
import { cornerCard } from './corner-card';
import { UPDATES_ATTENTION } from './data';
import { securityNotice } from './security-notice';
import { SettingsPage } from './settings-pages';
import { follow, isOpen, started } from './updates-follow';

const API = '/api/settings/updates';
const KEY = ['settings', 'updates'];
const FOLLOW_MS = 2000;

// The update as a command on the server machine, when the Install button cannot do it.
function CommandSection({ install }: { install: Exclude<UpdatesView['install'], 'button'> }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<boolean | null>(null);
  const source = install === 'source';
  const command = source ? 'git pull && ./install.sh' : './install.sh update';
  return (
    <section className="stack-8">
      <h2>{t('settings.updates.install.title')}</h2>
      {install === 'computers' && <p>{t('settings.updates.install.computers')}</p>}
      <p>{t('settings.updates.install.run')}</p>
      <p className="command-box" dir="ltr">
        {command}
      </p>
      <div className="row">
        <Button onClick={async () => setCopied(await copyText(command))}>
          <Copy size={16} aria-hidden="true" />
          {t('settings.updates.install.copy')}
        </Button>
        <span className="supporting" role="status">
          {copied === true && t('settings.updates.install.copied')}
          {copied === false && t('settings.updates.install.copyFailed')}
        </span>
      </div>
      <p className="supporting">{t(source ? 'settings.updates.install.source' : 'settings.updates.install.back')}</p>
    </section>
  );
}

// How the last update ended, or that it waits for somebody at the server machine.
function LastRun({ run, busy, onClose }: { run: UpdateRun; busy: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  if (run.state !== 'ended' && run.state !== 'stopped') return null;
  const { version } = run;
  const result = run.state === 'ended' ? run.result : 'stopped';
  if (result === 'updated')
    return (
      <Notice tone="success">
        <p className="label">{t('settings.updates.run.updated', { version })}</p>
        <div>
          <Button onClick={onClose} busy={busy}>
            {t('common.close')}
          </Button>
        </div>
      </Notice>
    );
  // This message stays until somebody goes on with the update.
  const open = result === 'failed' || result === 'stopped';
  return (
    <Notice tone="error">
      <p className="label">{t('settings.updates.run.notInstalled', { version })}</p>
      <p>{t(`settings.updates.run.${open ? 'open' : result}`)}</p>
      {!open && (
        <div>
          <Button onClick={onClose} busy={busy}>
            {t('common.close')}
          </Button>
        </div>
      )}
    </Notice>
  );
}

// What the update does, before it starts.
function InstallDialog({
  version,
  computers,
  busy,
  onClose,
  onConfirm,
}: {
  version: string;
  computers: boolean;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const backups = useQuery({
    queryKey: ['settings', 'backups'],
    queryFn: () => api<BackupsView>('GET', '/api/settings/backups'),
  }).data;
  const last = backups?.backups.find((backup) => !backup.beforeRestore);
  return (
    <ConfirmDialog
      open
      variant="primary"
      title={t('settings.updates.install.ask', { version })}
      body={
        <>
          <p>{t('settings.updates.install.back')}</p>
          {computers && <p>{t('settings.updates.computers')}</p>}
          <p>{t('settings.updates.install.noBackup')}</p>
          {backups && (
            <p className="supporting">
              {last ? t('settings.backups.last', { time: backupTime(last.createdAt) }) : t('settings.backups.noneGood')}
            </p>
          )}
          {backups && !last && (
            <div className="row">
              <Link className="button secondary" to="/settings/server/backups">
                {t('settings.updates.install.backUpFirst')}
              </Link>
            </div>
          )}
        </>
      }
      confirmLabel={t('settings.updates.install.button')}
      busy={busy}
      onClose={onClose}
      onConfirm={onConfirm}
    />
  );
}

export function UpdatesPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  // The version whose update this page follows, also while Yana does not answer.
  const [following, setFollowing] = useState<string | null>(null);
  const [wasOff, setWasOff] = useState(false);
  const query = useQuery({
    queryKey: KEY,
    queryFn: () => api<UpdatesView>('GET', API),
    refetchInterval: following ? FOLLOW_MS : false,
  });
  const check = useMutation({
    mutationFn: () => api<UpdatesView>('POST', `${API}/check`),
    onSuccess: (view) => {
      client.setQueryData(KEY, view);
      void client.invalidateQueries({ queryKey: securityNotice });
    },
  });
  const later = useMutation({
    mutationFn: () => api('POST', `${API}/later`),
    onSuccess: () => client.invalidateQueries({ queryKey: KEY }),
  });
  const install = useMutation({
    mutationFn: (version: string) => api('POST', `${API}/install`, { version }),
    onSuccess: (_, version) => {
      client.setQueryData<UpdatesView>(KEY, (view) => started(view, version));
      setWasOff(false);
      setFollowing(version);
    },
    onSettled: () => setAsking(false),
  });
  const close = useMutation({
    mutationFn: () => api('DELETE', `${API}/run`),
    onSettled: () => client.invalidateQueries({ queryKey: KEY }),
  });
  const view = query.data;
  const run = view?.run ?? null;
  useEffect(() => {
    const next = follow(following, run);
    setFollowing(next.following);
    if (next.reload) window.location.reload();
  }, [run, following]);
  useEffect(() => {
    if (query.isError) setWasOff(true);
  }, [query.isError]);
  // The mark in the menus and the corner card follow what this page shows.
  const attention = view && view.newer !== null && view.remindAt === null;
  useEffect(() => {
    if (attention === undefined) return;
    client.setQueryData(UPDATES_ATTENTION, { attention });
    void client.invalidateQueries({ queryKey: cornerCard });
  }, [client, attention]);
  const page = {
    group: 'server' as const,
    groupName: t('settings.groups.server'),
    title: t('settings.pages.server.updates'),
  };
  if (!view)
    return (
      <SettingsPage {...page}>
        {query.error ? (
          <LoadProblem
            error={query.error}
            title={t('settings.updates.loadFailed')}
            busy={query.isFetching}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <Loading label={t('settings.updates.loading')} page />
        )}
      </SettingsPage>
    );
  const { newer } = view;
  const error = check.error ?? later.error ?? install.error ?? close.error;
  return (
    <SettingsPage
      {...page}
      intro={t('settings.updates.installed', { version: view.version })}
      action={
        !view.off &&
        !following && (
          <Button busy={check.isPending} onClick={() => check.mutate()}>
            {t('settings.updates.check')}
          </Button>
        )
      }
    >
      {error && <Notice tone="error">{errorText(error)}</Notice>}
      {following && (
        <section className="card stack-8" aria-live="polite">
          <h2>{t('settings.updates.run.title', { version: following })}</h2>
          <Waiting label={t(`settings.updates.run.${query.isError ? 'off' : wasOff ? 'finishing' : 'working'}`)} />
          <p className="supporting">{t('settings.updates.run.leave')}</p>
        </section>
      )}
      {run && !following && <LastRun run={run} busy={close.isPending} onClose={() => close.mutate()} />}
      {view.off && (
        <Notice>
          <p>{t('settings.updates.off')}</p>
        </Notice>
      )}
      {!view.off && view.failed && (
        <Notice tone="warning">
          <p>{t('settings.updates.failed')}</p>
        </Notice>
      )}
      {!view.off && !newer && !view.failed && view.checkedAt && (
        <Notice tone="success">
          <p>{t('settings.updates.upToDate')}</p>
        </Notice>
      )}
      {newer && !following && (
        <section className="card stack">
          <div className="stack-4">
            <h2>{t('settings.updates.ready', { version: newer.version })}</h2>
            <p className="supporting">
              {t('settings.updates.published', { date: formatDate(newer.publishedAt, { dateStyle: 'long' }) })}
            </p>
          </div>
          {newer.notes.trim() && (
            // Release notes are in English, whatever the page's language.
            <div lang="en" dir="ltr">
              <Markdown text={newer.notes} />
            </div>
          )}
          {newer.computers && (
            <Notice tone="warning">
              <p>{t('settings.updates.computers')}</p>
            </Notice>
          )}
          {newer.rules && (
            <Notice>
              <p>{t('settings.updates.rules')}</p>
            </Notice>
          )}
          <div className="row">
            {view.install === 'button' && !isOpen(run) && (
              <Button variant="primary" onClick={() => setAsking(true)}>
                {t('settings.updates.install.button')}
              </Button>
            )}
            {view.remindAt ? (
              <p className="supporting" role="status">
                {t('settings.updates.reminder', { date: formatDate(view.remindAt, { dateStyle: 'long' }) })}
              </p>
            ) : (
              <Button busy={later.isPending} onClick={() => later.mutate()}>
                {t('settings.updates.later')}
              </Button>
            )}
          </div>
        </section>
      )}
      {newer && asking && (
        <InstallDialog
          version={newer.version}
          computers={newer.computers}
          busy={install.isPending}
          onClose={() => setAsking(false)}
          onConfirm={() => install.mutate(newer.version)}
        />
      )}
      {newer && !following && view.install !== 'button' && <CommandSection install={view.install} />}
      {!view.off && (view.checkedAt || !view.failed) && (
        <p className="supporting">
          {view.checkedAt
            ? t('settings.updates.checked', { time: backupTime(view.checkedAt) })
            : t('settings.updates.neverChecked')}
        </p>
      )}
    </SettingsPage>
  );
}
