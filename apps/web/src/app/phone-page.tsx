import { QRCodeSVG } from 'qrcode.react';
import { useTranslation } from 'react-i18next';
import { Button, Notice } from '../components/ui';
import { OutLink } from '../i18n/links';
import { type PhoneBridge, usePhone } from '../phone/bridge';
import { SettingsPage } from './settings-pages';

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
      {phone ? <ThisPhone phone={phone} /> : <ConnectPhone />}
    </SettingsPage>
  );
}

function ConnectPhone() {
  const { t } = useTranslation();
  const { origin, protocol } = window.location;
  return (
    <section className="stack" aria-labelledby="connect-phone">
      <h2 id="connect-phone">{t('settings.phone.connectTitle')}</h2>
      <p>{t('settings.phone.connectText')}</p>
      <div className="qr">
        <QRCodeSVG value={origin} size={184} marginSize={4} title={t('settings.phone.qrTitle')} />
      </div>
      <p dir="ltr">{origin}</p>
      {protocol === 'http:' && <Notice>{t('settings.phone.local')}</Notice>}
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
