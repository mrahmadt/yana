import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SecretBox } from '../src/secret-box';
import { createSetupLink } from '../src/setup/links';
import { openValue } from '../src/vault/seal';
import { PUBLIC_URL, startYana, type Yana } from './harness';

let yana: Yana;
let owner: ReturnType<Yana['browser']>;
let other: ReturnType<Yana['browser']>;
const box = new SecretBox(Buffer.alloc(32, 7).toString('base64'));

beforeAll(async () => {
  yana = await startYana();
  owner = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
  await owner.post(
    '/api/auth/sign-up/email',
    { name: 'Sam', email: 'sam@example.com', password: 'correct horse 1' },
    {
      'x-setup-token': token,
    },
  );
  await owner.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  const second = { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' };
  await owner.post('/api/people', second);
  other = yana.browser();
  await other.post('/api/auth/sign-in/email', { email: second.email, password: second.password });
});

afterAll(async () => yana?.close());

const space = async (name: string) => {
  const { json } = await owner.post('/api/spaces', { name, assistantName: 'Nora' });
  return { id: json.id as string, path: `/api/spaces/${json.id}/vault` };
};

const KEY = 'secret_8f2KQm41xP0aZr7Tq3f9a';
const notion = {
  title: 'Notion, work',
  note: 'For my work notes.',
  address: 'https://api.notion.com/',
  key: KEY,
  sentAs: 'bearer',
  headers: [['Notion-Version', '2022-06-28']],
};

describe('vault: API keys', () => {
  it('adds, lists, opens, edits and removes a key, and never sends the key or its sealed form back', async () => {
    const home = await space('Home');
    const added = await owner.post(home.path, notion);
    expect(added.status).toBe(201);
    expect(added.json).toMatchObject({
      kind: 'apiKey',
      title: 'Notion, work',
      address: 'https://api.notion.com',
      sentAs: 'bearer',
      headerName: null,
      headers: [['Notion-Version', '2022-06-28']],
      hint: '3f9a',
    });
    const list = await owner.get(home.path);
    expect(list.json).toMatchObject({ limit: 1000, items: [{ id: added.json.id }] });
    const one = await owner.get(`${home.path}/${added.json.id}`);
    expect(one.json.title).toBe('Notion, work');

    const { rows } = await yana.db.pool.query('select sealed from vault_items where id = $1', [added.json.id]);
    const sealed = rows[0].sealed as string;
    expect(sealed).not.toContain(KEY);
    for (const response of [added, list, one]) {
      expect(JSON.stringify(response.json)).not.toContain(KEY);
      expect(JSON.stringify(response.json)).not.toContain(sealed);
    }
    expect(openValue(box, added.json.id, sealed)).toBe(KEY);

    // An edit without a key keeps the sealed one; with a key it replaces it.
    const kept = await owner.patch(`${home.path}/${added.json.id}`, { ...notion, key: undefined, title: 'Notion' });
    expect(kept.json).toMatchObject({ title: 'Notion', hint: '3f9a' });
    expect(
      (await yana.db.pool.query('select sealed from vault_items where id = $1', [added.json.id])).rows[0].sealed,
    ).toBe(sealed);
    const replaced = await owner.patch(`${home.path}/${added.json.id}`, {
      ...notion,
      key: 'new-key-WXYZ',
      sentAs: 'header',
      headerName: 'X-API-Key',
      headers: [],
    });
    expect(replaced.json).toMatchObject({ hint: 'WXYZ', sentAs: 'header', headerName: 'X-API-Key', headers: [] });

    expect((await owner.request('DELETE', `${home.path}/${added.json.id}`)).status).toBe(204);
    expect((await owner.get(home.path)).json.items).toEqual([]);
    expect(
      (await yana.db.pool.query('select count(*)::int as n from vault_items where id = $1', [added.json.id])).rows[0].n,
    ).toBe(0);
    expect((await owner.request('DELETE', `${home.path}/${added.json.id}`)).status).toBe(404);
  });

  it('does not open a sealed value copied to another item', async () => {
    const home = await space('Copies');
    const a = (await owner.post(home.path, notion)).json;
    const b = (await owner.post(home.path, { ...notion, title: 'Other', key: 'another-key' })).json;
    const { rows } = await yana.db.pool.query('select sealed from vault_items where id = $1', [a.id]);
    await yana.db.pool.query('update vault_items set sealed = $1 where id = $2', [rows[0].sealed, b.id]);
    expect(() => openValue(box, b.id, rows[0].sealed)).toThrow();
    expect(openValue(box, a.id, rows[0].sealed)).toBe(KEY);
  });

  it('refuses addresses that are not https or are inside a network, and wrong headers', async () => {
    const home = await space('Checks');
    const refused = async (change: Record<string, unknown>) => {
      const response = await owner.post(home.path, { ...notion, ...change });
      expect(response.status).toBe(400);
      return String(response.json.message);
    };
    expect(await refused({ title: '  ' })).toMatch(/^title:/);
    expect(await refused({ address: 'http://api.notion.com' })).toMatch(/^address: .*https/);
    for (const address of [
      'https://192.168.1.20:8123',
      'https://10.0.0.2',
      'https://[::1]',
      'https://localhost',
      'https://homeassistant.local',
      'https://router',
    ])
      expect(await refused({ address })).toMatch(/^address: .*inside a network/);
    expect(await refused({ address: 'https://user:pass@api.notion.com' })).toMatch(/^address:/);
    expect(await refused({ key: '' })).toMatch(/^key:/);
    expect(await refused({ key: 'a\nb' })).toMatch(/^key:/);
    expect(await refused({ sentAs: 'header', headerName: '' })).toMatch(/^headerName:/);
    expect(await refused({ sentAs: 'header', headerName: 'Cookie' })).toMatch(/^headerName:/);
    expect(await refused({ sentAs: 'basic' })).toMatch(/^basicUser:/);
    expect(await refused({ headers: [['Authorization', 'Bearer x']] })).toMatch(/^headers:/);
    expect(
      await refused({
        headers: [
          ['A', '1'],
          ['a', '2'],
        ],
      }),
    ).toMatch(/^headers:/);
    expect(await refused({ headers: [['Bad Name', '1']] })).toMatch(/^headers:/);
    expect(await refused({ headers: Array.from({ length: 11 }, (_, n) => [`H${n}`, 'v']) })).toMatch(/^headers/);
    // Empty header rows of the form are dropped, not refused.
    const ok = await owner.post(home.path, {
      ...notion,
      headers: [
        ['', ''],
        ['X-Ok', ' 1 '],
      ],
    });
    expect(ok.json.headers).toEqual([['X-Ok', '1']]);
    expect((await owner.post(home.path, { ...notion, address: 'https://8.8.8.8/v1' })).status).toBe(201);
  });

  it('sets who may use an item: all but the assistants kept from it, and whether they ask first', async () => {
    const home = await space('Access');
    const elsewhere = await space('Access elsewhere');
    const assistant = async (spaceId: string, name: string) =>
      (
        await owner.post(`/api/spaces/${spaceId}/assistants`, {
          name,
          personality: 'calm',
          kite: null,
          instructions: '',
          about: '',
        })
      ).json.id as string;
    const sami = await assistant(home.id, 'Sami');
    const lina = await assistant(home.id, 'Lina');
    const stranger = await assistant(elsewhere.id, 'Omar');
    const item = (await owner.post(home.path, notion)).json;
    expect(item).toMatchObject({ except: [], ask: false });

    const set = await owner.put(`${home.path}/${item.id}/access`, { except: [sami, sami], ask: true });
    expect(set.status).toBe(200);
    expect(set.json).toMatchObject({ except: [sami], ask: true });
    expect((await owner.get(home.path)).json.items[0]).toMatchObject({ except: [sami], ask: true });
    // An edit keeps who may use it.
    expect((await owner.patch(`${home.path}/${item.id}`, { ...notion, key: undefined })).json).toMatchObject({
      except: [sami],
      ask: true,
    });

    expect((await owner.put(`${home.path}/${item.id}/access`, { except: [stranger], ask: false })).status).toBe(400);
    expect((await owner.put(`${home.path}/${item.id}/access`, { except: ['nope'], ask: false })).status).toBe(400);
    expect((await other.put(`${home.path}/${item.id}/access`, { except: [], ask: false })).status).toBe(404);
    expect((await owner.get(`${home.path}/${item.id}`)).json).toMatchObject({ except: [sami], ask: true });

    const both = await owner.put(`${home.path}/${item.id}/access`, { except: [lina, sami], ask: false });
    expect(both.json.except.sort()).toEqual([lina, sami].sort());
    // Deleting an assistant drops it from the item.
    expect((await owner.request('DELETE', `/api/assistants/${sami}`)).status).toBe(204);
    expect((await owner.get(`${home.path}/${item.id}`)).json.except).toEqual([lina]);
    expect((await owner.put(`${home.path}/${item.id}/access`, { except: [], ask: false })).json.except).toEqual([]);
  });

  it('shows and copies a value only after Confirm it’s you, for 5 minutes, and lists the events', async () => {
    const home = await space('Show');
    const item = (await owner.post(home.path, notion)).json;
    const value = (purpose: string, who = owner) => who.post(`${home.path}/${item.id}/value`, { for: purpose });
    expect((await value('show')).status).toBe(403);
    expect((await owner.get('/api/vault/unlock')).json).toEqual({ until: null });

    const wrong = await owner.post('/api/vault/unlock', { password: 'not it' });
    expect(wrong.status).toBe(400);
    expect(wrong.json.message).toMatch(/isn’t right/);
    const right = await owner.post('/api/vault/unlock', { password: 'correct horse 1' });
    expect(right.status).toBe(200);
    const left = new Date(right.json.until).getTime() - Date.now();
    expect(left).toBeGreaterThan(4.9 * 60_000);
    expect(left).toBeLessThanOrEqual(5 * 60_000);
    expect((await owner.get('/api/vault/unlock')).json.until).toBe(right.json.until);

    const shown = await value('show');
    expect(shown.status).toBe(200);
    expect(shown.json).toEqual({ value: KEY });
    expect((await value('copy')).json).toEqual({ value: KEY });
    // Another person, unlocked or not, never reaches it.
    await other.post('/api/vault/unlock', { password: 'correct horse 2' });
    expect((await value('show', other)).status).toBe(404);

    await owner.patch(`${home.path}/${item.id}`, { ...notion, key: undefined, title: 'Notion again' });
    await owner.patch(`${home.path}/${item.id}`, { ...notion, key: 'new-key-1234' });
    await owner.put(`${home.path}/${item.id}/access`, { except: [], ask: true });
    const history = (await owner.get(`${home.path}/${item.id}/history`)).json as { what: string }[];
    expect(history.map((event) => event.what)).toEqual([
      'access',
      'keyReplaced',
      'changed',
      'copied',
      'shown',
      'added',
    ]);
    expect((await other.get(`${home.path}/${item.id}/history`)).status).toBe(404);

    expect((await owner.request('DELETE', '/api/vault/unlock')).status).toBe(204);
    expect((await value('show')).status).toBe(403);

    // Only the 20 newest events stay.
    await owner.post('/api/vault/unlock', { password: 'correct horse 1' });
    for (let n = 0; n < 20; n++) await value('copy');
    const kept = (await owner.get(`${home.path}/${item.id}/history`)).json as { what: string }[];
    expect(kept).toHaveLength(20);
    expect(kept.every((event) => event.what === 'copied')).toBe(true);
    expect(
      (await yana.db.pool.query('select count(*)::int as n from vault_events where item_id = $1', [item.id])).rows[0].n,
    ).toBe(20);
    await owner.request('DELETE', '/api/vault/unlock');
  });

  it('waits after five wrong passwords, and the window ends with the session', async () => {
    const third = yana.browser();
    const person = { name: 'Lina', email: 'lina@example.com', password: 'correct horse 3' };
    await owner.post('/api/people', person);
    await third.post('/api/auth/sign-in/email', { email: person.email, password: person.password });
    for (let n = 0; n < 5; n++) expect((await third.post('/api/vault/unlock', { password: 'nope' })).status).toBe(400);
    const waiting = await third.post('/api/vault/unlock', { password: person.password });
    expect(waiting.status).toBe(429);

    const fourth = yana.browser();
    await fourth.post('/api/auth/sign-in/email', { email: 'sam@example.com', password: 'correct horse 1' });
    expect((await fourth.post('/api/vault/unlock', { password: 'correct horse 1' })).status).toBe(200);
    const before = (await yana.db.pool.query('select count(*)::int as n from vault_unlocks')).rows[0].n;
    await fourth.post('/api/auth/sign-out', {});
    expect((await yana.db.pool.query('select count(*)::int as n from vault_unlocks')).rows[0].n).toBe(before - 1);
  });

  it('keeps each vault to its person and its space, and goes with the space', async () => {
    const home = await space('Private');
    const elsewhere = await space('Elsewhere');
    const item = (await owner.post(home.path, notion)).json;
    expect((await other.get(home.path)).status).toBe(404);
    expect((await other.get(`${home.path}/${item.id}`)).status).toBe(404);
    expect((await other.post(home.path, notion)).status).toBe(404);
    expect((await other.patch(`${home.path}/${item.id}`, notion)).status).toBe(404);
    expect((await other.request('DELETE', `${home.path}/${item.id}`)).status).toBe(404);
    // The item is reached only through its own space.
    expect((await owner.get(`${elsewhere.path}/${item.id}`)).status).toBe(404);
    expect((await owner.get(elsewhere.path)).json.items).toEqual([]);

    expect((await owner.request('DELETE', `/api/spaces/${home.id}`)).status).toBeLessThan(300);
    expect(
      (await yana.db.pool.query('select count(*)::int as n from vault_items where space_id = $1', [home.id])).rows[0].n,
    ).toBe(0);
  });

  it('holds at most 1,000 items in a space, also when two are added at once', async () => {
    const home = await space('Full');
    const { rows } = await yana.db.pool.query('select user_id from spaces where id = $1', [home.id]);
    await yana.db.pool.query(
      `insert into vault_items (user_id, space_id, kind, title, sealed)
       select $1, $2, 'apiKey', 'Key ' || n, 'x' from generate_series(1, 999) as n`,
      [rows[0].user_id, home.id],
    );
    const [first, second] = await Promise.all([owner.post(home.path, notion), owner.post(home.path, notion)]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    expect((await owner.get(home.path)).json.items).toHaveLength(1000);
  });
});
