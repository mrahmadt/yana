import type { LocationAsk } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { ConfirmDialog } from '../components/overlay';
import { Notice } from '../components/ui';
import { type PhoneBridge, usePhone } from './bridge';

// In the phone app: an assistant asks where the person is, and they share it once or not.
export function LocationQuestion() {
  const phone = usePhone();
  return phone ? <Question phone={phone} /> : null;
}

function Question({ phone }: { phone: PhoneBridge }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  // Read again on the event of a new question (`heard` in app/activity.ts) and when the app comes to the front.
  const { data } = useQuery({
    queryKey: ['location-ask'],
    queryFn: () => api<{ ask: LocationAsk | null }>('GET', '/api/places/ask'),
    refetchOnWindowFocus: 'always',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = data?.ask ?? null;

  const answer = async (share: boolean) => {
    if (!ask || busy) return;
    setBusy(true);
    setError(null);
    try {
      const here = share ? await phone.call('here') : null;
      if (here && 'problem' in here) return setError(t(`mobile.here.${here.problem}`));
      await api('POST', `/api/places/ask/${ask.id}`, { location: here });
      client.setQueryData(['location-ask'], { ask: null });
    } catch (cause) {
      setError(errorText(cause));
      void client.invalidateQueries({ queryKey: ['location-ask'] });
    } finally {
      setBusy(false);
    }
  };
  return (
    <ConfirmDialog
      open={!!ask}
      title={t('mobile.here.title')}
      body={
        <>
          <p>{t('mobile.here.text', { name: ask?.name ?? '' })}</p>
          {error && <Notice tone="error">{error}</Notice>}
        </>
      }
      variant="primary"
      confirmLabel={t('mobile.here.share')}
      cancelLabel={t('mobile.here.refuse')}
      busy={busy}
      onConfirm={() => void answer(true)}
      onClose={() => void answer(false)}
    />
  );
}
