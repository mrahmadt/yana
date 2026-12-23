import { useTranslation } from 'react-i18next';
import { AuthFrame } from '../components/auth-frame';

// Nobody has an account yet: the admin opens the private setup link.
export function NeedsSetupLink() {
  const { t } = useTranslation();
  return (
    <AuthFrame title={t('needsSetup.title')} text={t('needsSetup.text')}>
      <p className="supporting">{t('needsSetup.newLink')}</p>
      {/* i18next-instrument-ignore: a command, not text */}
      <pre className="card code">docker compose exec server yana setup-link</pre>
    </AuthFrame>
  );
}
