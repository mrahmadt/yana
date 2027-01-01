import type { ToolCall } from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import { useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { usePlaces } from '../app/at-place';
import { PlaceDialog } from '../app/places-page';
import { Button } from '../components/ui';
import { answerAndReload } from './approval-card';
import { AskEnd, AskShell } from './ask-shell';

// A card on which the assistant asks the person to add a place that its work needs. The reply waits: it goes on with
// the place once it is added, here or on the Places page, and without it after Not now.
export function PlaceAskCard({
  call,
  name,
  reload,
}: {
  call: ToolCall & { approval: NonNullable<ToolCall['approval']> & { placeAsk: { name: string } } };
  name: string;
  reload: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const places = usePlaces();
  const id = useId();
  const place = call.approval.placeAsk.name;
  const [open, setOpen] = useState(false);
  // Added on this card, under whatever name the person gave it.
  const [added, setAdded] = useState(false);
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saved = added || Boolean(places.data?.some((each) => each.name.toLowerCase() === place.toLowerCase()));

  const answer = async (decision: 'allow' | 'deny') => {
    setBusy(decision);
    setError(null);
    const refused = await answerAndReload(call.approval.id, decision, reload);
    if (refused) {
      setError(refused);
      setBusy(null);
    }
  };

  return (
    <li className="tool-line approval">
      <AskShell
        id={id}
        icon={MapPin}
        title={<Trans i18nKey="chat.placeOffer.title" values={{ place }} components={{ place: <bdi /> }} />}
        from={<Trans i18nKey="chat.placeOffer.text" values={{ name }} components={{ name: <bdi /> }} />}
      >
        <AskEnd error={error} notes={[t('chat.codeAsk.messageCounts')]}>
          <Button
            variant="primary"
            busy={busy === 'allow'}
            disabled={busy !== null}
            onClick={() => (saved ? void answer('allow') : setOpen(true))}
          >
            {saved ? t('chat.codeAsk.continue') : t('places.dialog.save')}
          </Button>
          <Button busy={busy === 'deny'} disabled={busy !== null} onClick={() => void answer('deny')}>
            {t('chat.keyAsk.notNow')}
          </Button>
        </AskEnd>
      </AskShell>
      <PlaceDialog
        place={open ? 'new' : null}
        preset={place}
        onClose={() => setOpen(false)}
        onDone={() => {
          setAdded(true);
          void queryClient.invalidateQueries({ queryKey: ['places'] });
          void answer('allow');
        }}
      />
    </li>
  );
}
