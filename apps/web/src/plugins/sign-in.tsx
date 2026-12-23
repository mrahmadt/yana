import type { PluginView, SignInReturn, SignInStart, SignInStatus } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { Copy, ExternalLink } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { copyText } from '../chat/clipboard';
import { Dialog } from '../components/overlay';
import { Button, Field, Logo, Notice } from '../components/ui';
import { usePluginActions } from './data';

const hostOf = (address: string) => URL.parse(address)?.host ?? address;

// A sign-in to a server: opens the service's page in a new tab and waits until it sends the person back (or they paste
// the address the page ended on). `selfRegister` false: the service only knows apps registered there, so the person
// gives their own app's client ID; with `undefined` that choice is offered, closed. Calls `onSignedIn` with the
// finished sign-in.
export function SignInPanel({
  address,
  selfRegister,
  busy,
  onSignedIn,
}: {
  address: string;
  selfRegister?: boolean;
  busy?: boolean;
  onSignedIn: (signIn: string) => void;
}) {
  const { t } = useTranslation();
  const [own, setOwn] = useState(selfRegister === false);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [started, setStarted] = useState<SignInStart | null>(null);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [pasted, setPasted] = useState('');
  const [pasting, setPasting] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  const back = useQuery({
    queryKey: ['plugins', 'sign-in', 'return'],
    queryFn: () => api<SignInReturn>('GET', '/api/plugins/sign-in/return'),
    enabled: own,
  });
  const status = useQuery({
    queryKey: ['plugins', 'sign-in', started?.id],
    queryFn: () => api<SignInStatus>('GET', `/api/plugins/sign-in/${started?.id}`),
    enabled: Boolean(started),
    refetchInterval: (query) => (query.state.data?.state === 'waiting' || !query.state.data ? 2000 : false),
  });
  const state = status.data?.state;
  // Once per sign-in, whatever the caller passes on each render.
  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (!started || state !== 'done' || reported.current === started.id) return;
    reported.current = started.id;
    onSignedIn(started.id);
  }, [started, state, onSignedIn]);
  useEffect(() => {
    if (state === 'failed') {
      setFailed(status.data?.error ?? t('plugins.signIn.failed'));
      setStarted(null);
    }
  }, [state, status.data?.error, t]);

  const start = async () => {
    if (own && !clientId.trim()) return setFailed(t('plugins.signIn.clientIdNeeded'));
    // Opened now, while the click still counts, so that the browser does not block it; the page is set once known.
    const tab = window.open('about:blank', '_blank');
    setStarting(true);
    setFailed(null);
    try {
      const begun = await api<SignInStart>('POST', '/api/plugins/sign-in', {
        address,
        ...(own && {
          client: { id: clientId.trim(), ...(clientSecret.trim() && { secret: clientSecret.trim() }) },
        }),
      });
      setStarted(begun);
      if (tab) {
        tab.opener = null;
        tab.location.href = begun.link;
      } else {
        // Yana Desktop refuses an empty tab, and opens this address in the person's browser.
        window.open(begun.link, '_blank', 'noopener');
      }
    } catch (error) {
      tab?.close();
      setFailed(errorText(error));
    } finally {
      setStarting(false);
    }
  };

  const paste = async () => {
    if (!started || !pasted.trim()) return;
    setPasting(true);
    setFailed(null);
    try {
      await api('POST', `/api/plugins/sign-in/${started.id}/paste`, { address: pasted.trim() });
      await status.refetch();
    } catch (error) {
      setFailed(errorText(error));
    } finally {
      setPasting(false);
    }
  };

  const host = hostOf(address);
  if (started)
    return (
      <section className="stack-8">
        <Notice>
          <p>{t('plugins.signIn.waiting', { host })}</p>
          <p>
            <a href={started.link} target="_blank" rel="noopener noreferrer">
              {t('plugins.signIn.openAgain')}
              <ExternalLink size={14} aria-hidden="true" />
            </a>
          </p>
        </Notice>
        {started.paste && (
          // Not a form: the panel sits inside the dialogs' forms. Enter finishes it here.
          <div className="stack-8">
            <Field label={t('plugins.signIn.paste')} hint={t('plugins.signIn.pasteHint')}>
              {(props) => (
                <input
                  {...props}
                  className="input"
                  dir="ltr"
                  spellCheck={false}
                  autoCapitalize="none"
                  maxLength={4000}
                  disabled={pasting}
                  value={pasted}
                  onChange={(event) => setPasted(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter') return;
                    event.preventDefault();
                    void paste();
                  }}
                />
              )}
            </Field>
            <div className="row">
              <Button busy={pasting} disabled={!pasted.trim()} onClick={() => void paste()}>
                {t('plugins.signIn.pasteAction')}
              </Button>
            </div>
          </div>
        )}
        {failed && (
          <Notice tone="error">
            <p>{failed}</p>
          </Notice>
        )}
      </section>
    );

  return (
    <section className="stack-8">
      <p className="supporting">{t('plugins.signIn.text', { host })}</p>
      {selfRegister !== false && (
        <label className="row">
          <input type="checkbox" checked={own} disabled={starting} onChange={(event) => setOwn(event.target.checked)} />
          {t('plugins.signIn.ownToggle')}
        </label>
      )}
      {own && (
        <div className="stack-8">
          <p className="supporting">
            {t(selfRegister === false ? 'plugins.signIn.ownNeeded' : 'plugins.signIn.ownText', { host })}
          </p>
          {back.data && (
            <div className="stack-4">
              <span>{t('plugins.signIn.returnAddress')}</span>
              <span className="row">
                <bdi dir="ltr" className="grow">
                  {back.data.address}
                </bdi>
                <Button
                  variant="quiet"
                  aria-label={t('plugins.signIn.copyReturn')}
                  onClick={async () => setCopied(await copyText(back.data.address))}
                >
                  <Copy size={16} aria-hidden="true" />
                </Button>
              </span>
              {copied !== null && (
                <span className="supporting" role="status">
                  {t(copied ? 'plugins.signIn.copied' : 'plugins.signIn.copyFailed')}
                </span>
              )}
            </div>
          )}
          <Field label={t('plugins.signIn.clientId')}>
            {(props) => (
              <input
                {...props}
                className="input"
                dir="ltr"
                spellCheck={false}
                autoCapitalize="none"
                maxLength={500}
                disabled={starting}
                value={clientId}
                onChange={(event) => setClientId(event.target.value)}
              />
            )}
          </Field>
          <Field label={t('plugins.signIn.clientSecret')} hint={t('plugins.signIn.clientSecretHint')}>
            {(props) => (
              <input
                {...props}
                className="input"
                dir="ltr"
                type="password"
                autoComplete="off"
                spellCheck={false}
                maxLength={2000}
                disabled={starting}
                value={clientSecret}
                onChange={(event) => setClientSecret(event.target.value)}
              />
            )}
          </Field>
        </div>
      )}
      {failed && (
        <Notice tone="error">
          <p>{failed}</p>
        </Notice>
      )}
      <div className="row">
        <Button variant="primary" busy={starting || busy} onClick={() => void start()}>
          {t('plugins.signIn.action', { host })}
        </Button>
      </div>
    </section>
  );
}

// Signs an account in again: a new sign-in to the same server takes the place of its old one (or of its key).
export function SignInAgain({
  plugin,
  accountId,
  onClose,
}: {
  plugin: PluginView;
  accountId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // A new panel after a failure: the sign-in it finished is used up or refused.
  const [round, setRound] = useState(0);
  const address = plugin.server?.address ?? '';
  return (
    <Dialog open busy={busy} title={t('plugins.signIn.againTitle', { host: hostOf(address) })} onClose={onClose}>
      <div className="stack">
        <SignInPanel
          key={round}
          address={address}
          busy={busy}
          onSignedIn={(signIn) => {
            setBusy(true);
            setFailed(null);
            actions.signInAgain(plugin.id, accountId, signIn).then(onClose, (error) => {
              setFailed(errorText(error));
              setRound((n) => n + 1);
              setBusy(false);
            });
          }}
        />
        {failed && (
          <Notice tone="error">
            <p>{failed}</p>
          </Notice>
        )}
        <div className="row">
          <Button variant="quiet" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

// The page a service sends the person back to, through Yana's return address.
export function SignInBackPage() {
  const { t } = useTranslation();
  const query = new URLSearchParams(window.location.search);
  const done = query.get('result') === 'done';
  const host = query.get('host');
  return (
    <main className="auth-frame">
      <Logo />
      <div className="stack-8">
        <h1>
          {host
            ? t(done ? 'plugins.signIn.backDoneAt' : 'plugins.signIn.backFailedAt', { host })
            : t(done ? 'plugins.signIn.backDone' : 'plugins.signIn.backFailed')}
        </h1>
        <p className="supporting">{t(done ? 'plugins.signIn.backDoneText' : 'plugins.signIn.backFailedText')}</p>
      </div>
    </main>
  );
}
