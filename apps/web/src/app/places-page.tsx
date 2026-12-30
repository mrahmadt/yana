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
import { LocateFixed, MapPin, Search } from 'lucide-react';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { ConfirmDialog, Dialog, RowMenu } from '../components/overlay';
import { LoadProblem, PageState } from '../components/page-state';
import { PickList } from '../components/pick-list';
import { SaveBar } from '../components/save-bar';
import { Button, Field, Notice } from '../components/ui';
import { commaList } from '../i18n/format';
import { OutLink } from '../i18n/links';
import { usePhone } from '../phone/bridge';
import { PhoneLocation, usePlaces } from './at-place';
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

// The browser gives the device's location only on a secure page (HTTPS or this computer). Yana Desktop never gives it.
export const canLocate = () =>
  typeof window !== 'undefined' && window.isSecureContext && 'geolocation' in navigator && !window.yanaShell;

export function PlacesPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const places = usePlaces();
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
      {places.isError && !places.data && (
        <LoadProblem
          error={places.error}
          title={t('places.loadFailed')}
          busy={places.isFetching}
          onRetry={() => void places.refetch()}
        />
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {places.data?.length === 0 && (
        <PageState icon={MapPin} title={t('places.empty')} text={t('places.emptyText')}>
          <Button onClick={() => setEditing('new')}>{t('places.add')}</Button>
        </PageState>
      )}
      {places.data && places.data.length > 0 && (
        <ul className="list">
          {places.data.map((place) => (
            <li key={place.id}>
              <div className="stack-8 grow">
                <span className="label">{place.name}</span>
                <span className="supporting">
                  <bdi>{place.address ?? t('places.noAddress')}</bdi> · {t('places.radius', { meters: place.radiusM })}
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
      {places.data && places.data.length > 0 && <PhoneLocation whole />}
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

// `preset`: the name that a new place starts with.
export function PlaceDialog({
  place,
  preset = '',
  onClose,
  onDone,
}: {
  place: Place | 'new' | null;
  preset?: string;
  onClose: () => void;
  onDone: (name: string) => void;
}) {
  const { t } = useTranslation();
  const adding = place === 'new';
  const withinId = useId();
  const nameField = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [where, setWhere] = useState('');
  const [point, setPoint] = useState<PlaceFound | null>(null);
  const [matches, setMatches] = useState<PlaceFound[]>([]);
  // The point is where this device is now.
  const [isHere, setIsHere] = useState(false);
  const [radius, setRadius] = useState(String(PLACE_RADIUS_MIN));
  const [finding, setFinding] = useState<'lookup' | 'here' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const current = place && place !== 'new' ? place : null;
    setName(current?.name ?? preset);
    setWhere('');
    setPoint(current ? { lat: current.lat, lng: current.lng, address: current.address } : null);
    setMatches([]);
    setIsHere(false);
    setRadius(String(current?.radiusM ?? PLACE_RADIUS_MIN));
    setError(null);
  }, [place, preset]);

  const meters = Number(radius);
  const radiusBad = !Number.isInteger(meters) || meters < PLACE_RADIUS_MIN || meters > PLACE_RADIUS_MAX;

  // A point belongs to the text it came from: other text needs a new one. An empty box keeps the saved place's point.
  const changeWhere = (text: string) => {
    setWhere(text);
    setMatches([]);
    setIsHere(false);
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

  const phone = usePhone();
  const found = (lat: number, lng: number) => {
    setPoint({ lat, lng, address: null });
    setWhere('');
    setIsHere(true);
    // The row that was pressed is gone.
    nameField.current?.focus();
    setFinding(null);
  };
  const here = () => {
    setFinding('here');
    setError(null);
    setMatches([]);
    // The app asks the phone itself, also when the server's address has no HTTPS.
    if (phone) {
      phone
        .call('here')
        .catch(() => ({ problem: 'failed' as const }))
        .then((answer) => {
          if (!('problem' in answer)) return found(answer.lat, answer.lng);
          setError(t(`mobile.here.${answer.problem}`));
          setFinding(null);
        });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => found(position.coords.latitude, position.coords.longitude),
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
    // Typed and not looked up yet: the point is shown first, and Add place is pressed again.
    if (!point) {
      if (where.trim() && matches.length === 0 && finding === null) await find();
      return;
    }
    setBusy(true);
    setError(null);
    const body = { name: name.trim(), lat: point.lat, lng: point.lng, radiusM: meters, address: point.address };
    try {
      if (adding) await api('POST', '/api/places', body);
      else if (place) await api('PATCH', `/api/places/${place.id}`, body);
      onDone(body.name);
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const rows = matches.length > 0 ? matches : point ? [point] : [];
  const pick = (row: PlaceFound) => {
    if (!row.address)
      return {
        value: pointText(row),
        icon: isHere ? <LocateFixed size={18} aria-hidden="true" /> : <MapPin size={18} aria-hidden="true" />,
        title: t(isHere ? 'places.dialog.hereNow' : 'places.noAddress'),
      };
    // "SE Division St" over "Portland, Oregon".
    const [street = '', ...rest] = row.address.split(/[,،]\s*/);
    return {
      value: pointText(row),
      icon: <MapPin size={18} aria-hidden="true" />,
      title: <bdi>{street}</bdi>,
      text: rest.length > 0 && <bdi>{commaList(rest)}</bdi>,
    };
  };
  const hereRow = (phone || canLocate()) && !(isHere && point) && (
    <button
      type="button"
      className="row-card-row"
      disabled={finding !== null}
      aria-busy={finding === 'here'}
      onClick={here}
    >
      <span className="icon-tile">
        <LocateFixed size={18} aria-hidden="true" />
      </span>
      <span className="label grow">{t(finding === 'here' ? 'places.dialog.locating' : 'places.dialog.here')}</span>
    </button>
  );

  return (
    <Dialog
      open={place !== null}
      title={adding ? t('places.dialog.addTitle') : t('places.dialog.editTitle')}
      onClose={onClose}
      busy={busy}
    >
      <form className="stack" onSubmit={submit} noValidate>
        <Field
          label={t('places.dialog.where')}
          hint={matches.length === 0 && !isHere ? t('places.dialog.whereHint') : undefined}
        >
          {(props) => (
            <div className="find-box">
              <Search className="find-box-icon" size={18} aria-hidden="true" />
              <input
                {...props}
                className="input"
                placeholder={adding ? undefined : t('places.dialog.moveTo')}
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
                variant="quiet"
                busy={finding === 'lookup'}
                disabled={!where.trim() || finding !== null}
                onClick={() => void find()}
              >
                {t('places.dialog.find')}
              </Button>
            </div>
          )}
        </Field>
        {rows.length > 0 ? (
          <PickList
            label={t(matches.length > 0 ? 'places.dialog.matches' : 'places.dialog.found')}
            hideLabel={matches.length === 0}
            picks={rows.map(pick)}
            value={point && pointText(point)}
            disabled={finding !== null}
            onPick={(value) => setPoint(rows.find((row) => pointText(row) === value) ?? null)}
            last={hereRow}
          />
        ) : (
          hereRow && <div className="card row-card">{hereRow}</div>
        )}
        {point && (
          <p className="supporting">
            <OutLink href={mapsUrlOf(point.lat, point.lng)}>{t('places.dialog.checkMap')}</OutLink>
          </p>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        <Field label={t('places.dialog.name')}>
          {(props) => (
            <input
              {...props}
              className="input"
              ref={nameField}
              placeholder={t('places.dialog.nameExample')}
              maxLength={PLACE_NAME_MAX}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <div className="stack-4">
          <label className="supporting place-within" htmlFor={withinId}>
            <Trans
              i18nKey="places.dialog.within"
              components={{
                field: (
                  <input
                    id={withinId}
                    className="input"
                    inputMode="numeric"
                    aria-invalid={radiusBad || undefined}
                    aria-describedby={radiusBad ? `${withinId}-error` : undefined}
                    value={radius}
                    onChange={(event) => setRadius(event.target.value)}
                  />
                ),
              }}
            />
          </label>
          {radiusBad && (
            <p id={`${withinId}-error`} className="field-error">
              {t('places.dialog.radiusBad', { min: PLACE_RADIUS_MIN, max: PLACE_RADIUS_MAX })}
            </p>
          )}
        </div>
        <div className="row spread vault-foot">
          <Button variant="quiet" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            busy={busy}
            disabled={
              !name.trim() || (!point && (matches.length > 0 || !where.trim())) || radiusBad || finding !== null
            }
          >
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
        <LoadProblem error={saved.error} busy={saved.isFetching} onRetry={() => void saved.refetch()} />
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
          {saved.data.googleKeySaved && (
            <div>
              <Button variant="danger-outline" disabled={busy} onClick={() => void store(null)}>
                {t('places.server.remove')}
              </Button>
            </div>
          )}
          <SaveBar dirty={!!key.trim()} saved={done.saved} busy={busy} error={error} />
        </form>
      )}
    </SettingsPage>
  );
}
