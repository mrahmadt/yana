import type { SetupProgress, SystemCheck } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, MessageCircle, Server, Sparkles, XCircle } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { type FormEvent, useId, useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api, errorText, setupToken } from '../api';
import { authClient, authErrorText } from '../auth';
import { Kite } from '../components/kite';
import { Loading } from '../components/loading';
import { Button, Field, Notice, PasswordInput } from '../components/ui';
import { StepFooter, type StepProps } from './footer';

// Three of the brand's assistants, over the welcome.
export const WelcomeKites = () => (
  <div className="row welcome-kites">
    {['diamond-sky', 'delta-meadow', 'round-saffron'].map((kite) => (
      <Kite key={kite} kite={kite} size="large" />
    ))}
  </div>
);

const WELCOME_PARTS = [
  { id: 'server', Icon: Server, tone: 'information', needed: true },
  { id: 'ai', Icon: Sparkles, tone: 'warning', needed: false },
  { id: 'assistant', Icon: MessageCircle, tone: 'success', needed: false },
] as const;

export function WelcomeStep({ onNext }: StepProps) {
  const { t } = useTranslation();
  return (
    <>
      <p className="supporting">{t('setup.basics.welcome.intro')}</p>
      <ol className="card row-card">
        {WELCOME_PARTS.map(({ id, Icon, tone, needed }, at) => (
          <li key={id} className="row-line">
            <span className="icon-tile" data-tone={tone}>
              <Icon size={18} aria-hidden="true" />
            </span>
            <span className="tight grow">
              <span className="label">
                {t('setup.basics.welcome.part', { number: at + 1, name: t(`setup.page.parts.${id}`) })}
              </span>
              <span className="supporting">{t(`setup.basics.welcome.parts.${id}`)}</span>
            </span>
            <span className="supporting">
              {t(needed ? 'setup.basics.welcome.needed' : 'setup.basics.welcome.canWait')}
            </span>
          </li>
        ))}
      </ol>
      <Checks onNext={onNext} />
      <div>
        <a className="supporting" href="https://github.com/mrahmadt/yana" target="_blank" rel="noreferrer">
          {t('setup.basics.welcome.github')}
        </a>
      </div>
    </>
  );
}

const CHECK_ICON = { passed: CheckCircle2, failed: XCircle, warning: AlertTriangle };
const CHECK_WORD = {
  passed: 'setup.basics.checks.passed',
  failed: 'setup.basics.checks.failed',
  warning: 'setup.basics.checks.warning',
} as const;

function Checks({ onNext }: StepProps) {
  const { t } = useTranslation();
  const checks = useQuery({
    queryKey: ['setup', 'checks'],
    queryFn: () => api<SystemCheck[]>('GET', '/api/setup/checks'),
  });
  const required = checks.data?.filter((check) => check.required);
  const blocked = !required?.length || required.some((check) => check.status !== 'passed');
  return (
    <div className="stack-24">
      <div className="stack-8">
        <h2>{t('setup.basics.checks.title')}</h2>
        <p className="supporting">{t('setup.basics.checks.intro')}</p>
      </div>
      {checks.isPending && <Loading shape="rows" label={t('setup.basics.checks.loading')} page />}
      {checks.error && <Notice tone="error">{checks.error.message}</Notice>}
      {checks.data && (
        <ul className="list">
          {checks.data.map((check) => {
            const Icon = CHECK_ICON[check.status];
            return (
              <li key={check.id}>
                <div className="stack-8">
                  <span className="label">
                    {check.label}{' '}
                    <span className="supporting">
                      · {check.required ? t('setup.basics.checks.required') : t('setup.basics.checks.optional')}
                    </span>
                  </span>
                  <span className="supporting" dir="auto">
                    {check.detail}
                  </span>
                </div>
                <span className={`status ${check.status}`}>
                  <Icon size={16} aria-hidden="true" />
                  {t(CHECK_WORD[check.status])}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {checks.data && blocked && <Notice tone="error">{t('setup.basics.checks.blocked')}</Notice>}
      <StepFooter>
        <Button onClick={() => checks.refetch()} busy={checks.isFetching}>
          {t('setup.basics.checks.again')}
        </Button>
        <Button variant="primary" onClick={onNext} disabled={blocked || checks.isFetching || !!checks.error}>
          {t('setup.basics.checks.next')}
        </Button>
      </StepFooter>
    </div>
  );
}

export function AccountStep({ onNext, onBack }: StepProps) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (password.length < 8) return setError(t('setup.basics.account.passwordShort'));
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
      <p className="supporting">{t('setup.basics.account.intro')}</p>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="stack">
        <Field label={t('setup.basics.account.name')}>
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
        <Field label={t('setup.basics.account.email')} hint={t('setup.basics.account.emailHint')}>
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
        <Field label={t('setup.basics.account.password')} hint={t('setup.basics.account.passwordHint')}>
          {(props) => (
            <PasswordInput
              {...props}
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
          {t('setup.basics.account.submit')}
        </Button>
      </StepFooter>
    </form>
  );
}

// Two-step sign-in with an authenticator app, offered once the account exists.
// `required`: the server requires it, so there is no way to skip.
export function TwoStepStep({ onNext, required = false, inSettings = false }: StepProps & { required?: boolean }) {
  const { t } = useTranslation();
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
        <p>{inSettings ? t('setup.basics.twoStep.offer') : t('setup.basics.twoStep.offerLater')}</p>
        {inSettings ? (
          <div>
            <Button variant="primary" onClick={() => setStage('password')}>
              {t('setup.basics.twoStep.start')}
            </Button>
          </div>
        ) : (
          <StepFooter>
            <Button variant="quiet" onClick={onNext}>
              {t('setup.basics.twoStep.skip')}
            </Button>
            <Button variant="primary" onClick={() => setStage('password')}>
              {t('setup.basics.twoStep.start')}
            </Button>
          </StepFooter>
        )}
      </div>
    );

  if (stage === 'password')
    return (
      <form className="stack-24" onSubmit={start} noValidate>
        <p>{t('setup.basics.twoStep.confirm')}</p>
        {error && <Notice tone="error">{error}</Notice>}
        <Field label={t('setup.basics.twoStep.password')}>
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
            {t('setup.basics.twoStep.continue')}
          </Button>
        </StepFooter>
      </form>
    );

  if (stage === 'scan' && setup)
    return (
      <form className="stack-24" onSubmit={verify} noValidate>
        <div className="stack">
          <h2>{t('setup.basics.twoStep.scanTitle')}</h2>
          <p>{t('setup.basics.twoStep.scanText')}</p>
          <div className="qr">
            <QRCodeSVG value={setup.totpURI} size={184} marginSize={4} title={t('setup.basics.twoStep.qrTitle')} />
          </div>
          {secret && (
            <p className="supporting">
              <Trans
                i18nKey="setup.basics.twoStep.manualKey"
                values={{ secret }}
                components={{ code: <span className="code" /> }}
              />
            </p>
          )}
        </div>
        <div className="stack">
          <h2>{t('setup.basics.twoStep.recoveryTitle')}</h2>
          <p>{t('setup.basics.twoStep.recoveryText')}</p>
          <pre className="card code">{setup.backupCodes.join('\n')}</pre>
        </div>
        <div className="stack">
          <h2>{t('setup.basics.twoStep.codeTitle')}</h2>
          {error && <Notice tone="error">{error}</Notice>}
          <Field label={t('setup.basics.twoStep.codeLabel')}>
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
              {inSettings ? t('common.cancel') : t('setup.basics.twoStep.skip')}
            </Button>
          )}
          <Button type="submit" variant="primary" busy={busy} disabled={code.trim().length < 6}>
            {t('setup.basics.twoStep.turnOn')}
          </Button>
        </StepFooter>
      </form>
    );

  return (
    <div className="stack-24">
      <Notice tone="success">{t('setup.basics.twoStep.done')}</Notice>
      <StepFooter>
        <Button variant="primary" onClick={onNext}>
          {required ? t('setup.basics.twoStep.continue') : t('setup.basics.twoStep.next')}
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

export function ServerStep({ progress, onNext, onBack }: StepProps & { progress: SetupProgress }) {
  const { t } = useTranslation();
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [name, setName] = useState(progress.serverName);
  const [analytics, setAnalytics] = useState(progress.analytics);
  const analyticsHint = useId();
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
      await api('PUT', '/api/setup/server', { name: name.trim(), timeZone, analytics });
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
        <Field label={t('setup.basics.server.name')} hint={t('setup.basics.server.nameHint')}>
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
        <Field label={t('setup.basics.server.timeZone')} hint={t('setup.basics.server.timeZoneHint')}>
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
      <div className="stack-8">
        <label className="check">
          <input
            type="checkbox"
            checked={analytics}
            aria-describedby={analyticsHint}
            onChange={(event) => setAnalytics(event.target.checked)}
          />
          <span>{t('setup.basics.server.analytics')}</span>
        </label>
        <p className="supporting" id={analyticsHint}>
          {t('setup.basics.server.analyticsHint')}
        </p>
      </div>
      <div className="stack">
        <div className="stack-8">
          <span className="label">{t('setup.basics.server.address')}</span>
          <p>
            <bdi className="code" dir="ltr">
              {progress.publicUrl}
            </bdi>
          </p>
        </div>
        <div className="stack-8">
          <span className="label">{t('setup.basics.server.backupDir')}</span>
          <p>
            <bdi className="code" dir="ltr">
              {progress.backupDir}
            </bdi>
          </p>
          {progress.backupDir === './backups' && <p className="supporting">{t('setup.basics.server.backupHint')}</p>}
        </div>
      </div>
      <StepFooter onBack={onBack}>
        <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
          {t('setup.basics.server.submit')}
        </Button>
      </StepFooter>
    </form>
  );
}
