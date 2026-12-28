import { PLUGIN_ASK_MAX } from '@app/contracts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';

// Asks Yana Cloud for a plugin that Browse does not have. The person sees the one thing that is sent, its name.
export function AskDialog({ words, onClose, onSent }: { words: string; onClose: () => void; onSent: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(words.slice(0, PLUGIN_ASK_MAX));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await api('POST', '/api/plugins/ask', { name: name.trim() });
      onSent();
    } catch (error) {
      setFailed(errorText(error));
      setBusy(false);
    }
  };
  return (
    <Dialog open busy={busy} title={t('plugins.ask.title')} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label={t('plugins.ask.name')} hint={t('plugins.ask.hint')}>
          {(props) => (
            <input
              {...props}
              className="input"
              dir="auto"
              required
              minLength={2}
              maxLength={PLUGIN_ASK_MAX}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        {failed && (
          <Notice tone="error">
            <p>{failed}</p>
          </Notice>
        )}
        <div className="row spread">
          <Button variant="quiet" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" busy={busy} disabled={name.trim().length < 2}>
            {t('plugins.ask.send')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
