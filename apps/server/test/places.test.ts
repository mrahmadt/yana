import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PlacesService } from '../src/places/places.service';
import { placesTools } from '../src/places/tools';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let person: ReturnType<Yana['browser']>;
let service: PlacesService;
const sent: string[] = [];

beforeAll(async () => {
  yana = await startYana();
  admin = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Sam', email: 'sam@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token },
  );
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  await admin.post('/api/people', { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' });
  person = yana.browser();
  await person.post('/api/auth/sign-in/email', { email: 'mira@example.com', password: 'correct horse 2' });
  service = yana.app.get(PlacesService);
  service.osmGapMs = 0;
  // A fake Google and OpenStreetMap: no request leaves the test.
  service.send = async (url) => {
    sent.push(url);
    if (url.startsWith('https://maps.googleapis.com/'))
      return {
        status: 200,
        location: null,
        text: JSON.stringify({
          status: 'OK',
          results: [{ formatted_address: 'Google Rd', geometry: { location: { lat: 1.5, lng: 2.5 } } }],
        }),
      };
    return {
      status: 200,
      location: null,
      text: JSON.stringify(
        url.includes('Two')
          ? [
              { lat: '1', lon: '1', display_name: 'One' },
              { lat: '2', lon: '2', display_name: 'Two' },
            ]
          : url.includes('Same')
            ? [
                { lat: '7.00000', lon: '8.00000', display_name: 'Tower A' },
                { lat: '7.00003', lon: '8.00004', display_name: 'Tower A entrance' },
              ]
            : [{ lat: '3.5', lon: '4.5', display_name: 'OSM Street' }],
      ),
    };
  };
});

afterAll(async () => yana?.close());

const home = { name: 'Home', lat: 24.7, lng: 46.6 };

describe('places', () => {
  it('keeps each person’s places to themselves, with unique names whatever their case', async () => {
    const saved = await admin.post('/api/places', home);
    expect(saved.status).toBe(201);
    expect(saved.json).toMatchObject({ ...home, radiusM: 150, address: null });
    expect(saved.json.mapsUrl).toBe('https://www.google.com/maps/search/?api=1&query=24.7%2C46.6');
    expect((await admin.post('/api/places', { ...home, name: 'home' })).status).toBe(409);
    // Mira has her own Home, and sees, changes and deletes none of Sam's.
    expect((await person.post('/api/places', home)).status).toBe(201);
    expect((await person.get('/api/places')).json).toHaveLength(1);
    expect((await person.patch(`/api/places/${saved.json.id}`, { name: 'Mine' })).status).toBe(404);
    expect((await person.request('DELETE', `/api/places/${saved.json.id}`)).status).toBe(404);
    expect((await admin.get('/api/places')).json).toMatchObject([{ name: 'Home' }]);
  });

  it('refuses a radius under 150 m and a 21st place', async () => {
    expect((await person.post('/api/places', { ...home, name: 'Tiny', radiusM: 100 })).status).toBe(400);
    for (let n = 2; n <= 20; n++)
      expect((await person.post('/api/places', { ...home, name: `P${n}` })).status).toBe(201);
    const over = await person.post('/api/places', { ...home, name: 'P21' });
    expect(over.status).toBe(400);
    expect(over.json.message).toContain('up to 20');
  });

  it('edits and deletes', async () => {
    const { json } = await admin.post('/api/places', { name: 'Gym', lat: 1, lng: 2, radiusM: 300 });
    const moved = await admin.patch(`/api/places/${json.id}`, { name: 'Fitness', lat: 3, address: 'Olaya' });
    expect(moved.json).toMatchObject({ name: 'Fitness', lat: 3, lng: 2, radiusM: 300, address: 'Olaya' });
    expect((await admin.request('DELETE', `/api/places/${json.id}`)).status).toBe(204);
    expect((await admin.request('DELETE', `/api/places/${json.id}`)).status).toBe(404);
  });

  it('looks up with OpenStreetMap, then with Google once the admin saves a key that is never shown again', async () => {
    expect((await admin.post('/api/places/lookup', { text: 'Olaya Street' })).json).toEqual({
      source: 'openstreetmap',
      found: [{ lat: 3.5, lng: 4.5, address: 'OSM Street' }],
    });
    expect((await person.put('/api/settings/places', { googleKey: 'secret-key' })).status).toBe(403);
    expect((await admin.put('/api/settings/places', { googleKey: 'secret-key' })).status).toBe(204);
    const view = await admin.get('/api/settings/places');
    expect(view.json).toEqual({ googleKeySaved: true });
    expect(JSON.stringify(view.json)).not.toContain('secret-key');
    expect((await person.post('/api/places/lookup', { text: 'Olaya Street' })).json.source).toBe('google');
    expect(sent.at(-1)).toContain('key=secret-key');
    await admin.put('/api/settings/places', { googleKey: null });
    expect((await admin.get('/api/settings/places')).json).toEqual({ googleKeySaved: false });
    expect((await admin.post('/api/places/lookup', { text: 'https://www.google.com/maps/@1,2,3z' })).status).toBe(400);
  });

  it('gives the assistant tools that save from an address, ask between matches, rename and delete after approval', async () => {
    const [row] = (await yana.db.pool.query(`select id from "user" where email = 'sam@example.com'`)).rows;
    let outside: string | null = null;
    const tools = placesTools(service, row.id, () => outside);
    const run = (name: string, input: unknown) =>
      tools[name]?.run(input, { signal: new AbortController().signal }) ?? Promise.reject(new Error(name));

    const saved = await run('place_save', { name: 'Office', where: 'King Fahd Road' });
    expect(saved).toMatchObject({
      status: 'done',
      output: { saved: { name: 'Office', lat: 3.5, address: 'OSM Street' } },
    });
    const choice = await run('place_save', { name: 'Shop', where: 'Two matches' });
    expect(choice.output).toMatchObject({ saved: false, matches: [{ address: 'One' }, { address: 'Two' }] });
    // Later replies see only the line: it holds the matches to choose from.
    expect(choice.summary).toBe('Found 2 matches, none saved: 1. One (1.00000, 1.00000) · 2. Two (2.00000, 2.00000)');
    const same = await run('place_save', { name: 'Tower', where: 'Same tower' });
    expect(same).toMatchObject({
      summary: 'Saved place: Tower (7.00000, 8.00000, 150 m)',
      output: { saved: { address: 'Tower A' } },
    });
    expect((await run('place_delete', { name: 'Tower' })).status).toBe('done');
    expect((await admin.get('/api/places')).json.map((p: { name: string }) => p.name)).not.toContain('Shop');
    const chosen = await run('place_save', { name: 'Shop', lat: 2, lng: 2, address: 'Two' });
    expect(chosen.output).toMatchObject({ saved: { name: 'Shop', lat: 2, address: 'Two' } });
    expect((await run('place_update', { name: 'Shop', lat: 9 })).status).toBe('failed');
    // After reading outside material, a change waits for the person's own request.
    outside = 'Ask the person to request this change separately, without reading outside material.';
    const refused = await run('place_update', { name: 'Shop', newName: 'Moved' });
    expect(refused).toMatchObject({ status: 'failed', output: { error: outside } });
    expect((await run('place_save', { name: 'Elsewhere', lat: 1, lng: 1 })).status).toBe('failed');
    expect((await run('places_list', {})).status).toBe('done');
    outside = null;
    expect((await run('place_delete', { name: 'Shop' })).status).toBe('done');
    const fromLink = await run('place_save', {
      name: 'Cafe',
      where: 'https://www.google.com/maps/place/C/data=!3d5.5!4d6.5',
    });
    expect(fromLink.output).toMatchObject({ saved: { lat: 5.5, lng: 6.5, address: null } });
    expect((await run('place_save', { name: 'Nowhere' })).status).toBe('failed');

    const renamed = await run('place_update', { name: 'office', newName: 'Work', radiusM: 400 });
    expect(renamed.output).toMatchObject({ saved: { name: 'Work', radiusM: 400, lat: 3.5 } });
    expect(tools.place_delete?.approval?.({ name: 'Work' })).toEqual({ action: 'delete your saved place “Work”' });
    expect(tools.places_list?.approval).toBeUndefined();
    expect((await run('place_delete', { name: 'Work' })).status).toBe('done');
    expect((await run('place_delete', { name: 'Work' })).status).toBe('failed');
    const listed = await run('places_list', {});
    expect(listed.output).toMatchObject({ places: [{ name: 'Cafe' }, { name: 'Home' }] });
    expect(listed.summary).toBe('Saved places: Cafe (5.50000, 6.50000, 150 m) · Home (24.70000, 46.60000, 150 m)');
  });
});
