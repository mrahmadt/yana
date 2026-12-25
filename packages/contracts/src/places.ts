import { problem } from '@app/text';
import { z } from 'zod';

// A person's saved places: Home, Work, Gym. Their own, for all their assistants in every space.

export const PLACES_MAX = 20; // The iPhone watches at most 20 regions for one app.
export const PLACE_RADIUS_MIN = 150; // Phone geofences are not precise; a smaller circle misses arrivals.
export const PLACE_RADIUS_MAX = 5000;
export const PLACE_NAME_MAX = 60;
export const PLACE_ADDRESS_MAX = 300;

const PlaceFields = z.object({
  name: z.string().trim().min(1, problem('validation.enterName')).max(PLACE_NAME_MAX),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  radiusM: z
    .number()
    .int()
    .min(PLACE_RADIUS_MIN, problem('validation.radiusTooSmall', { metres: PLACE_RADIUS_MIN }))
    .max(PLACE_RADIUS_MAX, problem('validation.radiusTooBig', { metres: PLACE_RADIUS_MAX })),
  // What the person typed or the lookup found, shown under the name.
  address: z.string().trim().max(PLACE_ADDRESS_MAX).nullable(),
});
export const PlaceInputSchema = PlaceFields.extend({
  radiusM: PlaceFields.shape.radiusM.default(PLACE_RADIUS_MIN),
  address: PlaceFields.shape.address.default(null),
});
export type PlaceInput = z.output<typeof PlaceInputSchema>;
// Only the fields sent change.
export const PlaceUpdateSchema = PlaceFields.partial();
export type PlaceUpdate = z.output<typeof PlaceUpdateSchema>;

export type Place = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  radiusM: number;
  address: string | null;
  // A Google Maps link to the point: opens in the browser or the maps app, no key needed.
  mapsUrl: string;
};

// What a person typed or pasted to find a point: coordinates, a Google Maps link or an address.
export const PlaceLookupSchema = z.object({
  text: z.string().trim().min(1, problem('validation.enterAddressOrLink')).max(2000),
});
// `source`: where the point came from. A lookup gives up to three candidates; empty when nothing was found.
export type PlaceFound = { lat: number; lng: number; address: string | null };
export type PlaceLookup = {
  source: 'coordinates' | 'link' | 'google' | 'openstreetmap';
  found: PlaceFound[];
};

// The server's address lookup: Google Geocoding with the admin's key, else OpenStreetMap.
export type PlacesSettingsView = { googleKeySaved: boolean };
// `googleKey`: a new key; null removes the saved one.
export const PlacesSettingsSchema = z.object({ googleKey: z.string().trim().min(1).max(500).nullable() });

// Arrive and leave routines. A phone's report of what it saw: `eventId` is made on the phone, so a report sent again
// starts nothing twice; `observedAt` is when the phone saw it.
export const PLACE_EVENTS = ['arrive', 'leave'] as const;
export type PlaceEvent = (typeof PLACE_EVENTS)[number];
// A report that reaches the server later than this after the phone saw it starts nothing.
export const PLACE_LATE_MINUTES = 10;
export const PlaceEventSchema = z.strictObject({
  eventId: z.uuid(),
  placeId: z.uuid(),
  event: z.enum(PLACE_EVENTS),
  observedAt: z.iso.datetime({ offset: true }),
});
export type PlaceEventReport = z.output<typeof PlaceEventSchema>;
// What a report did, routine by routine.
export type PlaceEventResult = { started: number; late: number; repeated: number };
// A reminder or a task that starts on arrival or departure. An edit sends all of it, with the same kind.
export const PlaceRoutineInputSchema = z.strictObject({
  kind: z.enum(['reminder', 'work']),
  name: z
    .string()
    .trim()
    .max(200)
    .nullish()
    .transform((value) => value || null),
  message: z.string().trim().min(1).max(20_000),
  placeId: z.uuid(),
  event: z.enum(PLACE_EVENTS),
  once: z.boolean().default(false),
  // Tasks only.
  onlyWhenNeeded: z.boolean().default(false),
});
export type PlaceRoutineInput = z.input<typeof PlaceRoutineInputSchema>;

// Where the person is now, read once by their phone for one question of an assistant, and never saved.
export const LocationSchema = z.strictObject({
  lat: PlaceFields.shape.lat,
  lng: PlaceFields.shape.lng,
  accuracyM: z.number().nonnegative().nullable(),
});
export type Location = z.output<typeof LocationSchema>;
export const LocationAnswerSchema = z.strictObject({ location: LocationSchema.nullable() });
export const LOCATION_ASK_MINUTES = 2;
// `name`: the assistant that asks.
export type LocationAsk = { id: string; name: string };

export const mapsUrlOf = (lat: number, lng: number) =>
  `https://www.google.com/maps/search/?api=1&query=${lat}%2C${lng}`;
