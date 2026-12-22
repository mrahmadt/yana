import {
  mapsUrlOf,
  PLACE_NAME_MAX,
  PLACE_RADIUS_MAX,
  PLACE_RADIUS_MIN,
  type Place,
  type PlaceFound,
  type PlaceLookup,
  type PlacesSettingsView,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { ConfirmDialog, Dialog, RowMenu } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { OutLink } from '../i18n/links';
import { SettingsPage, useSaved } from './settings-pages';

const pointText = (point: { lat: number; lng: number }) => `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`;
// What a lookup gives the dialog: one point to save, several to choose from, or none. A typed address is kept as the
// place's address when the service gave none; coordinates and links are not an address.
export function lookupOutcome(
  result: PlaceLookup,
  typed: string,
): { point: PlaceFound } | { matches: PlaceFound[] } | { none: true } {
  const [first, ...rest] = result.found;
  if (!first) return { none: true };
  if (rest.length > 0) return { matches: result.found };
  const kept = result.source === 'google' || result.source === 'openstreetmap' ? typed.trim() : null;
  return { point: { ...first, address: first.address ?? kept } };
}

// The browser gives the device's location only on a secure page (HTTPS or this computer).
const canLocate = () => typeof window !== 'undefined' && window.isSecureContext && 'geolocation' in navigator;

export function PlacesPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const places = useQuery({ queryKey: ['places'], queryFn: () => api<Place[]>('GET', '/api/places') });
  const [editing, setEditing] = useState<Place | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Place | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['places'] });

  return (
    <SettingsPage
      group="account"
      groupName={t('settings.groups.account')}
      title={t('settings.pages.account.places')}
      intro={t('places.intro')}
      action={
        <Button variant="primary" onClick={() => setEditing('new')}>
          {t('places.add')}
        </Button>
      }
    >
      {places.isPending && <Loading shape="rows" label={t('places.loading')} />}
      {places.isError && <Notice tone="error">{errorText(places.error)}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {places.data?.length === 0 && <p className="supporting">{t('places.empty')}</p>}
      {places.data && places.data.length > 0 && (
        <ul className="list">
          {places.data.map((place) => (
            <li key={place.id}>
              <div className="stack-8 grow">
                <span className="label">{place.name}</span>
                <span className="supporting">
                  {place.address ?? pointText(place)} · {t('places.radius', { meters: place.radiusM })}
                </span>
              </div>
              <RowMenu
                label={t('places.moreActions', { name: place.name })}
                items={[
                  { label: t('places.edit'), onSelect: () => setEditing(place) },
                  {
                    label: t('places.openMap'),
                    onSelect: () => window.open(place.mapsUrl, '_blank', 'noreferrer'),
                  },
                  { label: t('places.delete'), danger: true, onSelect: () => setDeleting(place) },
                ]}
              />
            </li>
          ))}
        </ul>
      )}
      <PlaceDialog place={editing} onClose={() => setEditing(null)} onDone={refresh} />
      <ConfirmDialog
        open={deleting !== null}
        title={t('places.confirmTitle', { name: deleting?.name ?? '' })}
        body={<p>{t('places.confirmBody')}</p>}
        confirmLabel={t('places.delete')}
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          const place = deleting;
          setDeleting(null);
          if (!place) return;
          try {
            await api('DELETE', `/api/places/${place.id}`);
            setError(null);
            await refresh();
          } catch (cause) {
            setError(errorText(cause));
          }
        }}
      />
    </SettingsPage>
  );
}

function PlaceDialog({
  place,
  onClose,
  onDone,
}: {
  place: Place | 'new' | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const adding = place === 'new';
  const [name, setName] = useState('');
  const [where, setWhere] = useState('');
  const [point, setPoint] = useState<PlaceFound | null>(null);
  const [matches, setMatches] = useState<PlaceFound[]>([]);
  const [radius, setRadius] = useState(String(PLACE_RADIUS_MIN));
  const [finding, setFinding] = useState<'lookup' | 'here' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const current = place && place !== 'new' ? place : null;
    setName(current?.name ?? '');
    setWhere('');
    setPoint(current ? { lat: current.lat, lng: current.lng, address: current.address } : null);
    setMatches([]);
    setRadius(String(current?.radiusM ?? PLACE_RADIUS_MIN));
    setError(null);
  }, [place]);

  const meters = Number(radius);
  const radiusBad = !Number.isInteger(meters) || meters < PLACE_RADIUS_MIN || meters > PLACE_RADIUS_MAX;

  // A point belongs to the text it came from: other text needs a new one. An empty box keeps the saved place's point.
  const changeWhere = (text: string) => {
    setWhere(text);
    setMatches([]);
    setPoint(
      !text.trim() && place && place !== 'new' ? { lat: place.lat, lng: place.lng, address: place.address } : null,
    );
  };

  const find = async () => {
    setFinding('lookup');
    setError(null);
    setMatches([]);
    try {
      const outcome = lookupOutcome(
        await api<PlaceLookup>('POST', '/api/places/lookup', { text: where.trim() }),
        where,
      );
      if ('none' in outcome) setError(t('places.dialog.noMatch'));
      else if ('matches' in outcome) setMatches(outcome.matches);
      else setPoint(outcome.point);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setFinding(null);
    }
  };

  const here = () => {
    setFinding('here');
    setError(null);
    setMatches([]);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const found = { lat: position.coords.latitude, lng: position.coords.longitude, address: null };
        setPoint(found);
        setWhere(pointText(found));
        setFinding(null);
      },
      (failure) => {
        setError(
          failure.code === failure.PERMISSION_DENIED ? t('places.dialog.hereDenied') : t('places.dialog.hereFailed'),
        );
        setFinding(null);
      },
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!point) return;
    setBusy(true);
    setError(null);
    const body = { name: name.trim(), lat: point.lat, lng: point.lng, radiusM: meters, address: point.address };
    try {
      if (adding) await api('POST', '/api/places', body);
      else if (place) await api('PATCH', `/api/places/${place.id}`, body);
      onDone();
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={place !== null}
      title={adding ? t('places.dialog.addTitle') : t('places.dialog.editTitle')}
      onClose={onClose}
      busy={busy}
    >
      <form className="stack" onSubmit={submit} noValidate>
        <Field label={t('places.dialog.name')} hint={t('places.dialog.nameHint')}>
          {(props) => (
            <input
              {...props}
              className="input"
              maxLength={PLACE_NAME_MAX}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field
          label={adding ? t('places.dialog.where') : t('places.dialog.moveTo')}
          hint={t('places.dialog.whereHint')}
        >
          {(props) => (
            <div className="row">
              <input
                {...props}
                className="input grow"
                value={where}
                readOnly={finding !== null}
                onChange={(event) => changeWhere(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    if (where.trim() && finding === null) void find();
                  }
                }}
              />
              <Button
                busy={finding === 'lookup'}
                disabled={!where.trim() || finding !== null}
                onClick={() => void find()}
              >
                {t('places.dialog.find')}
              </Button>
            </div>
          )}
        </Field>
        {canLocate() && (
          <div>
            <Button variant="tonal" busy={finding === 'here'} disabled={finding !== null} onClick={here}>
              {t('places.dialog.here')}
            </Button>
          </div>
        )}
        {matches.length > 0 && (
          <fieldset className="plain-fieldset stack-8">
            <legend className="label">{t('places.dialog.matches')}</legend>
            {matches.map((match) => (
              <label key={pointText(match)} className="choice">
                <input
                  type="radio"
                  name="match"
                  checked={point?.lat === match.lat && point?.lng === match.lng}
                  onChange={() => setPoint(match)}
                />
                <span className="stack-8">
                  <span className="label">{match.address ?? pointText(match)}</span>
                  <span className="supporting">{pointText(match)}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {point && (
          <p className="supporting">
            <Trans
              i18nKey="places.dialog.point"
              values={{ point: pointText(point) }}
              components={{ map: <OutLink href={mapsUrlOf(point.lat, point.lng)} /> }}
            />
          </p>
        )}
        <Field
          label={t('places.dialog.radius')}
          hint={t('places.dialog.radiusHint', { min: PLACE_RADIUS_MIN })}
          error={radiusBad ? t('places.dialog.radiusBad', { min: PLACE_RADIUS_MIN, max: PLACE_RADIUS_MAX }) : null}
        >
          {(props) => (
            <input
              {...props}
              className="input narrow"
              inputMode="numeric"
              value={radius}
              onChange={(event) => setRadius(event.target.value)}
            />
          )}
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="row spread">
          <Button variant="quiet" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim() || !point || radiusBad}>
            {adding ? t('places.dialog.save') : t('common.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// The admin's Google key for looking up typed addresses. Without one, OpenStreetMap is used.
export function ServerPlacesPage() {
  const { t } = useTranslation();
  const saved = useQuery({
    queryKey: ['settings', 'places'],
    queryFn: () => api<PlacesSettingsView>('GET', '/api/settings/places'),
  });
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = useSaved();

  const store = async (googleKey: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await api('PUT', '/api/settings/places', { googleKey });
      await saved.refetch();
      setKey('');
      done.show();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsPage
      group="server"
      groupName={t('settings.groups.server')}
      title={t('settings.pages.server.places')}
      intro={t('places.server.intro')}
    >
      {saved.isError ? (
        <Notice tone="error">{errorText(saved.error)}</Notice>
      ) : !saved.data ? (
        <Loading label={t('places.server.loading')} page />
      ) : (
        <form
          className="stack-24"
          onSubmit={(event) => {
            event.preventDefault();
            void store(key.trim());
          }}
          noValidate
        >
          <p className="supporting">
            {saved.data.googleKeySaved ? t('places.server.usingGoogle') : t('places.server.usingOsm')}
          </p>
          <Field
            label={t('places.server.key')}
            hint={saved.data.googleKeySaved ? t('places.server.keySavedHint') : t('places.server.keyHint')}
          >
            {(props) => (
              <input
                {...props}
                className="input"
                type="password"
                autoComplete="off"
                value={key}
                onChange={(event) => setKey(event.target.value)}
              />
            )}
          </Field>
          {error && <Notice tone="error">{error}</Notice>}
          {done.notice}
          <div className="row">
            <Button type="submit" variant="primary" busy={busy} disabled={!key.trim()}>
              {t('places.server.save')}
            </Button>
            {saved.data.googleKeySaved && (
              <Button variant="danger-outline" disabled={busy} onClick={() => void store(null)}>
                {t('places.server.remove')}
              </Button>
            )}
          </div>
        </form>
      )}
    </SettingsPage>
  );
}
