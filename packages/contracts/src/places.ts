import { z } from 'zod';

// A person's saved places: Home, Work, Gym. Their own, for all their assistants in every space.

export const PLACES_MAX = 20; // The iPhone watches at most 20 regions for one app.
export const PLACE_RADIUS_MIN = 150; // Phone geofences are not precise; a smaller circle misses arrivals.
export const PLACE_RADIUS_MAX = 5000;
export const PLACE_NAME_MAX = 60;
export const PLACE_ADDRESS_MAX = 300;

const PlaceFields = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(PLACE_NAME_MAX),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  radiusM: z
    .number()
    .int()
    .min(PLACE_RADIUS_MIN, `Use at least ${PLACE_RADIUS_MIN} m`)
    .max(PLACE_RADIUS_MAX, `Use at most ${PLACE_RADIUS_MAX} m`),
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
export const PlaceLookupSchema = z.object({ text: z.string().trim().min(1, 'Enter an address or a link').max(2000) });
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

export const mapsUrlOf = (lat: number, lng: number) =>
  `https://www.google.com/maps/search/?api=1&query=${lat}%2C${lng}`;
