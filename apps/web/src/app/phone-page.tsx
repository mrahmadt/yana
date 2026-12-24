import {
  PHONE_LINK_PATH,
  type PhoneApprovals,
  type PhoneApprovalsInput,
  type PhoneLink,
  type PhoneLinkState,
  type SignInState,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useOutletContext } from 'react-router';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { ConfirmDialog } from '../components/overlay';
import { Button, Field, Notice, PasswordInput } from '../components/ui';
import { OutLink } from '../i18n/links';
import { BigNumber } from '../pages/sign-in';
import { type PhoneBridge, usePhone } from '../phone/bridge';
import { SettingsPage } from './settings-pages';
import type { ShellContext } from './shell';

// In a browser: how to connect a phone. In the phone app: this phone's own settings.
export function PhonePage() {
  const { t } = useTranslation();
  const phone = usePhone();
  return (
    <SettingsPage
      group="account"
      groupName={t('settings.groups.account')}
      title={t('settings.pages.account.phone')}
      intro={t('settings.phone.intro')}
    >
      {phone ? (
        <>
          <ApproveSignIns phone={phone} />
          <ThisPhone phone={phone} />
        </>
      ) : (
        <ConnectPhone />
      )}
    </SettingsPage>
  );
}

const EVERY_MS = 2000;

// The QR code is good for one phone and a few minutes; a used or old one gives way to a new one while the page is open.
function ConnectPhone() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { origin, protocol } = window.location;
  const link = useQuery({
    queryKey: ['phone-link'],
    queryFn: () => api<PhoneLink>('POST', '/api/phone-links'),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  const id = link.data?.id;
  const { data: now } = useQuery({
    queryKey: ['phone-link', id],
    queryFn: () => api<PhoneLinkState>('GET', `/api/phone-links/${id}`),
    enabled: Boolean(id),
    refetchInterval: EVERY_MS,
    gcTime: 0,
  });
  const [allowed, setAllowed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const phone = now?.state === 'waiting' ? now.phone : null;

  useEffect(() => {
    if (now && now.state !== 'waiting') void client.resetQueries({ queryKey: ['phone-link'], exact: true });
  }, [now, client]);

  const answer = async (allow: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { state } = await api<{ state: SignInState }>('POST', `/api/phone-links/${id}/answer`, { allow });
      setAllowed(state === 'allowed');
      await client.resetQueries({ queryKey: ['phone-link'], exact: true });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="stack" aria-labelledby="connect-phone">
      <h2 id="connect-phone">{t('settings.phone.connectTitle')}</h2>
      <p>{t('settings.phone.connectText')}</p>
      {allowed && <Notice tone="success">{t('settings.phone.allowed')}</Notice>}
      {link.isError ? (
        <Notice tone="error">{errorText(link.error)}</Notice>
      ) : link.data ? (
        <div className="qr">
          <QRCodeSVG
            value={`${origin}${PHONE_LINK_PATH}#${link.data.code}`}
            size={184}
            marginSize={4}
            title={t('settings.phone.qrTitle')}
          />
        </div>
      ) : (
        <Loading label={t('settings.phone.qrLoading')} />
      )}
      <div className="tight">
        <p className="supporting">{t('settings.phone.address')}</p>
        <p dir="ltr">{origin}</p>
      </div>
      {protocol === 'http:' && <Notice>{t('settings.phone.local')}</Notice>}
      <ConfirmDialog
        open={!!phone}
        title={t('settings.phone.allowTitle')}
        body={
          <>
            <p>{t('settings.phone.allowText')}</p>
            <BigNumber label={t('settings.phone.allowNumber')} number={phone?.number ?? ''} />
            {error && <Notice tone="error">{error}</Notice>}
          </>
        }
        variant="primary"
        confirmLabel={t('settings.phone.allow')}
        cancelLabel={t('settings.phone.refuse')}
        busy={busy}
        onConfirm={() => void answer(true)}
        onClose={() => void answer(false)}
      />
    </section>
  );
}

// Signing in elsewhere with a yes on this phone. The app asks the person to unlock the phone for each one.
function ApproveSignIns({ phone }: { phone: PhoneBridge }) {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const client = useQueryClient();
  const approvals = useQuery({
    queryKey: ['phone-approvals'],
    queryFn: () => api<PhoneApprovals>('GET', '/api/phone/approvals'),
  });
  const [confirming, setConfirming] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const on = approvals.data?.on ?? false;

  const change = async (body: PhoneApprovalsInput) => {
    setBusy(true);
    setError(null);
    try {
      if (body.on) {
        const allowed = await phone.call('approve-allow').catch(() => null);
        if (!allowed) return setError(t('settings.phone.approveOld'));
        if (allowed.problem === 'no-lock') return setError(t('settings.phone.approveNoLock'));
        if (allowed.problem) return;
      }
      client.setQueryData(['phone-approvals'], await api<PhoneApprovals>('PUT', '/api/phone/approvals', body));
      setConfirming(false);
      setPassword('');
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="stack" aria-labelledby="approve-sign-ins">
      <div className="row spread">
        <h2 id="approve-sign-ins">{t('settings.phone.approveTitle')}</h2>
        {approvals.data && (
          <span className={`status ${on ? 'passed' : 'muted'}`}>
            {t(on ? 'settings.security.twoStep.on' : 'settings.security.twoStep.off')}
          </span>
        )}
      </div>
      <p className="supporting">{t('settings.phone.approveText')}</p>
      {approvals.isError && <Notice tone="error">{errorText(approvals.error)}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {!me.user.twoFactorEnabled ? (
        <>
          <p className="supporting">{t('settings.phone.approveNeeds')}</p>
          <div>
            <Link className="button secondary" to="/settings/account/security">
              {t('settings.phone.approveSetUp')}
            </Link>
          </div>
        </>
      ) : confirming ? (
        <form
          className="stack"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void change({ on: true, password });
          }}
        >
          <Field label={t('settings.phone.approvePassword')} hint={t('settings.phone.approvePasswordHint')}>
            {(props) => (
              <PasswordInput
                {...props}
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            )}
          </Field>
          <div className="row">
            <Button variant="quiet" onClick={() => setConfirming(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" busy={busy} disabled={!password}>
              {t('settings.phone.approveOn')}
            </Button>
          </div>
        </form>
      ) : (
        approvals.data && (
          <div>
            <Button busy={busy} onClick={() => (on ? void change({ on: false }) : setConfirming(true))}>
              {t(on ? 'settings.phone.approveOff' : 'settings.phone.approveOn')}
            </Button>
          </div>
        )
      )}
    </section>
  );
}

function ThisPhone({ phone }: { phone: PhoneBridge }) {
  const { t } = useTranslation();
  return (
    <section className="stack" aria-labelledby="phone-server">
      <h2 id="phone-server">{t('settings.phone.server')}</h2>
      <p dir="ltr">{window.location.origin}</p>
      <div>
        <Button onClick={() => void phone.call('change-server')}>{t('settings.phone.changeServer')}</Button>
      </div>
      <p className="supporting">{t('settings.phone.changeText')}</p>
      <p className="row supporting">
        <OutLink href="https://yana-assistants.com/privacy">{t('settings.phone.privacy')}</OutLink>
        <OutLink href="https://yana-assistants.com/terms">{t('settings.phone.terms')}</OutLink>
      </p>
    </section>
  );
}
