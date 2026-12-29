import type { PluginSettingsInput, PluginSettingsView } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useOutletContext } from 'react-router';
import { api, errorText } from '../api';
import { SettingsPage, useSaved } from '../app/settings-pages';
import type { ShellContext } from '../app/shell';
import { Loading } from '../components/loading';
import { Gone, LoadProblem } from '../components/page-state';
import { SaveBar } from '../components/save-bar';
import { Button, Field, Notice, Switch } from '../components/ui';
import { formatNumber } from '../i18n/format';
import { OutLink } from '../i18n/links';
import { AdminConfiguration } from './configuration';

const NEW_KEY = 'https://github.com/settings/personal-access-tokens/new';

// The admin's settings for plugins: whether Browse shows the catalog, and a GitHub key for more reads an hour.
export function PluginSettingsPage() {
  const { me } = useOutletContext<ShellContext>();
  const { t } = useTranslation();
  return me.user.role === 'admin' ? <AdminPlugins /> : <Gone title={t('pageState.notFound')} />;
}

function AdminPlugins() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const saved = useQuery({
    queryKey: ['settings', 'plugins'],
    queryFn: () => api<PluginSettingsView>('GET', '/api/settings/plugins'),
  });
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState<'catalog' | 'key' | null>(null);
  const [failed, setFailed] = useState<{ what: 'catalog' | 'key'; text: string } | null>(null);
  const done = useSaved();

  const store = async (what: 'catalog' | 'key', input: PluginSettingsInput) => {
    setBusy(what);
    setFailed(null);
    try {
      await api('PUT', '/api/settings/plugins', input);
      await saved.refetch();
      if (what === 'catalog') void queryClient.invalidateQueries({ queryKey: ['plugin-catalog'] });
      else {
        setKey('');
        done.show();
      }
    } catch (cause) {
      setFailed({ what, text: errorText(cause) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <SettingsPage
      group="server"
      groupName={t('settings.groups.server')}
      title={t('settings.pages.server.plugins')}
      intro={t('plugins.settings.intro')}
    >
      {!saved.data ? (
        saved.isError ? (
          <LoadProblem error={saved.error} busy={saved.isFetching} onRetry={() => void saved.refetch()} />
        ) : (
          <Loading label={t('plugins.settings.loading')} page />
        )
      ) : (
        <div className="stack-24">
          <div className="stack-8">
            <Switch
              label={t('plugins.settings.catalog')}
              description={t('plugins.settings.catalogText')}
              checked={saved.data.catalog}
              busy={busy !== null}
              onChange={(catalog) => void store('catalog', { catalog })}
            />
            {failed?.what === 'catalog' && (
              <p className="field-error" role="alert">
                {failed.text}
              </p>
            )}
          </div>
          <AdminConfiguration />
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              if (key.trim()) void store('key', { gitHubKey: key.trim() });
            }}
            noValidate
          >
            <div className="stack-8">
              <h2>{t('plugins.settings.keyTitle')}</h2>
              {saved.data.gitHubKey === 'refused' ? (
                <Notice tone="error">{t('plugins.settings.refused')}</Notice>
              ) : (
                <p className="supporting">
                  {saved.data.gitHubKey === 'saved'
                    ? t('plugins.settings.withKey', { reads: formatNumber(5000) })
                    : t('plugins.settings.withoutKey', { reads: formatNumber(60) })}
                </p>
              )}
              <p className="supporting">
                <Trans i18nKey="plugins.settings.keyText" components={{ page: <OutLink href={NEW_KEY} /> }} />
              </p>
            </div>
            <Field
              label={t('plugins.settings.key')}
              hint={saved.data.gitHubKey !== 'none' ? t('plugins.settings.keySavedHint') : undefined}
            >
              {(props) => (
                <input
                  {...props}
                  className="input"
                  dir="ltr"
                  type="password"
                  autoComplete="off"
                  maxLength={500}
                  value={key}
                  onChange={(event) => setKey(event.target.value)}
                />
              )}
            </Field>
            {saved.data.gitHubKey !== 'none' && (
              <div>
                <Button
                  variant="danger-outline"
                  disabled={busy !== null}
                  onClick={() => void store('key', { gitHubKey: null })}
                >
                  {t('plugins.settings.remove')}
                </Button>
              </div>
            )}
            <SaveBar
              dirty={key.trim() !== ''}
              saved={done.saved}
              busy={busy === 'key'}
              error={failed?.what === 'key' ? failed.text : null}
            />
          </form>
        </div>
      )}
    </SettingsPage>
  );
}
