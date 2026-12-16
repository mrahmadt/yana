import type { SetupProgress, SystemCheck } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, XCircle } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { type FormEvent, useMemo, useState } from 'react';
import { api, errorText, setupToken } from '../api';
import { authClient, authErrorText } from '../auth';
import { Loading } from '../components/loading';
import { Button, Field, Notice } from '../components/ui';
import { StepFooter, type StepProps } from './footer';

export function WelcomeStep({ onNext }: StepProps) {
  return (
    <div className="stack-24">
      <p>
        Yana gives you assistants that do real work for you. Set up this server so you and the people you add can use
        them. It takes a few minutes, and you can leave optional steps for later.
      </p>
      <p>
        <a href="https://github.com/mrahmadt/yana" target="_blank" rel="noreferrer">
          Explore the project on GitHub ↗
        </a>
      </p>
      <StepFooter>
        <Button variant="primary" onClick={onNext}>
          Set up this server
        </Button>
      </StepFooter>
    </div>
  );
}

const CHECK_ICON = { passed: CheckCircle2, failed: XCircle, warning: AlertTriangle };
const CHECK_WORD = { passed: 'Passed', failed: 'Failed', warning: 'Needs attention' };

export function ChecksStep({ onNext, onBack }: StepProps) {
  const checks = useQuery({
    queryKey: ['setup', 'checks'],
    queryFn: () => api<SystemCheck[]>('GET', '/api/setup/checks'),
  });
  const blocked = checks.data?.some((check) => check.required && check.status === 'failed') ?? true;
  return (
    <div className="stack-24">
      <p className="supporting">
        Required checks must pass before you continue. The others matter for assistant computers, which you can set up
        later.
      </p>
      {checks.isPending && <Loading shape="rows" label="Checking this server…" page />}
      {checks.error && <Notice tone="error">{checks.error.message}</Notice>}
      {checks.data && (
        <ul className="list">
          {checks.data.map((check) => {
            const Icon = CHECK_ICON[check.status];
            return (
              <li key={check.id}>
                <div className="stack-8">
                  <span className="label">
                    {check.label} <span className="supporting">· {check.required ? 'Required' : 'Optional'}</span>
                  </span>
                  <span className="supporting">{check.detail}</span>
                </div>
                <span className={`status ${check.status}`}>
                  <Icon size={16} aria-hidden="true" />
                  {CHECK_WORD[check.status]}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {checks.data && blocked && <Notice tone="error">Fix the required checks above, then check again.</Notice>}
      <StepFooter onBack={onBack}>
        <Button onClick={() => checks.refetch()} busy={checks.isFetching}>
          Check again
        </Button>
        <Button variant="primary" onClick={onNext} disabled={blocked}>
          Create your account
        </Button>
      </StepFooter>
    </div>
  );
}

export function AccountStep({ onNext, onBack }: StepProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (password.length < 8) return setError('Use at least 8 characters for the password.');
    setBusy(true);
    setError(null);
    const result = await authClient.signUp.email(
      { name: name.trim(), email: email.trim(), password },
      { headers: { 'x-setup-token': setupToken.get() ?? '' } },
    );
    setBusy(false);
    if (result.error) return setError(authErrorText(result.error));
    onNext();
  };

  return (
    <form className="stack-24" onSubmit={submit} noValidate>
      <p className="supporting">
        This first account is the admin of the server. You add other people later; nobody can sign up on their own.
      </p>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="stack">
        <Field label="Your name">
          {(props) => (
            <input
              {...props}
              className="input"
              autoComplete="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
          )}
        </Field>
        <Field label="Email address" hint="You sign in with this address. No email is sent to it.">
          {(props) => (
            <input
              {...props}
              className="input"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          )}
        </Field>
        <Field label="Password" hint="At least 8 characters.">
          {(props) => (
            <input
              {...props}
              className="input"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          )}
        </Field>
      </div>
      <StepFooter onBack={onBack}>
        <Button type="submit" variant="primary" busy={busy} disabled={!name.trim() || !email.trim() || !password}>
          Create account
        </Button>
      </StepFooter>
    </form>
  );
}

// Two-step sign-in with an authenticator app, offered once the account exists.
// `required`: the server requires it, so there is no way to skip.
export function TwoStepStep({ onNext, required = false, inSettings = false }: StepProps & { required?: boolean }) {
  const [stage, setStage] = useState<'offer' | 'password' | 'scan' | 'done'>(required ? 'password' : 'offer');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<{ totpURI: string; backupCodes: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const secret = useMemo(() => (setup ? new URL(setup.totpURI).searchParams.get('secret') : null), [setup]);

  const start = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const result = await authClient.twoFactor.enable({ password });
    setBusy(false);
    if (result.error || !result.data || !('totpURI' in result.data)) return setError(authErrorText(result.error));
    setSetup(result.data);
    setStage('scan');
  };

  const verify = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const result = await authClient.twoFactor.verifyTotp({ code: code.trim() });
    setBusy(false);
    if (result.error) return setError(authErrorText(result.error));
    if (inSettings) onNext();
    else setStage('done');
  };

  if (stage === 'offer')
    return (
      <div className="stack-24">
        <p>
          Two-step sign-in asks for a code from an authenticator app each time you sign in, so a stolen password is not
          enough.{inSettings ? '' : ' You can also set it up later.'}
        </p>
        {inSettings ? (
          <div>
            <Button variant="primary" onClick={() => setStage('password')}>
              Set up two-step sign-in
            </Button>
          </div>
        ) : (
          <StepFooter>
            <Button variant="quiet" onClick={onNext}>
              Skip for now
            </Button>
            <Button variant="primary" onClick={() => setStage('password')}>
              Set up two-step sign-in
            </Button>
          </StepFooter>
        )}
      </div>
    );

  if (stage === 'password')
    return (
      <form className="stack-24" onSubmit={start} noValidate>
        <p>To confirm it’s you, enter your password.</p>
        {error && <Notice tone="error">{error}</Notice>}
        <Field label="Password">
          {(props) => (
            <input
              {...props}
              className="input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          )}
        </Field>
        <StepFooter onBack={required ? undefined : () => setStage('offer')}>
          <Button type="submit" variant="primary" busy={busy} disabled={!password}>
            Continue
          </Button>
        </StepFooter>
      </form>
    );

  if (stage === 'scan' && setup)
    return (
      <form className="stack-24" onSubmit={verify} noValidate>
        <div className="stack">
          <h2>1. Scan this code</h2>
          <p>Scan it with an authenticator app, such as Google Authenticator, Microsoft Authenticator or 1Password.</p>
          <div className="qr">
            <QRCodeSVG value={setup.totpURI} size={184} marginSize={4} title="Authenticator setup code" />
          </div>
          {secret && (
            <p className="supporting">
              Can’t scan it? Enter this key in the app: <span className="code">{secret}</span>
            </p>
          )}
        </div>
        <div className="stack">
          <h2>2. Save your recovery codes</h2>
          <p>If you lose your phone, each of these codes signs you in once. Keep them somewhere safe.</p>
          <pre className="card code">{setup.backupCodes.join('\n')}</pre>
        </div>
        <div className="stack">
          <h2>3. Enter the code from the app</h2>
          {error && <Notice tone="error">{error}</Notice>}
          <Field label="6-digit code">
            {(props) => (
              <input
                {...props}
                className="input"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
            )}
          </Field>
        </div>
        <StepFooter>
          {!required && (
            <Button variant="quiet" onClick={inSettings ? () => setStage('offer') : onNext}>
              {inSettings ? 'Cancel' : 'Skip for now'}
            </Button>
          )}
          <Button type="submit" variant="primary" busy={busy} disabled={code.trim().length < 6}>
            Turn on two-step sign-in
          </Button>
        </StepFooter>
      </form>
    );

  return (
    <div className="stack-24">
      <Notice tone="success">Two-step sign-in is on. You’ll enter a code from your app when you sign in.</Notice>
      <StepFooter>
        <Button variant="primary" onClick={onNext}>
          {required ? 'Continue' : 'Set up your server'}
        </Button>
      </StepFooter>
    </div>
  );
}

function timeZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return ['UTC'];
  }
}

export function ServerStep({ progress, onNext }: StepProps & { progress: SetupProgress }) {
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [name, setName] = useState(progress.serverName);
  const [timeZone, setTimeZone] = useState(progress.steps.server === 'done' ? progress.timeZone : browserZone);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const zones = useMemo(() => {
    const list = timeZones();
    return list.includes(timeZone) ? list : [timeZone, ...list];
  }, [timeZone]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PUT', '/api/setup/server', { name: name.trim(), timeZone });
      onNext();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stack-24" onSubmit={submit} noValidate>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="stack">
        <Field label="Server name" hint="People see this name when they sign in.">
          {(props) => (
            <input
              {...props}
              className="input"
              value={name}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field
          label="Default time zone"
          hint="Used for routines and times, unless a person or a space chooses another one."
        >
          {(props) => (
            <select
              {...props}
              className="select"
              value={timeZone}
              onChange={(event) => setTimeZone(event.target.value)}
            >
              {zones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone.replaceAll('_', ' ')}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <StepFooter>
        <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
          Save and continue
        </Button>
      </StepFooter>
    </form>
  );
}
