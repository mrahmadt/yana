import type { RemoteState } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useOutletContext } from 'react-router';
import { ApiError, api, errorText } from '../api';
import type { ShellContext } from '../app/shell';
import { stopChatStream } from '../chat/events';
import { Loading, Waiting } from '../components/loading';
import { Disclosure } from '../components/overlay';
import { LoadProblem } from '../components/page-state';
import { SaveBar } from '../components/save-bar';
import { Button, Field, Notice, Switch } from '../components/ui';
import { recheckDirect } from '../direct';
import { formatBytes, formatDate } from '../i18n/format';
import { StepFooter, type StepProps } from './footer';

type Choice = 'cloud' | 'custom' | 'local';

export function RemoteStep({ onNext, onBack, onLater, inSettings, justSaved = false }: StepProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const paused = useOutletContext<ShellContext | null>()?.accessPaused;
  const remote = useQuery({
    queryKey: ['remote'],
    queryFn: () => api<RemoteState>('GET', '/api/remote'),
    enabled: !paused,
  });
  const [choice, setChoice] = useState<Choice | null>(null);
  const [changing, setChanging] = useState(false);
  const [customUrl, setCustomUrl] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const [handoff, setHandoff] = useState<RemoteState | null>(null);
  const state = remote.data;
  const viaCloud = state?.cloud && state.cloud.publicUrl === window.location.origin;

  useEffect(() => {
    if (state && (choice === null || (state.link && choice !== 'cloud'))) {
      const starting = !inSettings && state.mode === 'local' && !state.cloud && !state.customUrl;
      setChoice(state.link || starting ? 'cloud' : state.mode);
      setCustomUrl(state.customUrl ?? '');
    }
  }, [state, choice, inSettings]);

  // Wait for each reply before scheduling another poll. A later action, such as Cancel, takes precedence.
  const link = state?.link;
  const waiting = Boolean(link) || (state?.mode === 'cloud' && state.cloud?.status === 'connecting');
  useEffect(() => {
    if (!waiting || busy || paused) return;
    const delay = link ? (link.pollAfterMs ?? 5000) : 4000;
    let current = true;
    const poll = async () => {
      try {
        const next = link
          ? await api<RemoteState>('POST', '/api/remote/cloud/poll')
          : await api<RemoteState>('GET', '/api/remote');
        if (!current) return;
        if (next.link || next.cloud) setError(null);
        queryClient.setQueryData(['remote'], next);
      } catch (cause) {
        if (current) setError(errorText(cause));
      }
      if (current) timer = setTimeout(poll, delay);
    };
    let timer = setTimeout(poll, delay);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [waiting, busy, link, queryClient, paused]);

  const call = async (name: string, method: string, path: string, body?: unknown) => {
    const leaving = viaCloud && (name === 'save' || name === 'disconnect' || name === 'enable');
    setBusy(name);
    setError(null);
    try {
      await queryClient.cancelQueries({ queryKey: ['remote'] });
      const next = await api<RemoteState>(method, path, body);
      if (leaving && (next.mode !== 'cloud' || next.cloud?.status === 'off')) {
        stopChatStream();
        setHandoff(next);
      }
      queryClient.setQueryData(['remote'], next);
      return next;
    } catch (cause) {
      // The tunnel can close between the response headers and the last byte of the saved state.
      const lost = !(cause instanceof ApiError) || cause.status === 0 || cause.status === 503;
      setError(leaving && lost ? t('setup.remote.unconfirmed') : errorText(cause));
      return null;
    } finally {
      setBusy(null);
    }
  };

  // While the gateway is paused the last live status and controls are stale. The app frame explains why.
  if (paused) return state ? <LocalAddress url={state.localUrl} /> : null;
  if (handoff) {
    return (
      <div className="stack-24">
        <Notice tone="success">
          {handoff.mode === 'custom' ? (
            <>
              <p>{t('setup.remote.customSaved')}</p>
              {handoff.customUrl && (
                <a href={handoff.customUrl}>
                  <bdi dir="ltr">{handoff.customUrl}</bdi> <ArrowUpRight size={16} aria-hidden="true" />
                </a>
              )}
            </>
          ) : handoff.cloud ? (
            t('setup.remote.localSaved')
          ) : (
            t('setup.remote.disconnected')
          )}
        </Notice>
        <LocalAddress url={handoff.localUrl} />
      </div>
    );
  }
  if (remote.error)
    return <LoadProblem error={remote.error} busy={remote.isFetching} onRetry={() => void remote.refetch()} />;
  if (remote.isPending || !state || choice === null) return <Loading label={t('setup.remote.loading')} page />;

  const linked = state.cloud;
  const usingCloud = state.mode === 'cloud' && linked;
  const suspended = linked?.status === 'suspended';
  const showConnected = usingCloud && !changing && !suspended;

  const startLink = async () => {
    // The tab opens at once, so that the browser allows it, and goes to Yana Cloud when the code is ready.
    const tab = window.open('', '_blank');
    const next = await call('link', 'POST', '/api/remote/cloud/link');
    if (next?.link && tab) {
      tab.location.href = next.link.verificationUrl;
      setOpened(true);
    } else if (next?.link) {
      // Yana Desktop refuses an empty tab, and opens this address in the person's browser.
      window.open(next.link.verificationUrl, '_blank', 'noopener');
    } else tab?.close();
  };

  const save = async () => {
    if (choice === 'cloud') {
      if (usingCloud) return onNext();
      if (linked && (await call('save', 'POST', '/api/remote/cloud'))) {
        setChanging(false);
        onNext();
      }
      return;
    }
    const next =
      choice === 'custom'
        ? await call('save', 'PUT', '/api/remote', { mode: 'custom', customUrl: customUrl.trim() })
        : await call('save', 'PUT', '/api/remote', { mode: 'local' });
    if (next) {
      setChanging(false);
      // The address as the server keeps it.
      if (next.mode === 'custom') setCustomUrl(next.customUrl ?? '');
      if (!viaCloud) onNext();
    }
  };

  const ready =
    (choice === 'cloud' && Boolean(linked) && !suspended) ||
    choice === 'local' ||
    (choice === 'custom' && customUrl.trim() !== '');
  // In Settings, the save bar is there for a way that Save turns on. Yana Cloud has its own button.
  const unsaved =
    choice !== state.mode || (choice === 'custom' && customUrl.trim().replace(/\/$/, '') !== (state.customUrl ?? ''));

  return (
    <div className="stack-24">
      {showConnected ? (
        <Connected state={state} busy={busy} call={call} inSettings={inSettings} onChange={() => setChanging(true)} />
      ) : (
        <>
          {inSettings ? (
            <div className="current-way">
              <span className="supporting">{t('setup.remote.now')}</span>
              <span className="label">
                {state.mode === 'cloud'
                  ? t('setup.remote.yanaCloud')
                  : state.mode === 'custom'
                    ? t('setup.remote.customNow', { address: state.customUrl ?? '' })
                    : t('setup.remote.localTitle')}
              </span>
              {changing && (
                <Button variant="quiet" onClick={() => setChanging(false)}>
                  {t('common.cancel')}
                </Button>
              )}
            </div>
          ) : (
            <div className="stack-8">
              <p>{t('setup.remote.intro')}</p>
              <p className="supporting">{t('setup.remote.explain')}</p>
            </div>
          )}
          <fieldset className="plain-fieldset stack">
            <legend className="visually-hidden">{t('setup.remote.legend')}</legend>
            <div className={`option-card ${choice === 'cloud' ? 'selected' : ''}`}>
              <label className="row">
                <input
                  type="radio"
                  name="remote"
                  checked={choice === 'cloud'}
                  onChange={() => setChoice('cloud')}
                  disabled={Boolean(state.link)}
                />
                <span className="label">{t('setup.remote.yanaCloud')}</span>
                <span className="supporting">{t('setup.remote.recommended')}</span>
              </label>
              <p className="supporting">{t('setup.remote.cloudText')}</p>
              {choice === 'cloud' &&
                (state.link ? (
                  <Approval state={state} opened={opened} busy={busy} call={call} />
                ) : suspended ? (
                  <Notice tone="warning">{t('setup.remote.connected.suspended')}</Notice>
                ) : linked ? (
                  <div className="stack-8">
                    <p>
                      <Trans
                        i18nKey="setup.remote.linked"
                        values={{ address: linked.publicUrl }}
                        components={{ address: <span className="code" /> }}
                      />
                    </p>
                    <div>
                      <Button variant="primary" busy={busy === 'save'} onClick={save}>
                        {t('setup.remote.useCloudAgain')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="stack">
                    <ul className="list-plain stack-8">
                      <li className="benefit">
                        <Check size={16} className="success-icon" aria-hidden="true" />
                        {t('setup.remote.benefitData')}
                      </li>
                      <li className="benefit">
                        <Check size={16} className="success-icon" aria-hidden="true" />
                        {t('setup.remote.benefitAccount')}
                      </li>
                    </ul>
                    <p className="supporting">{t('setup.remote.serverName', { name: state.serverName })}</p>
                    <Button variant="primary" className="full" busy={busy === 'link'} onClick={startLink}>
                      {t('setup.remote.continueCloud')}
                      <ArrowUpRight size={16} aria-hidden="true" />
                    </Button>
                    <p className="supporting centered">{t('setup.remote.opensCloud')}</p>
                  </div>
                ))}
            </div>
            <p className="label supporting">{t('setup.remote.otherWays')}</p>
            <label className="choice">
              <input
                type="radio"
                name="remote"
                checked={choice === 'local'}
                onChange={() => setChoice('local')}
                disabled={Boolean(state.link)}
              />
              <span className="stack-8">
                <span className="label">{t('setup.remote.localTitle')}</span>
                <span className="supporting">{t('setup.remote.localText')}</span>
              </span>
            </label>
            <label className="choice">
              <input
                type="radio"
                name="remote"
                checked={choice === 'custom'}
                onChange={() => setChoice('custom')}
                disabled={Boolean(state.link)}
              />
              <span className="stack-8">
                <span className="label">{t('setup.remote.customTitle')}</span>
                <span className="supporting">{t('setup.remote.customText')}</span>
              </span>
            </label>
            {choice === 'custom' && (
              <Field label={t('setup.remote.customLabel')} hint={t('setup.remote.customHint')}>
                {(props) => (
                  <input
                    {...props}
                    className="input"
                    type="url"
                    placeholder={t('setup.remote.customPlaceholder')}
                    value={customUrl}
                    onChange={(event) => setCustomUrl(event.target.value)}
                  />
                )}
              </Field>
            )}
            {choice === 'local' && linked && <p className="supporting">{t('setup.remote.linkStops')}</p>}
          </fieldset>
        </>
      )}

      {inSettings ? (
        <>
          <LocalAddress url={state.localUrl} />
          {!showConnected && choice !== 'cloud' ? (
            <SaveBar
              dirty={unsaved}
              saved={justSaved}
              busy={busy === 'save'}
              error={error}
              disabled={!unsaved || !ready}
              onSave={save}
            />
          ) : (
            error && <Notice tone="error">{error}</Notice>
          )}
        </>
      ) : (
        <>
          {error && <Notice tone="error">{error}</Notice>}
          <StepFooter onBack={onBack} later={usingCloud ? undefined : onLater}>
            <Button variant="primary" onClick={save} busy={busy === 'save'} disabled={!showConnected && !ready}>
              {t('setup.remote.saveContinue')}
            </Button>
          </StepFooter>
        </>
      )}
    </div>
  );
}

function LocalAddress({ url }: { url: string }) {
  const { t } = useTranslation();
  return (
    <section className="stack-8" aria-labelledby="local-title">
      <h2 id="local-title">{t('setup.remote.localAddress')}</h2>
      <p>
        <a href={url} dir="ltr">
          {url}
        </a>
      </p>
      <p className="supporting">{t('setup.remote.localAlways')}</p>
    </section>
  );
}

type Call = (name: string, method: string, path: string, body?: unknown) => Promise<RemoteState | null>;

function Approval({
  state,
  opened,
  busy,
  call,
}: {
  state: RemoteState;
  opened: boolean;
  busy: string | null;
  call: Call;
}) {
  const { t } = useTranslation();
  const link = state.link;
  if (!link) return null;
  const expires = formatDate(link.expiresAt, { timeStyle: 'short' });
  return (
    <section className="stack" aria-labelledby="finish-title">
      <div className="stack-8">
        <h2 id="finish-title">{t('setup.remote.approval.title')}</h2>
        <p className="supporting">{opened ? t('setup.remote.approval.opened') : t('setup.remote.approval.open')}</p>
      </div>
      <div className="code-box">
        <div className="stack-8">
          <span className="supporting">{t('setup.remote.approval.code')}</span>
          <span className="user-code">{link.userCode}</span>
        </div>
        <span className="supporting">{t('setup.remote.approval.expires', { time: expires })}</span>
      </div>
      <ol className="list-plain stack">
        <li className="numbered">
          <span className="number" aria-hidden="true">
            1
          </span>
          <span className="stack-8">
            {t('setup.remote.approval.signIn')}
            <span className="supporting">{t('setup.remote.approval.newAccount')}</span>
          </span>
        </li>
        <li className="numbered">
          <span className="number" aria-hidden="true">
            2
          </span>
          {t('setup.remote.approval.checkCode')}
        </li>
        <li className="numbered">
          <span className="number" aria-hidden="true">
            3
          </span>
          {t('setup.remote.approval.approve')}
        </li>
      </ol>
      <Waiting label={t('setup.remote.approval.waiting')} />
      <div className="row">
        <a className="button" href={link.verificationUrl} target="_blank" rel="noreferrer">
          {opened ? t('setup.remote.approval.openCloudAgain') : t('setup.remote.approval.openCloud')}
          <ArrowUpRight size={16} aria-hidden="true" />
        </a>
        <Button
          variant="quiet"
          busy={busy === 'cancel'}
          onClick={() => call('cancel', 'POST', '/api/remote/cloud/cancel', { userCode: link.userCode })}
        >
          {t('setup.remote.approval.cancel')}
        </Button>
      </div>
    </section>
  );
}

function Connected({
  state,
  busy,
  call,
  inSettings,
  onChange,
}: {
  state: RemoteState;
  busy: string | null;
  call: Call;
  inSettings?: boolean;
  onChange: () => void;
}) {
  const { t } = useTranslation();
  const cloud = state.cloud;
  const [local, setLocal] = useState(false);
  const [confirming, setConfirming] = useState(false);
  if (!cloud) return null;
  const address = local ? state.localUrl : cloud.publicUrl;
  const usage = cloud.usage;
  return (
    <>
      {cloud.status === 'connected' ? (
        <div className="success-banner">
          <span className="success-dot" aria-hidden="true">
            <Check size={16} />
          </span>
          <div className="stack-8 grow" role="status">
            <span className="label">{t('setup.remote.connected.title')}</span>
            <span className="supporting">{t('setup.remote.connected.text')}</span>
          </div>
          <Button onClick={onChange}>{t('setup.remote.connected.change')}</Button>
        </div>
      ) : (
        <Notice tone={cloud.status === 'connecting' ? 'information' : 'warning'}>
          <p>
            {cloud.status === 'connecting'
              ? t('setup.remote.connected.connecting')
              : cloud.status === 'off'
                ? t('setup.remote.connected.off')
                : usage?.limitBytes === 0
                  ? t('setup.remote.connected.noAllowance')
                  : t('setup.remote.connected.paused')}
          </p>
          <div>
            <Button onClick={onChange}>{t('setup.remote.connected.change')}</Button>
          </div>
        </Notice>
      )}

      <section className="stack" aria-labelledby="devices-title">
        <h2 id="devices-title">{t('setup.remote.connected.devicesTitle')}</h2>
        <div className="row top">
          <div className="qr">
            <QRCodeSVG value={address} size={150} marginSize={4} title={t('setup.remote.connected.qrTitle')} />
          </div>
          <p className="supporting grow">{t('setup.remote.connected.scan')}</p>
        </div>
        <CopyField
          value={address}
          label={local ? t('setup.remote.localAddress') : t('setup.remote.connected.connectionAddress')}
        />
        <label className="check">
          <input type="checkbox" checked={local} onChange={(event) => setLocal(event.target.checked)} />
          <span>{t('setup.remote.connected.useLocal')}</span>
        </label>
      </section>

      {usage && usage.limitBytes > 0 && (
        <section className="stack-8" aria-labelledby="usage-title">
          <h2 id="usage-title">{t('setup.remote.connected.usageTitle')}</h2>
          {/* biome-ignore lint/a11y/useSemanticElements: the native meter cannot take the Clarity look in every browser. */}
          <div
            className="meter"
            role="meter"
            aria-label={t('setup.remote.connected.usageTitle')}
            aria-valuemin={0}
            aria-valuemax={usage.limitBytes}
            aria-valuenow={usage.usedBytes}
          >
            <span
              style={{ inlineSize: `${Math.min(100, (usage.usedBytes / Math.max(1, usage.limitBytes)) * 100)}%` }}
            />
          </div>
          <p className="supporting">
            {t('setup.remote.connected.usage', {
              used: formatBytes(usage.usedBytes),
              limit: formatBytes(usage.limitBytes),
              date: formatDate(usage.resetAt, { dateStyle: 'medium', timeZone: 'UTC' }),
            })}
          </p>
        </section>
      )}

      {inSettings && (
        <Switch
          label={t('setup.remote.connected.direct')}
          description={t('setup.remote.connected.directText')}
          checked={state.direct}
          busy={busy === 'direct'}
          onChange={async (direct) => {
            if (await call('direct', 'PUT', '/api/remote/direct', { direct })) recheckDirect();
          }}
        />
      )}

      <Disclosure label={t('setup.remote.connected.manage')}>
        <div className="stack">
          {cloud.status === 'off' ? (
            <div>
              <Button
                busy={busy === 'enable'}
                onClick={() => call('enable', 'POST', '/api/remote/cloud/enabled', { enabled: true })}
              >
                {t('setup.remote.connected.turnOn')}
              </Button>
            </div>
          ) : (
            <div className="stack-8">
              <p className="supporting">{t('setup.remote.connected.turnOffWarning')}</p>
              <div>
                <Button
                  busy={busy === 'enable'}
                  onClick={() => call('enable', 'POST', '/api/remote/cloud/enabled', { enabled: false })}
                >
                  {t('setup.remote.connected.turnOff')}
                </Button>
              </div>
            </div>
          )}
          <p>
            <a href={state.manageUrl} target="_blank" rel="noreferrer">
              {t('setup.remote.connected.manageAccount')}
            </a>
          </p>
          {confirming ? (
            <div className="card stack-8">
              <p>{t('setup.remote.connected.disconnectBody')}</p>
              <div className="row">
                <Button variant="quiet" onClick={() => setConfirming(false)}>
                  {t('common.cancel')}
                </Button>
                <Button
                  variant="danger"
                  busy={busy === 'disconnect'}
                  onClick={async () => {
                    if (await call('disconnect', 'POST', '/api/remote/cloud/disconnect')) setConfirming(false);
                  }}
                >
                  {t('setup.remote.connected.disconnect')}
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <Button variant="danger-outline" onClick={() => setConfirming(true)}>
                {t('setup.remote.connected.disconnect')}
              </Button>
            </div>
          )}
        </div>
      </Disclosure>
    </>
  );
}

// An address with a Copy button. Over plain HTTP the clipboard API is unavailable, so the text is selected and copied.
export function CopyField({ value, label }: { value: string; label: string }) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      input.current?.select();
      document.execCommand('copy');
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="row nowrap copy-field">
      <input ref={input} className="input code" aria-label={label} value={value} readOnly />
      <Button onClick={copy}>
        <Copy size={16} aria-hidden="true" />
        {copied ? t('setup.remote.copied') : t('setup.remote.copy')}
      </Button>
    </div>
  );
}
