import { CheckCircle2 } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker } from 'react-router';
import { bottomBar } from './bottom-bar';
import { ConfirmDialog } from './overlay';
import { Button, Notice } from './ui';

// The end of a settings form: Save, and beside it whether the form has unsaved changes or was just saved. It stays in
// view while the form scrolls. Leaving the page with unsaved changes asks first; one page has one save bar.
// `disabled`: when Save is off, unless it is off just because nothing changed. `onSave`: for a form without a submit.
export function SaveBar({
  dirty,
  saved,
  busy,
  error,
  disabled = !dirty,
  label,
  onSave,
}: {
  dirty: boolean;
  saved: boolean;
  busy: boolean;
  error?: string | null;
  disabled?: boolean;
  label?: string;
  onSave?: () => void;
}) {
  const { t } = useTranslation();
  // The app's own redirects replace the page, as after a delete: they are not held.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation, historyAction }) =>
      dirty && historyAction !== 'REPLACE' && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (!dirty) return;
    const hold = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', hold);
    return () => window.removeEventListener('beforeunload', hold);
  }, [dirty]);
  return (
    <>
      <div ref={bottomBar} className="save-bar">
        {error && <Notice tone="error">{error}</Notice>}
        <div className="save-bar-row">
          <Button
            type={onSave ? 'button' : 'submit'}
            variant="primary"
            busy={busy}
            disabled={disabled}
            onClick={onSave}
          >
            {label ?? t('common.save')}
          </Button>
          <span role="status">
            {dirty ? (
              <span className="supporting">{t('saveBar.unsaved')}</span>
            ) : (
              saved && (
                <span className="status passed">
                  <CheckCircle2 size={16} aria-hidden="true" />
                  {t('settings.saved')}
                </span>
              )
            )}
          </span>
        </div>
      </div>
      <ConfirmDialog
        open={blocker.state === 'blocked'}
        title={t('saveBar.leaveTitle')}
        body={<p>{t('saveBar.leaveText')}</p>}
        cancelLabel={t('saveBar.keep')}
        confirmLabel={t('saveBar.discard')}
        onConfirm={() => blocker.proceed?.()}
        onClose={() => blocker.reset?.()}
      />
    </>
  );
}
