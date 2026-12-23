import type { AssistantDetail } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Monitor } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Button, Notice } from '../components/ui';

// Under the chat's newest reply, when its work needed the assistant's computer and the person has it turned off: a
// button that turns it on, and then a line that says to ask again. Nothing shows when it was on already.
export function ComputerOffer({ assistantId, name }: { assistantId: string; name: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const assistant = useQuery({
    queryKey: ['assistant', assistantId],
    queryFn: () => api<AssistantDetail>('GET', `/api/assistants/${assistantId}`),
  });
  const [busy, setBusy] = useState(false);
  const [turnedOn, setTurnedOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!assistant.data) return null;
  if (assistant.data.computer && !turnedOn) return null;

  const turnOn = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('PATCH', `/api/assistants/${assistantId}`, { computer: true });
      setTurnedOn(true);
      await Promise.all(
        [
          ['assistant', assistantId],
          ['assistants', assistant.data.spaceId],
          ['computer', assistantId],
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Notice>
      <p>{turnedOn ? t('chat.computerOffer.on', { name }) : t('chat.computerOffer.off', { name })}</p>
      {error && <p className="field-error">{error}</p>}
      {!turnedOn && (
        <div className="row">
          <Button busy={busy} onClick={() => void turnOn()}>
            {!busy && <Monitor size={16} aria-hidden="true" />}
            {t('chat.computerOffer.turnOn')}
          </Button>
        </div>
      )}
    </Notice>
  );
}
