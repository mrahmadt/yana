import type { PlaceFound, PlaceLookup } from '@app/contracts';
import { sendOnce } from '@app/search';

// One GET to a public address, with no redirect followed: its status, where a redirect leads and its text.
export type Send = (
  url: string,
  headers: Record<string, string>,
) => Promise<{ status: number; location: string | null; text: string | null }>;

export const sendPublic: Send = (url, headers) => sendOnce(url, { headers, timeoutMs: 10_000 });

// Why a lookup found nothing, in words for the person and the assistant.
export class LookupError extends Error {}

const MAX_FOUND = 3;
// Nominatim's usage policy: an identifying User-Agent and at most one request a second.
const OSM_AGENT = 'Yana/1.0 (self-hosted personal assistant; saved places lookup)';

const valid = (lat: number, lng: number) =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

const pair = (lat: string | undefined, lng: string | undefined): PlaceFound | null => {
  const point = { lat: Number(lat), lng: Number(lng) };
  return lat && lng && valid(point.lat, point.lng) ? { ...point, address: null } : null;
};

const NUMBER = '[-+]?\\d{1,3}(?:\\.\\d+)?';
const PAIR = new RegExp(`^\\s*(${NUMBER})\\s*[,\\s]\\s*(${NUMBER})\\s*$`);

// "24.7136, 46.6753" or "24.7136 46.6753".
export function coordinatesIn(text: string): PlaceFound | null {
  const match = PAIR.exec(text);
  return match ? pair(match[1], match[2]) : null;
}

const SHORT_HOSTS = new Set(['maps.app.goo.gl', 'goo.gl']);
const isGoogle = (host: string) => /(^|\.)google\.(com|[a-z]{2,3}|com?\.[a-z]{2})$/.test(host);

// The pin of a long Google Maps link: the place's own point (!3d…!4d…), or the query of a search or directions link,
// or coordinates in /search/ or /place/. The @lat,lng of a link is where the map was centered, not the pin: not used.
export function pinOfLink(raw: string): PlaceFound | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (!isGoogle(url.hostname)) return null;
  let all: string;
  try {
    all = decodeURIComponent(url.pathname + url.search);
  } catch {
    return null;
  }
  const data = [...all.matchAll(new RegExp(`!3d(${NUMBER})!4d(${NUMBER})`, 'g'))].at(-1);
  if (data) return pair(data[1], data[2]);
  for (const key of ['q', 'query', 'destination', 'daddr'])
    for (const value of url.searchParams.getAll(key)) {
      const found = coordinatesIn(value.replace(/^loc:/, ''));
      if (found) return found;
    }
  const path = /\/maps\/(?:search|place)\/([^/]+)/.exec(all.split('?')[0] ?? '')?.[1];
  return path ? coordinatesIn(path.replace(/\+/g, ' ')) : null;
}

// The name and address in a /maps/place/ link, for a shared place whose link holds no point.
export function placeTextOfLink(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (!isGoogle(url.hostname)) return null;
    const text = /\/maps\/place\/([^/]+)/.exec(url.pathname)?.[1];
    return text ? decodeURIComponent(text.replace(/\+/g, ' ')).trim() || null : null;
  } catch {
    return null;
  }
}

// A shared short link (maps.app.goo.gl) leads to the long one: follow its redirects, at most three, to Google.
async function longLink(raw: string, send: Send): Promise<string> {
  let url = raw;
  for (let step = 0; step < 3; step++) {
    const answer = await send(url, {});
    if (!answer.location) break;
    url = new URL(answer.location, url).toString();
    const host = new URL(url).hostname;
    if (isGoogle(host)) return url;
    if (!SHORT_HOSTS.has(host)) break;
  }
  throw new LookupError('That link did not lead to a place on Google Maps.');
}

async function google(text: string, key: string, send: Send): Promise<PlaceFound[]> {
  const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(text)}&key=${encodeURIComponent(key)}`;
  const answer = await send(url, {});
  let body: {
    status?: string;
    error_message?: string;
    results?: { formatted_address?: string; geometry?: { location?: { lat: number; lng: number } } }[];
  };
  try {
    body = JSON.parse(answer.text ?? '');
  } catch {
    throw new LookupError('Google gave an answer that could not be read. Try again later.');
  }
  if (body.status === 'ZERO_RESULTS') return [];
  // Google's reason (billing off, API not enabled) helps the admin; it never holds the key.
  if (body.status === 'REQUEST_DENIED')
    throw new LookupError(
      `Google refused the key${body.error_message ? `: ${body.error_message.replaceAll(key, '…').slice(0, 300)}` : '.'} An admin can check it under Server → Places.`,
    );
  if (body.status !== 'OK') throw new LookupError('Google could not look up the address now. Try again later.');
  return (body.results ?? [])
    .flatMap((row) => {
      const point = row.geometry?.location;
      return point && valid(point.lat, point.lng)
        ? [{ lat: point.lat, lng: point.lng, address: row.formatted_address ?? null }]
        : [];
    })
    .slice(0, MAX_FOUND);
}

// One request a second to OpenStreetMap from this server, as its policy asks.
let osmTurn: Promise<unknown> = Promise.resolve();
const OSM_GAP_MS = 1000;

async function openStreetMap(text: string, send: Send, gapMs: number): Promise<PlaceFound[]> {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=${MAX_FOUND}&q=${encodeURIComponent(text)}`;
  const turn = osmTurn.then(async () => {
    try {
      return await send(url, { 'user-agent': OSM_AGENT });
    } finally {
      await new Promise((resolve) => setTimeout(resolve, gapMs));
    }
  });
  osmTurn = turn.catch(() => undefined);
  const answer = await turn;
  if (answer.status === 429) throw new LookupError('OpenStreetMap is busy. Try again in a minute.');
  if (answer.status !== 200) throw new LookupError('OpenStreetMap could not look up the address now. Try again later.');
  let rows: { lat?: string; lon?: string; display_name?: string }[];
  try {
    rows = JSON.parse(answer.text ?? '');
  } catch {
    throw new LookupError('OpenStreetMap gave an answer that could not be read. Try again later.');
  }
  return (Array.isArray(rows) ? rows : [])
    .flatMap((row) => {
      const point = pair(row.lat, row.lon);
      return point ? [{ ...point, address: row.display_name ?? null }] : [];
    })
    .slice(0, MAX_FOUND);
}

// Meters between two points, near enough for telling apart matches a few meters from each other.
const metersBetween = (a: PlaceFound, b: PlaceFound) => {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.sqrt(x * x + y * y) * 6_371_000;
};
// Matches within this of the first are one place, as one building listed twice: only the first is kept.
const SAME_SPOT_M = 100;
const oneSpot = (found: PlaceFound[]) => {
  const [first, ...rest] = found;
  return first && rest.every((one) => metersBetween(first, one) <= SAME_SPOT_M) ? [first] : found;
};

// Finds the point of what a person typed or pasted: coordinates, a Google Maps link (long or shared short link), or
// an address, looked up with Google when the server has a key, else OpenStreetMap.
export async function lookUp(
  text: string,
  options: { googleKey: string | null; send?: Send; osmGapMs?: number },
): Promise<PlaceLookup> {
  try {
    return await find(text, options);
  } catch (error) {
    if (error instanceof LookupError) throw error;
    throw new LookupError('The lookup service could not be reached. Try again later.');
  }
}

async function find(
  text: string,
  options: { googleKey: string | null; send?: Send; osmGapMs?: number },
): Promise<PlaceLookup> {
  const send = options.send ?? sendPublic;
  const typed = text.trim();
  const point = coordinatesIn(typed);
  if (point) return { source: 'coordinates', found: [point] };
  if (/^https?:\/\//i.test(typed)) {
    let url: URL;
    try {
      url = new URL(typed);
    } catch {
      throw new LookupError('That link could not be read.');
    }
    const long = SHORT_HOSTS.has(url.hostname) ? await longLink(typed, send) : typed;
    const pin = pinOfLink(long);
    if (pin) return { source: 'link', found: [pin] };
    // A shared place may name itself without a point: look up its name and address.
    const named = placeTextOfLink(long);
    if (!named) throw new LookupError('That link has no exact pin. In Google Maps, drop a pin and share that link.');
    return find(named, options);
  }
  if (options.googleKey) return { source: 'google', found: oneSpot(await google(typed, options.googleKey, send)) };
  return {
    source: 'openstreetmap',
    found: oneSpot(await openStreetMap(typed, send, options.osmGapMs ?? OSM_GAP_MS)),
  };
}
