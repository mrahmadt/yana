import { useTranslation } from 'react-i18next';
import { AuthFrame } from '../components/auth-frame';
import { Button } from '../components/ui';

// Shown in place of the app when a screen fails while drawing. The error itself is in the browser's console.
export function CrashPage() {
  const { t } = useTranslation();
  return (
    <AuthFrame title={t('common.failedTitle')} text={t('app.crashText')}>
      <Button variant="primary" onClick={() => window.location.reload()}>
        {t('app.reload')}
      </Button>
    </AuthFrame>
  );
}
