import type { ApprovalAsked, SignInState } from '@app/contracts';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { ApiError, api, errorText } from '../api';
import { showDeviceLanguage } from '../app/account-language';
import { authClient, authErrorText } from '../auth';
import { AuthFrame } from '../components/auth-frame';
import { Loading } from '../components/loading';
import { TextToggle } from '../components/overlay';
import { Button, Field, Notice, PasswordInput } from '../components/ui';
import { useSession, useSetupStatus } from '../hooks';
import { showLook } from '../look';
import { usePhone } from '../phone/bridge';

export function SignInPage() {
  const { t } = useTranslation();
  const status = useSetupStatus();
  const session = useSession();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const next = params.get('next')?.startsWith('/') ? (params.get('next') ?? '/') : '/';
  const [stage, setStage] = useState<'password' | 'code' | 'backup' | 'phone'>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState<ApprovalAsked>(null);
  // Whether a phone answered the first question, so that it can be asked again.
  const [hasPhone, setHasPhone] = useState(false);
  const [trustDevice, setTrustDevice] = useState(false);
  const phone = usePhone();
  const signedOut = !session.pending && !session.failed && !session.user;
  useEffect(() => {
    if (!signedOut) return;
    void showDeviceLanguage();
    showLook('sky');
  }, [signedOut]);

  if (status.isPending || session.pending) return <Loading label={t('signIn.loading')} page />;
  if (status.data?.state === 'needs-admin') return <Navigate to="/" replace />;
  if (session.user && stage === 'password') return <Navigate to={next} replace />;

  const done = async () => {
    await session.refetch();
    navigate(next, { replace: true });
  };

  const signIn = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const result = await authClient.signIn.email({ email, password });
    setBusy(false);
    if (result.error) return setError(authErrorText(result.error));
    if ((result.data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) return askPhone(true);
    await done();
  };

  // A phone of the person that approves sign-ins takes the place of the code; without one the code is asked as ever.
  const askPhone = async (first: boolean) => {
    setBusy(true);
    setError(null);
    const answer = await api<{ asked: ApprovalAsked }>('POST', '/api/sign-in/approval').catch(() => ({ asked: null }));
    setBusy(false);
    setAsked(answer.asked);
    if (answer.asked) setHasPhone(true);
    else if (!first) return setError(t('signIn.phoneNone'));
    setStage(answer.asked ? 'phone' : 'code');
  };

  const verify = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const result =
      stage === 'code'
        ? await authClient.twoFactor.verifyTotp({ code: code.trim(), trustDevice })
        : await authClient.twoFactor.verifyBackupCode({ code: code.trim(), trustDevice });
    setBusy(false);
    if (result.error) return setError(authErrorText(result.error));
    await done();
  };

  const trust = (
    <label className="check">
      <input type="checkbox" checked={trustDevice} onChange={(event) => setTrustDevice(event.target.checked)} />
      <span>{t(phone ? 'signIn.trustHere' : 'signIn.trust')}</span>
    </label>
  );

  if (stage === 'phone' && asked)
    return (
      <AuthFrame title={t('signIn.phoneTitle')} text={t('signIn.phoneText')}>
        <div className="stack">
          <BigNumber label={t('signIn.phoneNumber')} number={asked.number} />
          <WaitForYes
            path="/api/sign-in/approval/check"
            body={{ secret: asked.secret, trustDevice }}
            onAnswer={(state) => {
              if (state === 'allowed') return void done();
              setError(t(state === 'refused' ? 'signIn.phoneRefused' : 'signIn.phoneEnded'));
              if (state === 'refused') setHasPhone(false);
              setStage('code');
            }}
          />
          {trust}
          <Button variant="quiet" onClick={() => setStage('code')}>
            {t('signIn.useCode')}
          </Button>
        </div>
      </AuthFrame>
    );

  return (
    <AuthFrame
      title={t(stage === 'password' ? 'signIn.title' : stage === 'code' ? 'signIn.codeTitle' : 'signIn.recoveryTitle')}
      text={
        stage === 'password'
          ? status.data && t('signIn.to', { server: status.data.serverName })
          : t(stage === 'code' ? 'signIn.codeHint' : 'signIn.recoveryHint')
      }
      below={stage === 'password' && <Below />}
    >
      {stage === 'password' ? (
        <form className="stack" onSubmit={signIn} noValidate>
          {error && <Notice tone="error">{error}</Notice>}
          <Field label={t('signIn.email')}>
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
          <Field label={t('signIn.password')}>
            {(props) => (
              <PasswordInput
                {...props}
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            )}
          </Field>
          <Button type="submit" variant="primary" busy={busy}>
            {t('signIn.submit')}
          </Button>
        </form>
      ) : (
        <form className="stack" onSubmit={verify} noValidate>
          {error && <Notice tone="error">{error}</Notice>}
          <Field label={stage === 'code' ? t('signIn.codeLabel') : t('signIn.recoveryLabel')}>
            {(props) => (
              <input
                {...props}
                className="input"
                inputMode={stage === 'code' ? 'numeric' : 'text'}
                autoComplete="one-time-code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                required
              />
            )}
          </Field>
          {trust}
          <Button type="submit" variant="primary" busy={busy}>
            {t('signIn.verify')}
          </Button>
          {hasPhone && (
            <Button variant="quiet" onClick={() => void askPhone(false)}>
              {t('signIn.phoneUse')}
            </Button>
          )}
          <Button
            variant="quiet"
            onClick={() => {
              setCode('');
              setError(null);
              setStage(stage === 'code' ? 'backup' : 'code');
            }}
          >
            {stage === 'code' ? t('signIn.useRecovery') : t('signIn.useApp')}
          </Button>
        </form>
      )}
    </AuthFrame>
  );
}

// The number that stands on both devices, so that a person says yes to their own sign-in only.
export function BigNumber({ label, number }: { label: string; number: string }) {
  return (
    <p className="centered">
      <span className="visually-hidden">{label}: </span>
      <strong className="user-code">{number}</strong>
    </p>
  );
}

const EVERY_MS = 2000;

// Asks the server until the other device has answered, or until there is no answer to come.
export function WaitForYes({
  path,
  body,
  onAnswer,
}: {
  path: string;
  body: object;
  onAnswer: (state: Exclude<SignInState, 'waiting'>) => void;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const newest = useRef({ body, onAnswer });
  newest.current = { body, onAnswer };
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      try {
        const { state } = await api<{ state: SignInState }>('POST', path, newest.current.body);
        if (stopped) return;
        setError(null);
        if (state !== 'waiting') return newest.current.onAnswer(state);
      } catch (cause) {
        if (stopped) return;
        if (cause instanceof ApiError && cause.status === 401) return newest.current.onAnswer('ended');
        setError(errorText(cause));
      }
      timer = setTimeout(ask, EVERY_MS);
    };
    timer = setTimeout(ask, EVERY_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [path]);
  return error ? (
    <Notice tone="error">{error}</Notice>
  ) : (
    <p className="supporting centered">{t('signIn.phoneWaiting')}</p>
  );
}

function Below() {
  const { t } = useTranslation();
  const phone = usePhone();
  return (
    <>
      <ForgotPassword />
      {phone && (
        <Button variant="quiet" onClick={() => void phone.call('change-server')}>
          {t('signIn.changeServer')}
        </Button>
      )}
    </>
  );
}

// Who can reset a lost password, and how the admin does it.
function ForgotPassword() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="stack-8 auth-help">
      <TextToggle label={t('signIn.forgotTitle')} expanded={open} controls={id} onClick={() => setOpen(!open)} />
      <div id={id} className="stack-8" hidden={!open}>
        <p className="supporting">{t('signIn.forgot')}</p>
        <p className="supporting">
          <Trans
            i18nKey="signIn.forgotAdmin"
            components={{ code: <code className="server-command" dir="ltr" />, word: <span /> }}
          />
        </p>
      </div>
    </div>
  );
}
