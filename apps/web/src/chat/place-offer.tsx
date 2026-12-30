import { useQueryClient } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import { useContext, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { usePlaces } from '../app/at-place';
import { PlaceDialog } from '../app/places-page';
import { Button } from '../components/ui';
import { Approvals } from './approval-card';
import { AskEnd, AskShell } from './ask-shell';

// Under the chat's newest reply, when its work needs a place that the person has not saved: a button that opens the
// window to add it. Once it is added, a message of the person tells the assistant to go on.
// `reply`: the one that offers it, when it has words to answer.
export function PlaceOffer({ place, name, reply }: { place: string; name: string; reply?: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const chat = useContext(Approvals);
  const places = usePlaces();
  const id = useId();
  const [open, setOpen] = useState(false);
  const saved = places.data?.some((each) => each.name.toLowerCase() === place.toLowerCase());
  if (!places.data || saved) return null;

  return (
    <div role="status">
      <AskShell
        id={id}
        icon={MapPin}
        title={<Trans i18nKey="chat.placeOffer.title" values={{ place }} components={{ place: <bdi /> }} />}
        from={<Trans i18nKey="chat.placeOffer.text" values={{ name }} components={{ name: <bdi /> }} />}
      >
        <AskEnd>
          <Button variant="primary" onClick={() => setOpen(true)}>
            {t('places.dialog.save')}
          </Button>
        </AskEnd>
      </AskShell>
      <PlaceDialog
        place={open ? 'new' : null}
        preset={place}
        onClose={() => setOpen(false)}
        onDone={(added) => {
          void chat?.say?.(t('chat.placeOffer.added', { place: added }), reply);
          void queryClient.invalidateQueries({ queryKey: ['places'] });
        }}
      />
    </div>
  );
}
