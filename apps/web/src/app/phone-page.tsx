import {
  PHONE_LINK_PATH,
  type PhoneApprovals,
  type PhoneApprovalsInput,
  type PhoneLink,
  type PhoneLinkState,
  type QuickNotes,
  type SignInState,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, QrCode } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useOutletContext } from 'react-router';
import { api, errorText } from '../api';
import { type VoiceChoice, voiceChoice } from '../chat/voice-typing';
import { Loading } from '../components/loading';
import { ConfirmDialog } from '../components/overlay';
import { Button, Field, Notice, PasswordInput, Switch } from '../components/ui';
import { OutLink } from '../i18n/links';
import { BigNumber } from '../pages/sign-in';
import { AiPermissionChoice } from '../phone/ai-permission';
import { type PhoneBridge, usePhone } from '../phone/bridge';
import { WatchSettingsSection } from '../phone/watch-settings';
import { SettingsPage } from './settings-pages';
import type { ShellContext } from './shell';

// In a browser: how to connect a phone. In the phone app: this phone's own settings.
export function PhonePage() {
  const { t } = useTranslation();
  const phone = usePhone();
  const { me } = useOutletContext<ShellContext>();
  return (
    <SettingsPage
      group="account"
      groupName={t('settings.groups.account')}
      title={t('settings.pages.account.phone')}
      intro={t('settings.phone.intro')}
    >
      {phone ? (
        <>
          <VoiceTypingChoice phone={phone} />
          <QuickNotesChoice />
          {phone.platform === 'ios' && <WatchSettingsSection key={me.user.id} phone={phone} userId={me.user.id} />}
          <AiPermissionChoice me={me} />
          <ApproveSignIns phone={phone} />
          <AppLock phone={phone} />
          <ThisPhone phone={phone} />
        </>
      ) : (
        <>
          <ConnectPhone />
          <QuickNotesChoice />
        </>
      )}
    </SettingsPage>
  );
}

const EVERY_MS = 2000;

// The code to download the app, closed at first: the page has the code that connects a phone too.
function GetApp({ url }: { url: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="card row-card">
      <div className="row-line">
        <span className="icon-tile">
          <QrCode size={18} aria-hidden="true" />
        </span>
        <span className="tight grow">
          <span className="label">{t('settings.phone.appTitle')}</span>
          <span className="supporting">{t('settings.phone.appText')}</span>
        </span>
        <Button aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {t(open ? 'settings.phone.hideCode' : 'settings.phone.showCode')}
          {open ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
        </Button>
      </div>
      <div id={id} className="stack app-code" hidden={!open}>
        <div className="qr">
          <QRCodeSVG value={url} size={184} marginSize={4} title={t('settings.phone.appQrTitle')} />
        </div>
        <p>
          <OutLink href={url}>{t('settings.phone.appOpen')}</OutLink>
        </p>
      </div>
    </div>
  );
}

// The QR code is good for one phone and a few minutes; a used or old one gives way to a new one while the page is open.
function ConnectPhone() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const link = useQuery({
    queryKey: ['phone-link'],
    queryFn: () => api<PhoneLink>('POST', '/api/phone-links'),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  const id = link.data?.id;
  // The remote address when the server has one: this page may be open at an address that works only at home.
  const address = link.data?.address ?? window.location.origin;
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
      {link.data && <GetApp url={link.data.downloadUrl} />}
      <h2 id="connect-phone">{t('settings.phone.connectTitle')}</h2>
      <p>{t('settings.phone.connectText')}</p>
      {allowed && <Notice tone="success">{t('settings.phone.allowed')}</Notice>}
      {link.isError ? (
        <Notice tone="error">{errorText(link.error)}</Notice>
      ) : link.data ? (
        <div className="qr">
          <QRCodeSVG
            value={`${address}${PHONE_LINK_PATH}#${link.data.code}`}
            size={184}
            marginSize={4}
            title={t('settings.phone.qrTitle')}
          />
        </div>
      ) : (
        <Loading label={t('settings.phone.qrLoading')} />
      )}
      {!link.isPending && (
        <>
          <div className="tight">
            <p className="supporting">{t('settings.phone.address')}</p>
            <p>
              <bdi dir="ltr">{address}</bdi>
            </p>
          </div>
          {address.startsWith('http:') && <Notice>{t('settings.phone.local')}</Notice>}
        </>
      )}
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

// How this phone writes down what the person says in the message box.
function VoiceTypingChoice({ phone }: { phone: PhoneBridge }) {
  const { t, i18n } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const [choice, setChoice] = useState(voiceChoice.get);
  const { data } = useQuery({
    queryKey: ['voice-languages'],
    queryFn: () => phone.call('voice-languages'),
    retry: false,
  });
  const change = (part: Partial<VoiceChoice>) => {
    const next = { ...choice, ...part };
    voiceChoice.set(next);
    setChoice(next);
  };
  const names = new Intl.DisplayNames([i18n.language], { type: 'language' });
  const name = (tag: string) => {
    try {
      return names.of(tag) ?? tag;
    } catch {
      return tag;
    }
  };
  // A model that the admin took away since counts as Automatic.
  const way = choice.way === 'model' && !me.dictation ? 'auto' : choice.way;
  const languages = (data?.languages ?? [])
    .map((tag) => ({ tag, name: name(tag) }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <section className="stack" aria-labelledby="voice-typing">
      <h2 id="voice-typing">{t('settings.phone.voice.title')}</h2>
      <p className="supporting">{t('settings.phone.voice.text')}</p>
      <div className="grid-2">
        <Field label={t('settings.phone.voice.way')} hint={t('settings.phone.voice.autoHint')}>
          {(props) => (
            <select
              {...props}
              className="select"
              value={way}
              onChange={(event) => change({ way: event.target.value as VoiceChoice['way'] })}
            >
              <option value="auto">{t('settings.phone.voice.auto')}</option>
              <option value="device">{t('settings.phone.voice.device')}</option>
              {me.dictation && <option value="model">{me.dictation}</option>}
            </select>
          )}
        </Field>
        {(way === 'device' || !me.dictation) && languages.length > 0 && (
          <Field label={t('settings.phone.voice.language')} hint={t('settings.phone.voice.languageHint')}>
            {(props) => (
              <select
                {...props}
                className="select"
                value={choice.language ?? ''}
                onChange={(event) => change({ language: event.target.value || null })}
              >
                <option value="">
                  {data
                    ? t('settings.phone.voice.ownNamed', { language: name(data.own) })
                    : t('settings.phone.voice.own')}
                </option>
                {languages.map((item) => (
                  <option key={item.tag} value={item.tag}>
                    {item.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
      </div>
    </section>
  );
}

// Who gets the notes that the person speaks to a phone without opening Yana. Applies at once, to all their phones.
function QuickNotesChoice() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { data } = useQuery({
    queryKey: ['quick-notes'],
    queryFn: () => api<QuickNotes>('GET', '/api/phone/quick-notes'),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = data?.spaces[0]?.assistants[0];
  // With one assistant there is nothing to choose.
  if (!data || !first || data.spaces.flatMap((space) => space.assistants).length < 2) return null;

  const change = async (to: string | null) => {
    setBusy(true);
    setError(null);
    try {
      client.setQueryData(['quick-notes'], await api<QuickNotes>('PUT', '/api/phone/quick-notes', { to }));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="stack">
      <Field label={t('settings.phone.notes.to')} hint={t('settings.phone.notes.text')}>
        {(props) => (
          <select
            {...props}
            className="select"
            value={data.to ?? ''}
            disabled={busy}
            onChange={(event) => void change(event.target.value || null)}
          >
            <option value="">{t('settings.phone.notes.first', { name: first.name })}</option>
            {data.spaces.map((space) => (
              <optgroup key={space.id} label={space.name}>
                {space.assistants.map((assistant) => (
                  <option key={assistant.id} value={assistant.id}>
                    {assistant.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
      </Field>
      {error && <Notice tone="error">{error}</Notice>}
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

// Yana's own lock on this phone. The app keeps it, not the server.
function AppLock({ phone }: { phone: PhoneBridge }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const lock = useQuery({ queryKey: ['app-lock'], queryFn: () => phone.call('lock'), retry: false });
  const [busy, setBusy] = useState(false);
  const [noLock, setNoLock] = useState(false);
  // An older app has none.
  if (!lock.data) return null;

  const change = async (on: boolean) => {
    setBusy(true);
    try {
      const { problem } = await phone.call('lock-set', on);
      setNoLock(problem === 'no-lock');
      if (!problem) client.setQueryData(['app-lock'], { on });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="stack" aria-label={t('settings.phone.lock')}>
      <Switch
        label={t('settings.phone.lock')}
        description={t('settings.phone.lockText')}
        checked={lock.data.on}
        busy={busy}
        onChange={(on) => void change(on)}
      />
      {noLock && <Notice tone="error">{t('settings.phone.approveNoLock')}</Notice>}
    </section>
  );
}

function ThisPhone({ phone }: { phone: PhoneBridge }) {
  const { t } = useTranslation();
  return (
    <section className="stack" aria-labelledby="phone-server">
      <h2 id="phone-server">{t('settings.phone.server')}</h2>
      <p>
        <bdi dir="ltr">{window.location.origin}</bdi>
      </p>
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
