import type { CloseCard, CornerCard } from '@app/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleArrowUp, Star, X } from 'lucide-react';
import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { api, errorText } from '../api';
import { ShareYana } from '../components/share-yana';
import { Button } from '../components/ui';
import { UPDATES_ATTENTION } from './data';

export const cornerCard = ['corner-card'];

// A card over the page that never blocks it: a new version for admins, or how to support Yana. The server says which.
export function CornerCards({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { pathname } = useLocation();
  const title = useId();
  const box = useRef<HTMLElement>(null);
  const key = [...cornerCard, userId];
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => api<{ card: CornerCard | null }>('GET', '/api/me/card'),
    refetchInterval: 3_600_000,
    // Another device may have closed it.
    refetchOnWindowFocus: true,
  });
  const hide = async () => {
    // An answer from before would bring the card back.
    await client.cancelQueries({ queryKey: key });
    if (box.current?.contains(document.activeElement)) document.getElementById('main')?.focus();
    client.setQueryData(key, { card: null });
  };
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: CloseCard }) => api('POST', path, body),
    onSuccess: hide,
  });
  const later = () =>
    act.mutate(
      { path: '/api/settings/updates/later' },
      {
        onSuccess: () => {
          client.setQueryData(UPDATES_ATTENTION, { attention: false });
          void client.invalidateQueries({ queryKey: ['settings', 'updates'] });
        },
      },
    );

  const found = data?.card ?? null;
  const card = found?.kind === 'update' && pathname.startsWith('/settings/server/updates') ? null : found;
  const name =
    card?.kind === 'update' ? t('settings.updates.ready', { version: card.version }) : card ? t('cards.support') : '';
  return (
    <>
      {/* Always there, so that a screen reader hears the words when they come. */}
      <p role="status" className="visually-hidden">
        {name}
      </p>
      {card && (
        <section ref={box} className="corner-card" aria-labelledby={title}>
          <span className={`corner-card-icon ${card.kind}`} aria-hidden="true">
            {card.kind === 'update' ? <CircleArrowUp size={22} /> : <Star size={22} />}
          </span>
          <div className="grow stack-12">
            <div className="stack-4 corner-card-words">
              <p id={title} className="corner-card-title">
                {name}
              </p>
              <p className="supporting">
                {card.kind === 'update' ? t('cards.updateText', { version: card.installed }) : t('cards.supportText')}
              </p>
            </div>
            {card.kind === 'update' ? (
              <div className="row">
                <Link className="button primary" to="/settings/server/updates">
                  {t('cards.seeUpdate')}
                </Link>
                <Button variant="quiet" busy={act.isPending} onClick={later}>
                  {t('settings.updates.later')}
                </Button>
              </div>
            ) : (
              // After Copy link it stays, to say that the link was copied.
              <ShareYana onUse={(used) => void (used === 'link' && hide())} />
            )}
            {act.error && (
              <p className="field-error" role="alert">
                {errorText(act.error)}
              </p>
            )}
          </div>
          <button
            type="button"
            className="icon-button corner-card-close"
            aria-label={t('common.close')}
            title={t('common.close')}
            onClick={() =>
              act.mutate({
                path: '/api/me/card/close',
                body: card.kind === 'update' ? { kind: 'update', version: card.version } : { kind: 'support' },
              })
            }
          >
            <X size={18} aria-hidden="true" />
          </button>
        </section>
      )}
    </>
  );
}
