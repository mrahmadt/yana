import type { AssistantDetail } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Monitor } from 'lucide-react';
import { useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Button } from '../components/ui';
import { AskEnd, AskShell } from './ask-shell';

// Turns an assistant's computer on, and reads again what shows it.
export function useTurnOnComputer(assistantId: string, onDone: () => void) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const turnOn = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('PATCH', `/api/assistants/${assistantId}`, { computer: true });
      onDone();
      await Promise.all(
        [['assistant', assistantId], ['assistants'], ['computer', assistantId]].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, turnOn: () => void turnOn() };
}

// Under the chat's newest reply, when its work needed the assistant's computer and the person has it turned off: a
// button that turns it on, and then a line that says to ask again. Nothing shows when it was on already.
export function ComputerOffer({ assistantId, name }: { assistantId: string; name: string }) {
  const { t } = useTranslation();
  const assistant = useQuery({
    queryKey: ['assistant', assistantId],
    queryFn: () => api<AssistantDetail>('GET', `/api/assistants/${assistantId}`),
  });
  const id = useId();
  const [turnedOn, setTurnedOn] = useState(false);
  const { busy, error, turnOn } = useTurnOnComputer(assistantId, () => setTurnedOn(true));
  if (!assistant.data) return null;
  if (assistant.data.computer && !turnedOn) return null;

  return (
    <div role="status">
      <AskShell
        id={id}
        icon={Monitor}
        title={
          <Trans
            i18nKey={turnedOn ? 'chat.computerOffer.onTitle' : 'chat.computerOffer.title'}
            values={{ name }}
            components={{ name: <bdi /> }}
          />
        }
        from={
          <Trans
            i18nKey={turnedOn ? 'chat.computerOffer.on' : 'chat.computerOffer.off'}
            values={{ name }}
            components={{ name: <bdi /> }}
          />
        }
      >
        {!turnedOn && (
          <AskEnd error={error}>
            <Button variant="primary" busy={busy} onClick={turnOn}>
              {t('chat.computerOffer.turnOn')}
            </Button>
          </AskEnd>
        )}
      </AskShell>
    </div>
  );
}
