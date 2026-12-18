import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let owner: ReturnType<Yana['browser']>;
const account = { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' };
const draft = { message: '  Call\nNora  ', date: '2099-03-07', time: '09:00' };
const routes = (assistant: string) => `/api/assistants/${assistant}/routines`;

beforeAll(async () => {
  yana = await startYana();
  admin = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
  await admin.post('/api/auth/sign-up/email', { ...account, email: 'admin@example.com' }, { 'x-setup-token': token });
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  await admin.post('/api/people', account);
  owner = yana.browser();
  await owner.post('/api/auth/sign-in/email', { email: account.email, password: account.password });
});

afterAll(async () => yana?.close());

async function space(name: string) {
  const { json } = await owner.post('/api/spaces', { name, assistantName: 'Nora' });
  return { id: json.id, assistant: json.mainAssistantId, path: routes(json.mainAssistantId) };
}

describe('assistant routines', () => {
  it('lists in local time order, preserves paused edits and can resume and delete', async () => {
    const { path } = await space('Home');
    expect((await owner.get(path)).json).toEqual({ timeZone: 'Asia/Riyadh', routines: [] });
    const later = await owner.post(path, { ...draft, time: '17:30', name: 'Dentist' });
    expect(later.status).toBe(201);
    const early = (await owner.post(path, draft)).json;
    expect(early).toMatchObject({ ...draft, name: null, enabled: true });
    expect((await owner.get(path)).json.routines).toEqual([early, later.json]);
    const item = `${path}/${early.id}`;
    expect((await owner.patch(item, { enabled: false })).json.enabled).toBe(false);
    const edit = { ...draft, name: 'Post', time: '18:00', message: 'Pick up the parcel' };
    const updated = await owner.put(item, edit);
    expect(updated.json).toMatchObject({ ...edit, enabled: false });
    expect((await owner.get(path)).json.routines).toEqual([later.json, updated.json]);
    expect((await owner.patch(item, { enabled: true })).json.enabled).toBe(true);
    expect((await owner.request('DELETE', item)).status).toBe(204);
    expect((await owner.get(path)).json.routines).toEqual([later.json]);
  });

  it('uses the space, then account, then server zone without shifting the chosen minute', async () => {
    const { path, id } = await space('Travel');
    const saved = (await owner.post(path, draft)).json;
    expect((await owner.get(path)).json.timeZone).toBe('Asia/Riyadh');
    const profile = { name: account.name, photo: null, timeZone: 'America/New_York' };
    await owner.put('/api/me/profile', profile);
    expect((await owner.get(path)).json.timeZone).toBe('America/New_York');
    await owner.patch(`/api/spaces/${id}`, { name: 'Travel', photo: null, timeZone: 'Pacific/Auckland' });
    await owner.put('/api/me/profile', { ...profile, timeZone: null });
    expect((await owner.get(path)).json).toEqual({ timeZone: 'Pacific/Auckland', routines: [saved] });
    expect(saved.time).toBe('09:00');
  });

  it('requires a future time for new, rescheduled and resumed reminders', async () => {
    const { path } = await space('Past');
    // An hour ahead in UTC, but already past in the inherited Riyadh time zone.
    const utc = new Date(Date.now() + 3600000).toISOString();
    const past = { ...draft, date: utc.slice(0, 10), time: utc.slice(11, 16) };
    expect((await owner.post(path, past)).status).toBe(400);
    expect((await owner.post(path, { ...draft, message: '  ' })).status).toBe(400);
    const { id } = (await owner.post(path, draft)).json;
    const item = `${path}/${id}`;
    expect((await owner.put(item, past)).status).toBe(400);
    await owner.patch(item, { enabled: false });
    await yana.db.pool.query('update routines set date = $1, time = $2 where id = $3', [past.date, past.time, id]);
    expect((await owner.put(item, { ...past, message: 'Other words' })).status).toBe(200);
    expect((await owner.patch(item, { enabled: true })).status).toBe(400);
    expect((await owner.put(item, draft)).json.enabled).toBe(false);
    expect((await owner.patch(item, { enabled: true })).status).toBe(200);
  });

  it('limits all operations to the named assistant and owner, even for an admin', async () => {
    const { path, id } = await space('Private');
    const saved = (await owner.post(path, draft)).json;
    const second = (
      await owner.post(`/api/spaces/${id}/assistants`, {
        name: 'Nora',
        kite: null,
        personality: null,
        instructions: '',
        about: '',
      })
    ).json.id;
    expect((await yana.browser().get(path)).status).toBe(401);
    expect((await admin.get(path)).status).toBe(404);
    expect((await admin.post(path, draft)).status).toBe(404);
    expect((await owner.get(routes(second))).json.routines).toEqual([]);
    for (const [person, base] of [
      [admin, path],
      [owner, routes(second)],
    ] as const) {
      const item = `${base}/${saved.id}`;
      expect((await person.put(item, { ...draft, message: 'Wrong' })).status).toBe(404);
      expect((await person.patch(item, { enabled: false })).status).toBe(404);
      expect((await person.request('DELETE', item)).status).toBe(404);
    }
    expect((await owner.get(path)).json.routines).toEqual([saved]);
  });

  it('counts paused reminders and admits only one last slot, per assistant', async () => {
    const { path } = await space('Full');
    const first = (await owner.post(path, draft)).json;
    const item = `${path}/${first.id}`;
    await owner.patch(item, { enabled: false });
    for (let i = 1; i < 49; i++) expect((await owner.post(path, { ...draft, message: `Item ${i}` })).status).toBe(201);
    const last = await Promise.all([owner.post(path, draft), owner.post(path, draft)]);
    expect(last.map((r) => r.status).sort()).toEqual([201, 400]);
    expect((await owner.get(path)).json.routines).toHaveLength(50);
    expect((await owner.put(item, { ...draft, message: 'Changed' })).status).toBe(200);
    await owner.request('DELETE', item);
    expect((await owner.post(path, draft)).status).toBe(201);
  });

  it('removes the right reminders with an assistant, space or account', async () => {
    const home = await space('Cleanup');
    const second = (
      await owner.post(`/api/spaces/${home.id}/assistants`, {
        name: 'Second',
        kite: null,
        personality: null,
        instructions: '',
        about: '',
      })
    ).json.id;
    const a = (await owner.post(routes(second), draft)).json;
    const b = (await owner.post(home.path, draft)).json;
    const kept = await space('Stays');
    const c = (await owner.post(kept.path, draft)).json;
    const remaining = async () =>
      (await yana.db.pool.query('select id from routines where id = any($1::uuid[])', [[a.id, b.id, c.id]])).rows.map(
        (r) => r.id,
      );
    await owner.request('DELETE', `/api/assistants/${second}`);
    expect((await remaining()).sort()).toEqual([b.id, c.id].sort());
    await owner.request('DELETE', `/api/spaces/${home.id}`);
    expect(await remaining()).toEqual([c.id]);
    const { user } = (await owner.get('/api/me')).json;
    await admin.request('DELETE', `/api/people/${user.id}`);
    expect(await remaining()).toEqual([]);
  });
});
