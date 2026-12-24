import type { Place } from '@app/contracts';
import { randomUUID } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { askServer, forgetOldPhone, type Phone, readPhone, ServerRefused } from './phone';
import { NO_WATCH, noticed, sameAreas, sent, type Watch, watchPlaces } from './place-state';

// Arrivals at and departures from the person's saved places. The phone's system watches the places, also when the app
// is closed, and starts the app for each change; the app tells the server.
const TASK = 'yana-places';
const file = new File(Paths.document, 'places.json');

function read(): Watch {
  try {
    return { ...NO_WATCH, ...(JSON.parse(file.textSync()) as Partial<Watch>) };
  } catch {
    return NO_WATCH;
  }
}
const write = (watch: Watch) => file.writeSync(JSON.stringify(watch));

TaskManager.defineTask<{ eventType: Location.GeofencingEventType; region: Location.LocationRegion }>(
  TASK,
  async ({ data, error }) => {
    if (error || !data?.region.identifier) return;
    const inside = data.eventType === Location.GeofencingEventType.Enter;
    write(noticed(read(), data.region.identifier, inside, { eventId: randomUUID(), time: new Date() }));
    await report();
  },
);

let reporting: Promise<void> | null = null;

// A phone that arrives often changes networks at that moment.
const TRIES = 3;
const TRY_AGAIN_MS = 8_000;

// Sends what waits. Without an answer it stays for the next change or the next start of the app.
function report(): Promise<void> {
  reporting ??= (async () => {
    const phone = await readPhone();
    let tries = 0;
    for (let next = read().waiting[0]; phone && next; next = read().waiting[0]) {
      const { eventId } = next;
      try {
        await askServer(phone, 'POST', '/api/phone/places/events', next);
      } catch (cause) {
        // The server will not take it later either, as when the person signed out.
        if (!(cause instanceof ServerRefused) || cause.status >= 500) {
          if (++tries >= TRIES) return;
          await new Promise((resolve) => setTimeout(resolve, TRY_AGAIN_MS));
          continue;
        }
      }
      write(sent(read(), eventId));
    }
  })().finally(() => {
    reporting = null;
  });
  return reporting;
}

// Watches the places the person has now. Each time the app opens, after a place changes, and once the person allows
// it: without "Always" the phone tells nothing while the app is closed, so nothing is watched. `again`: also start
// anew when the places are the same, as Android forgets them when its location is turned off. Each start asks the phone
// where it is, which it may get wrong, so not more often than needed.
export async function followPlaces({ again = true } = {}): Promise<void> {
  void forgetOldPhone();
  const phone = await readPhone();
  const { granted } = await Location.getBackgroundPermissionsAsync();
  const places = phone && granted ? await savedPlaces(phone) : [];
  const before = read();
  const watch = watchPlaces(before, places);
  write(watch);
  const started = await Location.hasStartedGeofencingAsync(TASK);
  if (places.length > 0 && (again || !started || !sameAreas(before, watch)))
    await Location.startGeofencingAsync(
      TASK,
      places.map(({ id, lat, lng, radiusM }) => ({ identifier: id, latitude: lat, longitude: lng, radius: radiusM })),
    );
  else if (places.length === 0 && started) await Location.stopGeofencingAsync(TASK);
  await report();
}

export type Here = { lat: number; lng: number; accuracyM: number | null } | { problem: 'denied' | 'failed' };

// Where the phone is now, for one request. The phone asks the person the first time.
export async function here(): Promise<Here> {
  if (!(await Location.requestForegroundPermissionsAsync()).granted) return { problem: 'denied' };
  try {
    const { coords } = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.High,
      // Without Google's own question about Location Accuracy: the phone's GPS is enough.
      mayShowUserSettingsDialog: false,
    });
    return { lat: coords.latitude, lng: coords.longitude, accuracyM: coords.accuracy };
  } catch {
    return { problem: 'failed' };
  }
}

async function savedPlaces(phone: Phone): Promise<Place[]> {
  try {
    return (await askServer(phone, 'GET', '/api/phone/places')) as Place[];
  } catch (cause) {
    // The person signed out.
    if (cause instanceof ServerRefused && cause.status === 401) return [];
    throw cause;
  }
}

// The app leaves this server.
export async function forgetPlaces(): Promise<void> {
  write(NO_WATCH);
  if (await Location.hasStartedGeofencingAsync(TASK)) await Location.stopGeofencingAsync(TASK);
}

type Status = { allowed: boolean; precise: boolean };

export async function placesStatus(): Promise<Status> {
  const { ios, android } = await Location.getForegroundPermissionsAsync();
  const { granted } = await Location.getBackgroundPermissionsAsync();
  return { allowed: granted, precise: ios?.accuracy !== 'reduced' && android?.accuracy !== 'coarse' };
}

// Asks for the location also while the app is closed; the phone asks for "While using" first. After a refusal only the
// phone's settings change it.
export async function allowPlaces(): Promise<Status> {
  if ((await Location.requestForegroundPermissionsAsync()).granted) await Location.requestBackgroundPermissionsAsync();
  await followPlaces();
  return placesStatus();
}
