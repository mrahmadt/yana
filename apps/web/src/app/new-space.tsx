import type { SpaceView } from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, errorText } from '../api';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';

// A new space, with its main assistant.
export function NewSpaceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [assistantName, setAssistantName] = useState('Nora');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName('');
      setAssistantName('Nora');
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
    <Dialog open={open} title="New space" onClose={onClose}>
      <form className="stack" onSubmit={submit} noValidate>
        <p className="supporting">A space groups assistants for one part of your life, such as Work or Family.</p>
        <Field label="Space name">
          {(props) => (
            <input
              {...props}
              className="input"
              maxLength={60}
              placeholder="For example, Work"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field label="Name of its main assistant" hint="The main assistant helps with anything in this space.">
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
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim() || !assistantName.trim()}>
            Create space
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
