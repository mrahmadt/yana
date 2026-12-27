import type { PhoneLinkRead } from '@app/contracts';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate } from 'react-router';
import { api, errorText } from '../api';
import { AuthFrame } from '../components/auth-frame';
import { Loading } from '../components/loading';
import { Button, Notice } from '../components/ui';
import { useSession } from '../hooks';
import { usePhone } from '../phone/bridge';
import { BigNumber, WaitForYes } from './sign-in';

// Where the QR code of Settings › Mobile app leads (`PHONE_LINK_PATH`): the phone app signs in without a password, once
// the computer that shows the code allows it.
export function ConnectPhonePage() {
  const { t } = useTranslation();
  const phone = usePhone();
  const session = useSession();
  const navigate = useNavigate();
  const [read, setRead] = useState<PhoneLinkRead | 'ended' | 'refused'>(null);
  const [error, setError] = useState<string | null>(null);
  // The code is good once, and React runs an effect twice while Yana is developed.
  const asked = useRef(false);
  const signedIn = Boolean(session.user);
  const ready = Boolean(phone) && !session.pending && !signedIn;

  useEffect(() => {
    if (!ready || asked.current) return;
    asked.current = true;
    const code = window.location.hash.slice(1);
    window.history.replaceState(null, '', window.location.pathname);
    api<{ read: PhoneLinkRead }>('POST', '/api/sign-in/phone-link', { code })
      .then((answer) => setRead(answer.read ?? 'ended'))
      .catch((cause) => {
        setError(errorText(cause));
        setRead('ended');
      });
  }, [ready]);

  if (session.pending) return <Loading label={t('signIn.loading')} page />;
  if (signedIn) return <Navigate to="/" replace />;
  if (!phone) return <AuthFrame title={t('signIn.linkBrowserTitle')} text={t('signIn.linkBrowserText')} />;
  if (read === null) return <Loading label={t('signIn.loading')} page />;
  if (typeof read === 'object')
    return (
      <AuthFrame title={t('signIn.linkTitle')} text={t('signIn.linkText')}>
        <BigNumber label={t('signIn.linkNumber')} number={read.number} />
        <WaitForYes
          path="/api/sign-in/phone-link/check"
          body={{ secret: read.secret }}
          onAnswer={async (state) => {
            if (state !== 'allowed') return setRead(state);
            await session.refetch();
            navigate('/', { replace: true });
          }}
        />
      </AuthFrame>
    );
  return (
    <AuthFrame title={t('signIn.linkEndedTitle')}>
      <Notice tone="error">{error ?? t(read === 'refused' ? 'signIn.linkRefused' : 'signIn.linkEnded')}</Notice>
      <Button variant="primary" onClick={() => void phone.call('change-server')}>
        {t('signIn.linkScan')}
      </Button>
      <Button variant="quiet" onClick={() => navigate('/sign-in', { replace: true })}>
        {t('signIn.linkPassword')}
      </Button>
    </AuthFrame>
  );
}
