import {
  ACCOUNT_LABEL_MAX,
  type ManagedHandoff,
  type ManagedInstallation,
  type PluginView,
  SPEECH_SERVICE,
  type SpaceView,
} from '@app/contracts';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { usePlugins } from './data';
import { AccountSpeech } from './host-services';
import { Assistants, ServerAbout } from './plugin-page';

type Account = { id: string; label: string };
const path = '/api/plugins/managed';

export function ManagedAccounts({
  row,
  running,
  name,
  plugin,
  space,
}: {
  row: ManagedInstallation;
  running: boolean;
  name: string;
  plugin: PluginView | undefined;
  space: SpaceView;
}) {
  const { t } = useTranslation();
  const [target, setTarget] = useState<Account | null>();
  const [supported, setSupported] = useState<string>();
  const release = `${row.id}:${row.revision}`;
  const linked = running && row.policy?.access !== 'installation' && !!plugin?.server?.accounts.length;
  useEffect(() => {
    if (!linked) return;
    let active = true;
    void api<{ revision: number; supported: boolean }>('GET', `${path}/${row.id}/status-support`)
      .then((result) => {
        if (active) setSupported(result.revision === row.revision && result.supported ? release : undefined);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [linked, release, row.id, row.revision]);
  const close = useCallback(() => setTarget(undefined), []);
  if (row.policy?.access === 'installation' || plugin?.installation) {
    if (!plugin?.installation || (running && plugin.installation.image !== row.image)) return null;
    return (
      <>
        <Assistants plugin={plugin} spaceId={space.id} spaceName={space.name} row={row} />
        <ServerAbout plugin={plugin} pair={running ? undefined : null} />
      </>
    );
  }
  return (
    <>
      {plugin ? (
        <>
          {row.policy?.hostServices?.optional?.includes(SPEECH_SERVICE) &&
            plugin.server?.accounts.map((a) => (
              <AccountSpeech key={`${release}:${a.id}`} installation={row.id} account={a.id} label={a.label} />
            ))}
          <ServerAbout
            key={release}
            row={row}
            plugin={plugin}
            monitor={linked && supported === release}
            pair={running ? (account) => setTarget(account ?? null) : null}
          />
          <Assistants plugin={plugin} spaceId={space.id} spaceName={space.name} row={row} />
        </>
      ) : (
        running && (
          <section className="card stack">
            <h2>{t('plugins.managed.first')}</h2>
            <p className="supporting">{t('plugins.managed.private')}</p>
            <div>
              <Button variant="primary" onClick={() => setTarget(null)}>
                {t('plugins.managed.connect')}
              </Button>
            </div>
          </section>
        )
      )}
      {running && target !== undefined && (
        <PairDialog key={release} row={row} name={name} account={target} close={close} />
      )}
    </>
  );
}

function PairDialog({
  row,
  name,
  account,
  close,
}: {
  row: ManagedInstallation;
  name: string;
  account: Account | null;
  close: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { refetch } = usePlugins();
  const warning = row.policy?.pairingWarning;
  const lang = i18n.language === 'ar' || i18n.language === 'es' ? i18n.language : 'en';
  const [accepted, setAccepted] = useState(false);
  const [label, setLabel] = useState(account?.label ?? '');
  const ready = !!label.trim() && (!warning || accepted);
  const [handoff, setHandoff] = useState<ManagedHandoff>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const title = account ? t('plugins.managed.reconnect', { label: account.label }) : t('plugins.managed.connect');
  const start = async () => {
    setBusy(true);
    setError('');
    try {
      setHandoff(
        await api<ManagedHandoff>('POST', `${path}/${row.id}/pair`, {
          revision: row.revision,
          ...(warning && { acceptedWarning: warning.version }),
          ...(account ? { accountId: account.id } : { label: label.trim() }),
        }),
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const url = handoff && `${path}/pair/${handoff.id}`;
  useEffect(() => {
    if (!url || !handoff) return;
    let active = true;
    let timer: number;
    const poll = async () => {
      if (Date.now() >= handoff.expiresAt) {
        setError(t('plugins.managed.expired'));
        setHandoff(undefined);
        return;
      }
      try {
        const result = await api<{ state: 'waiting' | 'connected' }>('POST', url, {});
        if (!active) return;
        if (result.state === 'connected') {
          await refetch();
          if (active) close();
        } else timer = window.setTimeout(poll, 2000);
      } catch (e) {
        if (active) {
          setError(errorText(e));
          setHandoff(undefined);
        }
      }
    };
    timer = window.setTimeout(poll, 2000);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [handoff, url, refetch, close, t]);
  const cancel = () => {
    if (url) void api('DELETE', url).catch(() => undefined);
    close();
  };
  return (
    <Dialog open title={title} busy={busy} onClose={cancel}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && !url && ready) void start();
        }}
      >
        {error && <Notice tone="error">{error}</Notice>}
        {url ? (
          <>
            <p>{t('plugins.managed.waiting')}</p>
            <div className="plugin-view">
              <iframe title={title} src={url} sandbox="" referrerPolicy="no-referrer" />
            </div>
          </>
        ) : (
          !account && (
            <Field label={t('plugins.accounts.label')} hint={t('plugins.accounts.labelHint')}>
              {(props) => (
                <input
                  {...props}
                  className="input"
                  dir="auto"
                  maxLength={ACCOUNT_LABEL_MAX}
                  disabled={busy}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                />
              )}
            </Field>
          )
        )}
        {!url && warning && (
          <>
            <p>{warning.message[lang]}</p>
            <label className="choice">
              <input
                type="checkbox"
                checked={accepted}
                disabled={busy}
                onChange={(event) => setAccepted(event.target.checked)}
              />
              {t('plugins.managed.acceptWarning')}
            </label>
          </>
        )}
        <div className="row">
          {!url && (
            <Button type="submit" variant="primary" busy={busy} disabled={!ready}>
              {error ? t('plugins.managed.restart') : t('plugins.managed.continue', { name })}
            </Button>
          )}
          <Button variant="quiet" disabled={busy} onClick={cancel}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
