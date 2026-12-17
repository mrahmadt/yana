import { useTranslation } from 'react-i18next';
import { Logo } from '../components/ui';

// Nobody has an account yet: the admin opens the private setup link.
export function NeedsSetupLink() {
  const { t } = useTranslation();
  return (
    <main className="auth-frame">
      <Logo />
      <div className="stack">
        <h1>{t('needsSetup.title')}</h1>
        <p>{t('needsSetup.text')}</p>
        <p className="supporting">{t('needsSetup.newLink')}</p>
        {/* i18next-instrument-ignore: a command, not text */}
        <pre className="card code">docker compose exec server yana setup-link</pre>
      </div>
    </main>
  );
}
