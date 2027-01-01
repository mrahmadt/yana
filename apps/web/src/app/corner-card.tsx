import type { CloseCard, CornerCard, FeatureTip, SpaceView } from '@app/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleArrowUp, Lightbulb, Star, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { api, errorText } from '../api';
import { ShareYana } from '../components/share-yana';
import { Button } from '../components/ui';
import { usePhone } from '../phone/bridge';
import { UPDATES_ATTENTION } from './data';
import { NewSpaceDialog } from './new-space';

export const cornerCard = ['corner-card'];

// Where the button of a tip leads. Null: to the window for a new space.
function tipPath(tip: FeatureTip, space: SpaceView | null): string | null {
  const inSpace = space ? `/s/${space.id}` : '/';
  const paths: Record<FeatureTip, string | null> = {
    backups: '/settings/server/backups',
    search: '/settings/server/search',
    phone: '/settings/account/phone',
    notifications: '/settings/account/notifications',
    analytics: '/settings/server/analytics',
    routines: space?.mainAssistantId ? `${inSpace}/a/${space.mainAssistantId}/routines` : inSpace,
    plugins: space ? `${inSpace}/plugins` : '/',
    assistants: space ? `${inSpace}/new-assistant` : '/',
    voice: '/settings/server/ai',
    pictures: '/settings/server/ai',
    twoStep: '/settings/account/security',
    aboutYou: '/settings/account/about-you',
    remote: '/settings/server/remote',
    spaces: null,
    groups: space ? `${inSpace}/groups/new` : '/',
    vault: space ? `/settings/space/${space.id}/vault` : '/',
    places: '/settings/account/places',
  };
  return paths[tip];
}

const cardIcons = { update: CircleArrowUp, support: Star, tip: Lightbulb };

// A card over the page that never blocks it: a new version for admins, how to support Yana, or a feature the person does
// not use yet. The server says which.
export function CornerCards({ userId, space }: { userId: string; space: SpaceView | null }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { pathname } = useLocation();
  const title = useId();
  const phone = usePhone();
  const box = useRef<HTMLElement>(null);
  const [makingSpace, setMakingSpace] = useState(false);
  const key = [...cornerCard, userId];
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => api<{ card: CornerCard | null }>('GET', phone ? '/api/me/card?app=phone' : '/api/me/card'),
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
  // Not on the page that it leads to.
  const leadsTo =
    found?.kind === 'update' ? '/settings/server/updates' : found?.kind === 'tip' ? tipPath(found.tip, space) : null;
  const card = leadsTo && pathname === leadsTo ? null : found;
  const [name, text] = !card
    ? ['', '']
    : card.kind === 'update'
      ? [t('settings.updates.ready', { version: card.version }), t('cards.updateText', { version: card.installed })]
      : card.kind === 'tip'
        ? [t(`cards.tips.${card.tip}.title`), t(`cards.tips.${card.tip}.text`)]
        : [t('cards.support'), t('cards.supportText')];
  const Icon = card && cardIcons[card.kind];
  const close = (shown: CornerCard) =>
    act.mutate({
      path: '/api/me/card/close',
      body: shown.kind === 'update' ? { kind: 'update', version: shown.version } : shown,
    });
  return (
    <>
      {/* Always there, so that a screen reader hears the words when they come. */}
      <p role="status" className="visually-hidden">
        {name}
      </p>
      {card && Icon && (
        <section ref={box} className="corner-card" aria-labelledby={title}>
          <span className={`corner-card-icon ${card.kind}`} aria-hidden="true">
            <Icon size={22} />
          </span>
          <div className="grow stack-12">
            <div className="stack-4 corner-card-words">
              <p id={title} className="corner-card-title">
                {name}
              </p>
              <p className="supporting">{text}</p>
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
            ) : card.kind === 'tip' ? (
              <div className="row">
                {phone && card.tip === 'notifications' ? (
                  // Only the phone's own settings can allow them.
                  <Button
                    variant="primary"
                    onClick={() => {
                      void phone.call('settings').catch(() => {});
                      close(card);
                    }}
                  >
                    {t('places.arrivals.openSettings')}
                  </Button>
                ) : leadsTo ? (
                  <Link
                    className="button primary"
                    to={leadsTo}
                    onClick={() => {
                      // The card is gone on the next page, before it is closed.
                      document.getElementById('main')?.focus();
                      close(card);
                    }}
                  >
                    {t(`cards.tips.${card.tip}.action`)}
                  </Link>
                ) : (
                  <Button
                    variant="primary"
                    onClick={() => {
                      setMakingSpace(true);
                      close(card);
                    }}
                  >
                    {t(`cards.tips.${card.tip}.action`)}
                  </Button>
                )}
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
            onClick={() => close(card)}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </section>
      )}
      {makingSpace && <NewSpaceDialog open onClose={() => setMakingSpace(false)} />}
    </>
  );
}
