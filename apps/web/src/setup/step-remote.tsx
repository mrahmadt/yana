import type { RemoteState } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useRef, useState } from 'react';
import { api, errorText } from '../api';
import { Loading, Waiting } from '../components/loading';
import { Disclosure } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { StepFooter, type StepProps } from './footer';

type Choice = 'cloud' | 'custom' | 'local';

function formatBytes(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export function RemoteStep({ onNext, onBack, onLater, inSettings }: StepProps) {
  const queryClient = useQueryClient();
  const remote = useQuery({ queryKey: ['remote'], queryFn: () => api<RemoteState>('GET', '/api/remote') });
  const [choice, setChoice] = useState<Choice | null>(null);
  const [changing, setChanging] = useState(false);
  const [customUrl, setCustomUrl] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const state = remote.data;

  useEffect(() => {
    if (state && choice === null) {
      setChoice(!inSettings && state.mode === 'local' && !state.cloud && !state.customUrl ? 'cloud' : state.mode);
      setCustomUrl(state.customUrl ?? '');
    }
  }, [state, choice, inSettings]);

  // While the admin approves the link on Yana Cloud, ask every few seconds; a connecting tunnel is asked about too.
  const waiting = Boolean(state?.link) || (state?.mode === 'cloud' && state.cloud?.status === 'connecting');
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(async () => {
      try {
        const next = state?.link
          ? await api<RemoteState>('POST', '/api/remote/cloud/poll')
          : await api<RemoteState>('GET', '/api/remote');
        queryClient.setQueryData(['remote'], next);
      } catch (cause) {
        setError(errorText(cause));
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [waiting, state?.link, queryClient]);

  const call = async (name: string, method: string, path: string, body?: unknown) => {
    setBusy(name);
    setError(null);
    try {
      const next = await api<RemoteState>(method, path, body);
      queryClient.setQueryData(['remote'], next);
      return next;
    } catch (cause) {
      setError(errorText(cause));
      return null;
    } finally {
      setBusy(null);
    }
  };

  if (remote.isPending || !state || choice === null) return <Loading label="Loading remote access…" page />;
  if (remote.error) return <Notice tone="error">{remote.error.message}</Notice>;

  const linked = state.cloud;
  const usingCloud = state.mode === 'cloud' && linked;
  const showConnected = usingCloud && !changing;

  const startLink = async () => {
    // The tab opens at once, so that the browser allows it, and goes to Yana Cloud when the code is ready.
    const tab = window.open('', '_blank');
    const next = await call('link', 'POST', '/api/remote/cloud/link');
    if (next?.link && tab) {
      tab.location.href = next.link.verificationUrl;
      setOpened(true);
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
      onNext();
    }
  };

  const ready =
    (choice === 'cloud' && Boolean(linked)) || choice === 'local' || (choice === 'custom' && customUrl.trim() !== '');
  // In Settings, Save shows once the choice differs from the way in use.
  const unsaved =
    choice !== state.mode || (choice === 'custom' && customUrl.trim().replace(/\/$/, '') !== (state.customUrl ?? ''));

  return (
    <div className="stack-24">
      {showConnected ? (
        <Connected state={state} busy={busy} call={call} onChange={() => setChanging(true)} />
      ) : (
        <>
          {inSettings ? (
            <div className="current-way">
              <span className="supporting">Now</span>
              <span className="label">
                {state.mode === 'cloud'
                  ? 'Yana Cloud'
                  : state.mode === 'custom'
                    ? `My own address: ${state.customUrl}`
                    : 'Only on this network'}
              </span>
              {changing && (
                <Button variant="quiet" onClick={() => setChanging(false)}>
                  Cancel
                </Button>
              )}
            </div>
          ) : (
            <p className="supporting">Reach this server from your phone and other computers, wherever you are.</p>
          )}
          <fieldset className="plain-fieldset stack">
            <legend className="visually-hidden">How to reach this server</legend>
            <div className={`option-card ${choice === 'cloud' ? 'selected' : ''}`}>
              <label className="row">
                <input
                  type="radio"
                  name="remote"
                  checked={choice === 'cloud'}
                  onChange={() => setChoice('cloud')}
                  disabled={Boolean(state.link)}
                />
                <span className="label">Yana Cloud</span>
                <span className="supporting">· Recommended</span>
              </label>
              <p className="supporting">A free, secure link to this server. Recommended for most people.</p>
              {choice === 'cloud' &&
                (state.link ? (
                  <Approval state={state} opened={opened} busy={busy} call={call} />
                ) : linked ? (
                  <div className="stack-8">
                    <p>
                      This server is linked to Yana Cloud at <span className="code">{linked.publicUrl}</span>. Switch
                      back to use that address again.
                    </p>
                    <div>
                      <Button variant="primary" busy={busy === 'save'} onClick={save}>
                        Use Yana Cloud again
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="stack">
                    <ul className="list-plain stack-8">
                      <li className="benefit">
                        <Check size={16} className="success-icon" aria-hidden="true" />
                        Your assistants and data stay on this server
                      </li>
                      <li className="benefit">
                        <Check size={16} className="success-icon" aria-hidden="true" />
                        Works with a new or existing Yana Cloud account
                      </li>
                    </ul>
                    <p className="supporting">Server name: {state.serverName}</p>
                    <Button variant="primary" className="full" busy={busy === 'link'} onClick={startLink}>
                      Continue with Yana Cloud
                      <ArrowUpRight size={16} aria-hidden="true" />
                    </Button>
                    <p className="supporting centered">
                      Opens Yana Cloud, where you can sign in or create a free account. It’s separate from the account
                      you use here.
                    </p>
                  </div>
                ))}
            </div>
            <p className="label supporting">Other ways</p>
            <label className="choice">
              <input
                type="radio"
                name="remote"
                checked={choice === 'local'}
                onChange={() => setChoice('local')}
                disabled={Boolean(state.link)}
              />
              <span className="stack-8">
                <span className="label">Only on this network</span>
                <span className="supporting">Use it at home or at work, on the same network as this server.</span>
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
                <span className="label">My own HTTPS address</span>
                <span className="supporting">Advanced: an address you already route to this server.</span>
              </span>
            </label>
            {choice === 'custom' && (
              <Field
                label="Your HTTPS address"
                hint="Use an HTTPS address you already route to this server. This does not buy a domain, set up DNS or certificates, or configure a reverse proxy."
              >
                {(props) => (
                  <input
                    {...props}
                    className="input"
                    type="url"
                    placeholder="https://yana.example.com"
                    value={customUrl}
                    onChange={(event) => setCustomUrl(event.target.value)}
                  />
                )}
              </Field>
            )}
            {choice === 'local' && linked && (
              <p className="supporting">
                The Yana Cloud link stops working until you choose Yana Cloud again. Your account keeps this server.
              </p>
            )}
          </fieldset>
        </>
      )}

      {error && <Notice tone="error">{error}</Notice>}
      {inSettings ? (
        <>
          {!showConnected && choice !== 'cloud' && unsaved && (
            <div>
              <Button variant="primary" onClick={save} busy={busy === 'save'} disabled={!ready}>
                Save access method
              </Button>
            </div>
          )}
          <section className="stack-8" aria-labelledby="local-title">
            <h2 id="local-title">Local address</h2>
            <p>
              <a href={state.localUrl}>{state.localUrl}</a>
            </p>
            <p className="supporting">Always works on the same network as this server.</p>
          </section>
        </>
      ) : (
        <StepFooter onBack={onBack} later={usingCloud ? undefined : onLater}>
          <Button variant="primary" onClick={save} busy={busy === 'save'} disabled={!showConnected && !ready}>
            Save and continue
          </Button>
        </StepFooter>
      )}
    </div>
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
  const link = state.link;
  if (!link) return null;
  const expires = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date(link.expiresAt));
  return (
    <section className="stack" aria-labelledby="finish-title">
      <div className="stack-8">
        <h2 id="finish-title">Finish in Yana Cloud</h2>
        <p className="supporting">
          {opened
            ? 'Yana Cloud opened in a new tab. Keep this page open.'
            : 'Open Yana Cloud to approve this server. Keep this page open.'}
        </p>
      </div>
      <div className="code-box">
        <div className="stack-8">
          <span className="supporting">Approval code</span>
          <span className="user-code">{link.userCode}</span>
        </div>
        <span className="supporting">Expires at {expires}</span>
      </div>
      <ol className="list-plain stack">
        <li className="numbered">
          <span className="number" aria-hidden="true">
            1
          </span>
          <span className="stack-8">
            Sign in, or create a free account
            <span className="supporting">
              A new account confirms its email first, then comes back to this approval.
            </span>
          </span>
        </li>
        <li className="numbered">
          <span className="number" aria-hidden="true">
            2
          </span>
          Check that Cloud shows the code above
        </li>
        <li className="numbered">
          <span className="number" aria-hidden="true">
            3
          </span>
          Approve this server
        </li>
      </ol>
      <Waiting label="Waiting for your approval in Yana Cloud. This page updates by itself." />
      <div className="row">
        <a className="button" href={link.verificationUrl} target="_blank" rel="noreferrer">
          {opened ? 'Open Yana Cloud again' : 'Open Yana Cloud'}
          <ArrowUpRight size={16} aria-hidden="true" />
        </a>
        <Button
          variant="quiet"
          busy={busy === 'cancel'}
          onClick={() => call('cancel', 'POST', '/api/remote/cloud/cancel')}
        >
          Cancel approval
        </Button>
      </div>
    </section>
  );
}

function Connected({
  state,
  busy,
  call,
  onChange,
}: {
  state: RemoteState;
  busy: string | null;
  call: Call;
  onChange: () => void;
}) {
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
            <span className="label">Connected through Yana Cloud</span>
            <span className="supporting">Your phones and computers can reach this server from anywhere.</span>
          </div>
          <Button onClick={onChange}>Change</Button>
        </div>
      ) : (
        <Notice tone={cloud.status === 'connecting' ? 'information' : 'warning'}>
          <p>
            {cloud.status === 'connecting'
              ? 'Connecting to Yana Cloud…'
              : cloud.status === 'off'
                ? 'Remote access is turned off. Phones and computers can reach this server only on this network.'
                : 'Remote access is paused until the monthly allowance resets. You can still use the local address.'}
          </p>
          <div>
            <Button onClick={onChange}>Change</Button>
          </div>
        </Notice>
      )}

      <section className="stack" aria-labelledby="devices-title">
        <h2 id="devices-title">Connect another device</h2>
        <div className="row top">
          <div className="qr">
            <QRCodeSVG value={address} size={150} marginSize={4} title="Connection QR code" />
          </div>
          <p className="supporting grow">
            On a phone, scan this code in the Yana App, then sign in. On a computer, copy the address into a browser.
          </p>
        </div>
        <CopyField value={address} label={local ? 'Local address' : 'Connection address'} />
        <label className="check">
          <input type="checkbox" checked={local} onChange={(event) => setLocal(event.target.checked)} />
          <span>At home? Use the local address</span>
        </label>
      </section>

      {usage && (
        <section className="stack-8" aria-labelledby="usage-title">
          <h2 id="usage-title">Cloud usage</h2>
          {/* biome-ignore lint/a11y/useSemanticElements: the native meter cannot take the Clarity look in every browser. */}
          <div
            className="meter"
            role="meter"
            aria-label="Cloud usage"
            aria-valuemin={0}
            aria-valuemax={usage.limitBytes}
            aria-valuenow={usage.usedBytes}
          >
            <span
              style={{ inlineSize: `${Math.min(100, (usage.usedBytes / Math.max(1, usage.limitBytes)) * 100)}%` }}
            />
          </div>
          <p className="supporting">
            {formatBytes(usage.usedBytes)} of {formatBytes(usage.limitBytes)} used · Resets{' '}
            {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(
              new Date(usage.resetAt),
            )}{' '}
            UTC
          </p>
        </section>
      )}

      <Disclosure label="Manage connection">
        <div className="stack">
          {cloud.status === 'off' ? (
            <div>
              <Button
                busy={busy === 'enable'}
                onClick={() => call('enable', 'POST', '/api/remote/cloud/enabled', { enabled: true })}
              >
                Turn on remote access
              </Button>
            </div>
          ) : (
            <div className="stack-8">
              <p className="supporting">
                Turning off remote access disconnects phones and computers using the remote address. Keep the local
                address handy.
              </p>
              <div>
                <Button
                  busy={busy === 'enable'}
                  onClick={() => call('enable', 'POST', '/api/remote/cloud/enabled', { enabled: false })}
                >
                  Turn off remote access
                </Button>
              </div>
            </div>
          )}
          <p>
            <a href={state.manageUrl} target="_blank" rel="noreferrer">
              Manage Cloud account ↗
            </a>
          </p>
          {confirming ? (
            <div className="card stack-8">
              <p>
                This removes the server from your Yana Cloud account and stops remote access. You can still use the
                local address.
              </p>
              <div className="row">
                <Button variant="quiet" onClick={() => setConfirming(false)}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  busy={busy === 'disconnect'}
                  onClick={async () => {
                    if (await call('disconnect', 'POST', '/api/remote/cloud/disconnect')) setConfirming(false);
                  }}
                >
                  Disconnect from Cloud
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <Button variant="danger-outline" onClick={() => setConfirming(true)}>
                Disconnect from Cloud
              </Button>
            </div>
          )}
        </div>
      </Disclosure>
    </>
  );
}

// An address with a Copy button. Over plain HTTP the clipboard API is unavailable, so the text is selected and copied.
function CopyField({ value, label }: { value: string; label: string }) {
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
    <div className="row nowrap">
      <input ref={input} className="input code" aria-label={label} value={value} readOnly />
      <Button onClick={copy}>
        <Copy size={16} aria-hidden="true" />
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}
