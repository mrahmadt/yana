import type { Place, PlaceEventReport } from '@app/contracts';

// What the phone knows of the saved places it watches. Kept in a file: the system starts the app for an arrival, and
// what could not be sent then is sent the next time the app runs.
export type Watch = {
  places: Record<string, { area: string; inside: boolean | null }>;
  waiting: PlaceEventReport[];
};
export const NO_WATCH: Watch = { places: {}, waiting: [] };

// Nothing starts from a report that is later than PLACE_LATE_MINUTES, but its routine shows that it was skipped.
const KEPT = 50;

type Area = Pick<Place, 'id' | 'lat' | 'lng' | 'radiusM'>;
const areaOf = ({ lat, lng, radiusM }: Area) => `${lat},${lng},${radiusM}`;

// The places to watch from now on. A place that moved starts again: whether the phone is there is not known.
export function watchPlaces(watch: Watch, places: Area[]): Watch {
  return {
    ...watch,
    places: Object.fromEntries(
      places.map((place) => {
        const area = areaOf(place);
        const before = watch.places[place.id];
        return [place.id, before?.area === area ? before : { area, inside: null }];
      }),
    ),
  };
}

export function sameAreas(a: Watch, b: Watch): boolean {
  const ids = Object.keys(a.places);
  return ids.length === Object.keys(b.places).length && ids.every((id) => a.places[id]?.area === b.places[id]?.area);
}

// The phone's word that it is inside or outside a place. It says so also when it only starts to watch, so an arrival or
// a departure is a change from what was known before.
export function noticed(watch: Watch, id: string, inside: boolean, at: { eventId: string; time: Date }): Watch {
  const place = watch.places[id];
  if (!place || place.inside === inside) return watch;
  const places = { ...watch.places, [id]: { ...place, inside } };
  if (place.inside === null) return { ...watch, places };
  const report: PlaceEventReport = {
    eventId: at.eventId,
    placeId: id,
    event: inside ? 'arrive' : 'leave',
    observedAt: at.time.toISOString(),
  };
  return { places, waiting: [...watch.waiting, report].slice(-KEPT) };
}

export const sent = (watch: Watch, eventId: string): Watch => ({
  ...watch,
  waiting: watch.waiting.filter((report) => report.eventId !== eventId),
});
