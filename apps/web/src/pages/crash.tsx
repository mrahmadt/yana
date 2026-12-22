import { useTranslation } from 'react-i18next';
import { Button, Logo } from '../components/ui';

// Shown in place of the app when a screen fails while drawing. The error itself is in the browser's console.
export function CrashPage() {
  const { t } = useTranslation();
  return (
    <main className="auth-frame">
      <Logo />
      <div className="stack">
        <h1>{t('common.failed')}</h1>
        <div>
          <Button variant="primary" onClick={() => window.location.reload()}>
            {t('app.reload')}
          </Button>
        </div>
      </div>
    </main>
  );
}
