import type { SpaceView } from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { api, errorText } from '../api';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';

// A new space, with its main assistant.
export function NewSpaceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [assistantName, setAssistantName] = useState('Felix');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName('');
      setAssistantName('Felix');
      setError(null);
    }
  }, [open]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const space = await api<SpaceView>('POST', '/api/spaces', {
        name: name.trim(),
        assistantName: assistantName.trim(),
      });
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      onClose();
      navigate(`/s/${space.id}`);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} title={t('newSpace.title')} onClose={onClose}>
      <form className="stack" onSubmit={submit} noValidate>
        <p className="supporting">{t('newSpace.intro')}</p>
        <Field label={t('newSpace.name')}>
          {(props) => (
            <input
              {...props}
              className="input"
              maxLength={60}
              placeholder={t('newSpace.namePlaceholder')}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field label={t('newSpace.assistantName')} hint={t('newSpace.assistantNameHint')}>
          {(props) => (
            <input
              {...props}
              className="input"
              maxLength={80}
              value={assistantName}
              onChange={(event) => setAssistantName(event.target.value)}
            />
          )}
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="row spread">
          <Button variant="quiet" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim() || !assistantName.trim()}>
            {t('newSpace.create')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
