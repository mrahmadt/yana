import type { ManagedInstallation, ManagedPolicy } from '@app/contracts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { commaList, isolate } from '../i18n/format';

// A release can declare one installation key. Only a newly typed value enters the browser.
export function ManagedKey({
  settings,
  name,
  edit,
}: {
  settings: ManagedPolicy['settings'];
  name: string;
  edit?: { row: ManagedInstallation; publisher: string; replacing?: boolean; refresh: () => Promise<unknown> };
}) {
  const { t, i18n } = useTranslation();
  const [mode, setMode] = useState<'enter' | 'remove'>();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = settings && Object.values(settings)[0];
  if (!field) return null;
  const language = i18n.language === 'ar' || i18n.language === 'es' ? i18n.language : 'en';
  const label = field.label[language];
  const state = edit?.row.keyState;
  const action = state === 'missing' ? t('plugins.managed.addKey') : t('plugins.managed.replaceKey');
  const close = () => {
    setMode(undefined);
    setValue('');
    setError('');
  };
  const save = async () => {
    if (!edit || busy) return;
    const { id, revision, credentialRevision } = edit.row;
    setBusy(true);
    setError('');
    try {
      await api('PUT', `/api/plugins/managed/${id}/key`, {
        revision,
        credentialRevision,
        value: mode === 'remove' ? null : value.trim(),
      });
      close();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setValue('');
      await edit.refresh();
      setBusy(false);
    }
  };
  const recipient = t('plugins.managed.recipient', { name: isolate(name), tools: commaList(field.tools) });
  return (
    <section className="stack-8">
      <h2>{label}</h2>
      <p dir="auto">{field.help[language]}</p>
      <p className="supporting">{recipient}</p>
      {edit && state && edit.row.credentialRevision !== undefined && (
        <>
          {state === 'rejected' && <Notice tone="warning">{t('plugins.managed.rejected')}</Notice>}
          <div className="row">
            {state !== 'rejected' && <span role="status">{t(`plugins.managed.${state}`)}</span>}
            {(edit.row.canSaveKey ??
              (edit.row.state === 'running' || edit.row.state === 'paused' || edit.replacing)) && (
              <Button disabled={busy} onClick={() => setMode('enter')}>
                {action}
              </Button>
            )}
            {state !== 'missing' && (
              <Button variant="danger-outline" disabled={busy} onClick={() => setMode('remove')}>
                {t('plugins.managed.removeKey')}
              </Button>
            )}
          </div>
          {mode && (
            <Dialog
              open
              busy={busy}
              title={mode === 'remove' ? t('plugins.managed.removeKey') : action}
              onClose={close}
            >
              <form
                className="stack"
                onSubmit={(event) => {
                  event.preventDefault();
                  void save();
                }}
              >
                <p>{recipient}</p>
                <p className="supporting">{t('plugins.managed.publisher', { publisher: isolate(edit.publisher) })}</p>
                {mode === 'enter' && (
                  <Field label={label} hint={field.help[language]}>
                    {(props) => (
                      <input
                        {...props}
                        className="input"
                        type="password"
                        autoComplete="off"
                        dir="ltr"
                        required
                        disabled={busy}
                        value={value}
                        onChange={(event) => setValue(event.target.value)}
                      />
                    )}
                  </Field>
                )}
                <p className="supporting">{t('plugins.managed.rotate')}</p>
                {error && <Notice tone="error">{error}</Notice>}
                <div className="row spread">
                  <Button variant="quiet" disabled={busy} onClick={close}>
                    {t('common.cancel')}
                  </Button>
                  <Button
                    type="submit"
                    busy={busy}
                    variant={mode === 'remove' ? 'danger' : 'primary'}
                    disabled={mode === 'enter' && !value.trim()}
                  >
                    {mode === 'remove' ? t('plugins.managed.removeKey') : t('common.save')}
                  </Button>
                </div>
              </form>
            </Dialog>
          )}
        </>
      )}
    </section>
  );
}
