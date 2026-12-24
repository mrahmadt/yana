import { type FormEvent, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { authClient, authErrorText } from '../auth';
import { AuthFrame } from '../components/auth-frame';
import { Loading } from '../components/loading';
import { TextToggle } from '../components/overlay';
import { Button, Field, Notice, PasswordInput } from '../components/ui';
import { useSession, useSetupStatus } from '../hooks';
import { usePhone } from '../phone/bridge';

export function SignInPage() {
  const { t } = useTranslation();
  const status = useSetupStatus();
  const session = useSession();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const next = params.get('next')?.startsWith('/') ? (params.get('next') ?? '/') : '/';
  const [stage, setStage] = useState<'password' | 'code' | 'backup'>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    if ((result.data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) return setStage('code');
    await done();
  };

  const verify = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const result =
      stage === 'code'
        ? await authClient.twoFactor.verifyTotp({ code: code.trim() })
        : await authClient.twoFactor.verifyBackupCode({ code: code.trim() });
    setBusy(false);
    if (result.error) return setError(authErrorText(result.error));
    await done();
  };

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
          <Button type="submit" variant="primary" busy={busy}>
            {t('signIn.verify')}
          </Button>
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
