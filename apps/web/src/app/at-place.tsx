import {
  MESSAGE_MAX,
  PLACE_EVENTS,
  type Place,
  type PlaceEvent,
  type PlaceRoutine,
  type PlaceRoutineInput,
} from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { Bell, Bot, CircleX, Hand, History, MapPin, Pencil, Play, Square, Trash2, TriangleAlert } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { api, errorText } from '../api';
import { Loading, Waiting } from '../components/loading';
import { RowMenu } from '../components/overlay';
import { Button, Field, Notice, Switch } from '../components/ui';
import { type PlacesStatus, usePhone } from '../phone/bridge';

export const groupPath = (spaceId: string, groupId: string) => `/s/${spaceId}/g/${groupId}`;

// On a routine that was asked for in a group: the group, where it writes.
export function WritesInGroup({ group, spaceId }: { group: { id: string; name: string }; spaceId: string }) {
  return (
    <p className="supporting">
      <Trans
        i18nKey="routines.inGroup"
        values={{ name: group.name }}
        components={{ name: <Link to={groupPath(spaceId, group.id)} dir="auto" /> }}
      />
    </p>
  );
}

// The routines that start when the person's phone arrives at or leaves one of their saved places.

export type PlaceStart = { placeId: string; event: PlaceEvent; once: boolean };
export const NO_PLACE: PlaceStart = { placeId: '', event: 'arrive', once: false };

export const usePlaces = () => useQuery({ queryKey: ['places'], queryFn: () => api<Place[]>('GET', '/api/places') });

// "When you arrive at Home". The words for a deleted place are in the routine's failure.
export function PlaceStartText({ name, event, once }: { name: string | null; event: PlaceEvent; once: boolean }) {
  const { t } = useTranslation();
  const start = name === null ? t(`routines.atPlace.${event}`) : t(`routines.atPlace.${event}At`, { place: name });
  return (
    <>
      {start} · {t(once ? 'routines.atPlace.once' : 'routines.atPlace.every')}
    </>
  );
}

// Which place, arriving or leaving, and once or every time.
export function PlaceFields({
  value,
  busy,
  onChange,
}: {
  value: PlaceStart;
  busy: boolean;
  onChange: (value: PlaceStart) => void;
}) {
  const { t } = useTranslation();
  const places = usePlaces();
  const name = useId();
  if (places.isPending) return <Loading shape="rows" />;
  if (!places.data)
    return (
      <Notice tone="error">
        {errorText(places.error)}
        <Button onClick={() => void places.refetch()}>{t('chat.tryAgain')}</Button>
      </Notice>
    );
  if (places.data.length === 0)
    return (
      <Notice>
        {t('routines.atPlace.none')} <Link to="/settings/account/places">{t('routines.atPlace.addPlace')}</Link>
      </Notice>
    );
  return (
    <div className="stack">
      <Field label={t('routines.atPlace.place')}>
        {(props) => (
          <select
            {...props}
            className="select"
            disabled={busy}
            value={value.placeId}
            onChange={(event) => onChange({ ...value, placeId: event.target.value })}
          >
            <option value="" disabled>
              {t('routines.atPlace.choose')}
            </option>
            {places.data.map((place) => (
              <option key={place.id} value={place.id}>
                {place.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <fieldset className="plain-fieldset stack-8" disabled={busy}>
        <legend className="visually-hidden">{t('routines.summary.when')}</legend>
        {PLACE_EVENTS.map((event) => (
          <label key={event} className="check">
            <input
              type="radio"
              name={name}
              checked={value.event === event}
              onChange={() => onChange({ ...value, event })}
            />
            {t(`routines.atPlace.${event}`)}
          </label>
        ))}
      </fieldset>
      <label className="check">
        <input
          type="checkbox"
          checked={value.once}
          disabled={busy}
          onChange={(event) => onChange({ ...value, once: event.target.checked })}
        />
        {t('routines.atPlace.onlyOnce')}
      </label>
      <p className="supporting">{t('routines.atPlace.needsPhone')}</p>
    </div>
  );
}

// The rows on the Routines page.
export function AtPlaces({
  routines,
  kite,
  busy,
  message,
  onSwitch,
  onRun,
  onHistory,
  onEdit,
  onDelete,
}: {
  routines: PlaceRoutine[];
  kite: Parameters<typeof Waiting>[0]['kite'];
  busy: boolean;
  // Below the routine it is about: a problem, or that its reminder was sent.
  message: (id: string) => ReactNode;
  onSwitch: (routine: PlaceRoutine, enabled: boolean) => void;
  onRun: (routine: PlaceRoutine) => void;
  onHistory: (routine: PlaceRoutine) => void;
  onEdit: (routine: PlaceRoutine) => void;
  onDelete: (routine: PlaceRoutine) => void;
}) {
  const { t } = useTranslation();
  const { spaceId = '' } = useParams();
  if (routines.length === 0) return null;
  return (
    <section className="stack-8" aria-labelledby="routines-places">
      <h2 className="agenda-day" id="routines-places">
        {t('routines.atPlace.title')}
      </h2>
      <PhoneLocation />
      <ul className="agenda-list">
        {routines.map((r) => {
          const work = r.kind === 'work';
          const TypeIcon = work ? Bot : Bell;
          const title = r.name || r.message;
          const problem = r.failure && { Icon: r.autoPaused ? TriangleAlert : CircleX, text: r.failure };
          const lines = (
            <span className="routine-lines">
              <span>
                <PlaceStartText name={r.place?.name ?? null} event={r.event} once={r.once} />
              </span>
              {r.done && <span>{t('routines.ended')}</span>}
              {r.running ? (
                r.asks ? (
                  <span className="routine-status warning" role="status">
                    <Hand className="routine-status-sign" size={15} aria-hidden="true" />
                    <span>{t('routines.row.asks')}</span>
                  </span>
                ) : (
                  <Waiting label={t('routines.row.running')} kite={kite} />
                )
              ) : (
                problem && (
                  <span className="routine-status error" role="status">
                    <problem.Icon className="routine-status-sign" size={15} aria-hidden="true" />
                    <span>{t(`routines.failure.${problem.text}`)}</span>
                  </span>
                )
              )}
            </span>
          );
          return (
            <li key={r.id} id={r.id} className={r.autoPaused || r.failure ? 'routine-row attention' : 'routine-row'}>
              <span className={`routine-type ${work ? 'task' : 'reminder'}`}>
                <TypeIcon size={18} aria-hidden="true" />
                <span className="visually-hidden">{t(work ? 'routines.taskType' : 'routines.reminderType')}</span>
              </span>
              <div className="grow stack-8">
                {r.place && !r.done && !r.running ? (
                  <Switch
                    label={title}
                    checked={r.enabled}
                    busy={busy}
                    description={lines}
                    onChange={(enabled) => onSwitch(r, enabled)}
                  />
                ) : (
                  <div className="switch-text">
                    <span className="label" dir="auto">
                      {title}
                    </span>
                    <span className="supporting">{lines}</span>
                  </div>
                )}
                {r.group && <WritesInGroup group={r.group} spaceId={spaceId} />}
                {message(r.id)}
              </div>
              <RowMenu
                disabled={busy}
                label={t('routines.moreActions', { name: title })}
                items={[
                  {
                    label: t(r.running ? 'chat.stop' : 'routines.run'),
                    icon: r.running ? <Square size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />,
                    onSelect: () => onRun(r),
                  },
                  {
                    label: t('routines.history'),
                    icon: <History size={16} aria-hidden="true" />,
                    onSelect: () => onHistory(r),
                  },
                  ...(r.running
                    ? []
                    : [
                        {
                          label: t(work ? 'routines.editWork' : 'routines.edit'),
                          icon: <Pencil size={16} aria-hidden="true" />,
                          onSelect: () => onEdit(r),
                        },
                        {
                          label: t(work ? 'routines.removeWork' : 'routines.remove'),
                          icon: <Trash2 size={16} aria-hidden="true" />,
                          danger: true,
                          onSelect: () => onDelete(r),
                        },
                      ]),
                ]}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function AtPlaceForm({
  routine,
  busy,
  error,
  onSave,
  onClose,
}: {
  routine: PlaceRoutine;
  busy: boolean;
  error: string | null;
  onSave: (input: PlaceRoutineInput) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const work = routine.kind === 'work';
  const [message, setMessage] = useState(routine.message);
  const [name, setName] = useState(routine.name ?? '');
  const [start, setStart] = useState<PlaceStart>({
    placeId: routine.place?.id ?? '',
    event: routine.event,
    once: routine.once,
  });
  const [onlyWhenNeeded, setOnlyWhenNeeded] = useState(routine.onlyWhenNeeded);
  const ready = !!message.trim() && !!start.placeId;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready && !busy) onSave({ kind: routine.kind, name, message, ...start, onlyWhenNeeded });
  };
  return (
    <form className="stack" onSubmit={submit} noValidate>
      <Field label={t(work ? 'routines.instructions' : 'routines.message')}>
        {(props) => (
          <textarea
            {...props}
            className="textarea"
            rows={3}
            dir="auto"
            required
            readOnly={busy}
            maxLength={MESSAGE_MAX}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
          />
        )}
      </Field>
      <Field label={t('routines.name')}>
        {(props) => (
          <input
            {...props}
            className="input"
            dir="auto"
            readOnly={busy}
            maxLength={200}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        )}
      </Field>
      <PlaceFields value={start} busy={busy} onChange={setStart} />
      {work && (
        <label className="check">
          <input
            type="checkbox"
            checked={onlyWhenNeeded}
            disabled={busy}
            onChange={(event) => setOnlyWhenNeeded(event.target.checked)}
          />
          {t('routines.onlyWhenNeeded')}
        </label>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="row spread vault-foot">
        <Button variant="quiet" disabled={busy} onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant="primary" busy={busy} disabled={!ready}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}

// In the phone app: whether this phone notices arrivals and departures, and how to allow it. With `whole` it says so
// also when all is well, as on the Places page.
export function PhoneLocation({ whole = false }: { whole?: boolean }) {
  const { t } = useTranslation();
  const phone = usePhone();
  const [status, setStatus] = useState<PlacesStatus | null>(null);
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);

  // Read again when the person comes back from the phone's settings.
  useEffect(() => {
    if (!phone) return;
    const read = () => {
      if (document.visibilityState === 'visible') phone.call('places-status').then(setStatus, () => setStatus(null));
    };
    read();
    document.addEventListener('visibilitychange', read);
    return () => document.removeEventListener('visibilitychange', read);
  }, [phone]);

  if (!phone || !status) return null;
  const works = status.allowed && status.precise;
  if (works && !whole) return null;
  const allow = async () => {
    setBusy(true);
    // When it fails, the phone's settings are left as the way to change it.
    await phone.call('places-allow').then(setStatus, () => {});
    setAsked(true);
    setBusy(false);
  };
  const settings = status.allowed || asked;
  return (
    <div className="card stack-8">
      <span className="row label">
        <MapPin size={18} aria-hidden="true" />
        {t('places.arrivals.title')}
      </span>
      <p>{t(works ? 'places.arrivals.on' : status.allowed ? 'places.arrivals.notPrecise' : 'places.arrivals.off')}</p>
      {asked && !status.allowed && <p>{t(`places.arrivals.settings.${phone.platform}`)}</p>}
      {works && <p className="supporting">{t(`places.arrivals.background.${phone.platform}`)}</p>}
      <div>
        {works || settings ? (
          <Button onClick={() => void phone.call('settings').catch(() => {})}>
            {t('places.arrivals.openSettings')}
          </Button>
        ) : (
          <Button busy={busy} onClick={() => void allow()}>
            {t('places.arrivals.allow')}
          </Button>
        )}
      </div>
    </div>
  );
}
