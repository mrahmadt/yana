import type { UpdatesView } from '@app/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { copyText } from '../chat/clipboard';
import { Markdown } from '../chat/markdown';
import { Loading } from '../components/loading';
import { LoadProblem } from '../components/page-state';
import { Button, Notice } from '../components/ui';
import { formatDate } from '../i18n/format';
import { backupTime } from './backups-page';
import { UPDATES_ATTENTION } from './data';
import { SettingsPage } from './settings-pages';

const API = '/api/settings/updates';
const KEY = ['settings', 'updates'];

// The update is a command on the server machine.
function InstallSection({ source }: { source: boolean }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<boolean | null>(null);
  const command = source ? 'git pull && ./install.sh' : './install.sh update';
  return (
    <section className="stack-8">
      <h2>{t('settings.updates.install.title')}</h2>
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

export function UpdatesPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: () => api<UpdatesView>('GET', API) });
  const check = useMutation({
    mutationFn: () => api<UpdatesView>('POST', `${API}/check`),
    onSuccess: (view) => client.setQueryData(KEY, view),
  });
  const later = useMutation({
    mutationFn: () => api('POST', `${API}/later`),
    onSuccess: () => client.invalidateQueries({ queryKey: KEY }),
  });
  const view = query.data;
  // The mark in the menus follows what this page shows.
  const attention = view && view.newer !== null && view.remindAt === null;
  useEffect(() => {
    if (attention !== undefined) client.setQueryData(UPDATES_ATTENTION, { attention });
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
  const error = check.error ?? later.error;
  return (
    <SettingsPage
      {...page}
      intro={t('settings.updates.installed', { version: view.version })}
      action={
        !view.off && (
          <Button busy={check.isPending} onClick={() => check.mutate()}>
            {t('settings.updates.check')}
          </Button>
        )
      }
    >
      {error && <Notice tone="error">{errorText(error)}</Notice>}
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
      {newer && (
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
      {newer && <InstallSection source={view.source} />}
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
