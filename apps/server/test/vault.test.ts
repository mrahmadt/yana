import { networkInterfaces } from 'node:os';
import ssh2 from 'ssh2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SecretBox } from '../src/secret-box';
import { createSetupLink } from '../src/setup/links';
import { openValue } from '../src/vault/seal';
import { makeKey, openSsh } from '../src/vault/ssh';
import { totpCode } from '../src/vault/totp';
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

  it('saves logins with other addresses and more fields, hidden ones sealed and kept on edit', async () => {
    const home = await space('Logins');
    const login = {
      kind: 'login',
      title: 'Airline',
      note: 'Flights for the family.',
      address: 'https://www.saudia.com/en/login?next=1',
      more: ['https://saudia.com/', '', 'https://www.saudia.com'],
      username: 'omar.haddad',
      password: 'Blue-Window-83!',
      fields: [
        { label: 'Membership number', value: ' 7720 4410 93 ', secret: false },
        // Letters that no id has: four digits alone can also be part of a random one.
        { label: 'Passport PIN', value: 'PIN-4417', secret: true },
      ],
    };
    const added = await owner.post(home.path, login);
    expect(added.status).toBe(201);
    expect(added.json).toMatchObject({
      kind: 'login',
      address: 'https://www.saudia.com',
      more: ['https://saudia.com'],
      username: 'omar.haddad',
      fields: [
        { label: 'Membership number', secret: false, value: '7720 4410 93' },
        { label: 'Passport PIN', secret: true, value: null },
      ],
    });
    const id = added.json.id as string;
    const pin = added.json.fields[1].id as string;
    for (const response of [added, await owner.get(home.path), await owner.get(`${home.path}/${id}`)]) {
      expect(JSON.stringify(response.json)).not.toContain('Blue-Window');
      expect(JSON.stringify(response.json)).not.toContain('PIN-4417');
    }
    const { rows } = await yana.db.pool.query('select sealed, details from vault_items where id = $1', [id]);
    expect(rows[0].sealed).not.toContain('Blue-Window');
    expect(JSON.stringify(rows[0].details)).not.toContain('PIN-4417');

    await owner.post('/api/vault/unlock', { password: 'correct horse 1' });
    const value = async (field?: string) =>
      (await owner.post(`${home.path}/${id}/value`, { for: 'show', ...(field && { field }) })).json.value;
    expect(await value()).toBe('Blue-Window-83!');
    expect(await value(pin)).toBe('PIN-4417');
    expect((await owner.post(`${home.path}/${id}/value`, { for: 'show', field: added.json.fields[0].id })).status).toBe(
      400,
    );

    // An edit without the password and with the hidden field empty keeps both; a new password replaces it.
    const fields = [
      { id: pin, label: 'Passport PIN', value: '', secret: true },
      { label: 'Seat', value: 'Window', secret: false },
    ];
    const kept = await owner.patch(`${home.path}/${id}`, { ...login, password: undefined, fields });
    expect(kept.status).toBe(200);
    expect(kept.json.fields.map((field: { label: string }) => field.label)).toEqual(['Passport PIN', 'Seat']);
    expect(await value()).toBe('Blue-Window-83!');
    expect(await value(pin)).toBe('PIN-4417');
    await owner.patch(`${home.path}/${id}`, {
      ...login,
      password: 'New-Pass-1',
      fields: [{ id: pin, label: 'PIN', value: '9999', secret: true }],
    });
    expect(await value()).toBe('New-Pass-1');
    expect(await value(pin)).toBe('9999');
    const history = (await owner.get(`${home.path}/${id}/history`)).json as { what: string; field: string | null }[];
    expect(history.slice(0, 3)).toMatchObject([
      { what: 'shown', field: 'PIN' },
      { what: 'shown', field: null },
      { what: 'keyReplaced' },
    ]);
    await owner.request('DELETE', '/api/vault/unlock');

    const refused = async (change: Record<string, unknown>) => {
      const response = await owner.post(home.path, { ...login, ...change });
      expect(response.status).toBe(400);
      return String(response.json.message);
    };
    expect(await refused({ password: '' })).toMatch(/^password:/);
    expect(await refused({ address: 'http://www.saudia.com' })).toMatch(/^address:/);
    expect(await refused({ more: ['http://www.saudia.com'] })).toMatch(/^more:/);
    expect(await refused({ address: 'http://127.0.0.1', unencrypted: true })).toMatch(/^address:/);
    // A device on the person's network: without https only when the person accepted that.
    expect(await refused({ address: 'http://192.168.1.1' })).toMatch(/^address: .*not encrypted/);
    const router = await owner.post(home.path, { ...login, address: 'http://192.168.1.1/login', unencrypted: true });
    expect(router).toMatchObject({ status: 201, json: { address: 'http://192.168.1.1' } });
    expect(await refused({ more: Array.from({ length: 11 }, (_, n) => `https://s${n}.example.com`) })).toMatch(/more/);
    expect(await refused({ fields: [{ label: '', value: 'x', secret: false }] })).toMatch(/^fields:/);
    expect(await refused({ fields: [{ label: 'PIN', value: '', secret: true }] })).toMatch(/^fields:/);
    expect(
      await refused({
        fields: [
          { label: 'A', value: '1', secret: false },
          { label: 'a', value: '2', secret: false },
        ],
      }),
    ).toMatch(/^fields:/);
    expect(await refused({ kind: 'wallet' })).toMatch(/^kind:/);
    // A hidden field of another item cannot be kept by its id.
    expect(await refused({ fields: [{ id: pin, label: 'PIN', value: '', secret: true }] })).toMatch(/^fields:/);
  });

  it('makes a login’s authenticator codes on the server and keeps its backup codes sealed', async () => {
    const home = await space('Two-step');
    const secret = 'JBSWY3DPEHPK3PXP';
    const login = {
      kind: 'login',
      title: 'Amazon',
      address: 'https://www.amazon.sa',
      username: 'omar@example.com',
      password: 'Tr!ck-Pony-47',
      totp: `otpauth://totp/Amazon:omar?secret=${secret.toLowerCase()}&issuer=Amazon`,
      backup: '4821-0937\n\n7720-1184\n4821-0937\n',
    };
    const added = await owner.post(home.path, login);
    expect(added.status).toBe(201);
    expect(added.json).toMatchObject({ totp: { digits: 6, period: 30 }, backup: 2 });
    expect(JSON.stringify(added.json)).not.toContain(secret);
    const id = added.json.id as string;
    const value = (field: string, extra: Record<string, unknown> = {}) =>
      owner.post(`${home.path}/${id}/value`, { for: 'show', field, ...extra });
    expect((await value('totp')).status).toBe(403);
    await owner.post('/api/vault/unlock', { password: 'correct horse 1' });
    const code = (await value('totp')).json;
    const expected = totpCode({ secret, algorithm: 'SHA1', digits: 6, period: 30 });
    expect(code.value).toMatch(/^\d{6}$/);
    // Not compared when the code may have changed between the two.
    if (expected.left > 2 && expected.left < 28) expect(code.value).toBe(expected.code);
    expect(code.left).toBeGreaterThan(0);
    expect(code.left).toBeLessThanOrEqual(30);
    expect((await value('totp', { again: true })).status).toBe(200);
    expect((await value('backup')).json.value).toBe('4821-0937\n7720-1184');
    const history = (await owner.get(`${home.path}/${id}/history`)).json as { what: string; field: string | null }[];
    expect(history.map((event) => event.field)).toEqual(['@backup', '@totp', null]);

    // Kept when an edit leaves them out, replaced by new ones, removed when asked.
    const edit = (change: Record<string, unknown>) =>
      owner.patch(`${home.path}/${id}`, {
        ...login,
        password: undefined,
        totp: undefined,
        backup: undefined,
        ...change,
      });
    expect((await edit({})).json).toMatchObject({ totp: { digits: 6 }, backup: 2 });
    expect((await value('totp', { again: true })).json.value).toMatch(/^\d{6}$/);
    expect(
      (await edit({ totp: 'otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8&period=60' })).json.totp,
    ).toEqual({
      digits: 8,
      period: 60,
    });
    expect((await value('totp', { again: true })).json.value).toMatch(/^\d{8}$/);
    expect((await edit({ backup: 'AAAA\nBBBB\nCCCC' })).json.backup).toBe(3);
    expect((await value('backup')).json.value).toBe('AAAA\nBBBB\nCCCC');
    expect((await value('backup')).status).toBe(200);
    const cleared = await edit({ clear: ['totp', 'backup'] });
    expect(cleared.json).toMatchObject({ totp: null, backup: 0 });
    expect((await value('totp')).status).toBe(400);
    expect((await value('backup')).status).toBe(400);
    expect(await value(undefined as unknown as string).then((r) => r.json.value)).toBe('Tr!ck-Pony-47');
    await owner.request('DELETE', '/api/vault/unlock');

    for (const totp of [
      'not a key',
      'ABC',
      'otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP',
      'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&digits=7',
    ])
      expect((await owner.post(home.path, { ...login, totp })).json.message).toMatch(/^totp:/);
    expect(
      (await owner.post(home.path, { ...login, backup: Array.from({ length: 51 }, (_, n) => `c${n}`).join('\n') })).json
        .message,
    ).toMatch(/^backup:/);
  });

  it('imports logins, skipping the ones it has and refusing what does not fit', async () => {
    const home = await space('Import');
    await owner.post(home.path, {
      kind: 'login',
      title: 'GitHub',
      address: 'https://github.com',
      username: 'omar',
      password: 'x',
    });
    const logins = [
      {
        title: 'Amazon',
        address: 'https://www.amazon.sa',
        username: 'omar@example.com',
        password: 'a',
        totp: 'JBSWY3DPEHPK3PXP',
      },
      { title: 'GitHub again', address: 'https://github.com/login', username: 'OMAR', password: 'b' },
      { title: 'Amazon twice', address: 'https://www.amazon.sa', username: 'omar@example.com', password: 'c' },
      { title: 'Router', address: 'http://192.168.1.1', username: 'admin', password: 'd' },
    ];
    const result = await owner.post(`${home.path}/import`, { logins });
    expect(result.status).toBe(201);
    expect(result.json).toEqual({ added: 1, duplicates: 2, failed: 1 });
    const items = (await owner.get(home.path)).json.items as { title: string; id: string; totp: unknown }[];
    const amazon = items.find((item) => item.title === 'Amazon');
    expect(amazon?.totp).toEqual({ digits: 6, period: 30 });
    expect(
      (await owner.get(`${home.path}/${amazon?.id}/history`)).json.map((event: { what: string }) => event.what),
    ).toEqual(['imported']);
    expect((await other.post(`${home.path}/import`, { logins })).status).toBe(404);

    const { rows } = await yana.db.pool.query('select user_id from spaces where id = $1', [home.id]);
    await yana.db.pool.query(
      `insert into vault_items (user_id, space_id, kind, title, sealed)
       select $1, $2, 'apiKey', 'Key ' || n, 'x' from generate_series(1, 997) as n`,
      [rows[0].user_id, home.id],
    );
    const many = ['a', 'b', 'c'].map((name) => ({
      title: name,
      address: `https://${name}.example.com`,
      username: '',
      password: 'p',
    }));
    const full = await owner.post(`${home.path}/import`, { logins: many });
    expect(full.status).toBe(409);
    expect(full.json.message).toMatch(/room for 1 more/);
    expect((await owner.get(home.path)).json.items).toHaveLength(999);
  });

  it('saves cards with a sealed number and code, and contacts in the open, a card naming its billing contact', async () => {
    const home = await space('Cards');
    const contact = await owner.post(home.path, {
      kind: 'contact',
      title: 'Home',
      name: 'Omar Haddad',
      email: 'omar@example.com',
      phone: '+966 50 123 4567',
      street: 'King Fahd Road 12',
      city: 'Riyadh',
      postal: '12345',
      country: 'SA',
    });
    expect(contact.status).toBe(201);
    expect(contact.json).toMatchObject({ kind: 'contact', name: 'Omar Haddad', city: 'Riyadh', country: 'SA' });
    const card = await owner.post(home.path, {
      kind: 'card',
      title: 'Visa, personal',
      number: '4242 4242 4242 4242',
      expiry: '8/2028',
      name: 'OMAR HADDAD',
      cvc: '123',
      contactId: contact.json.id,
    });
    expect(card.status).toBe(201);
    expect(card.json).toMatchObject({
      kind: 'card',
      brand: 'visa',
      hint: '4242',
      expiry: '08/28',
      cvc: true,
      contactId: contact.json.id,
    });
    expect(JSON.stringify(card.json)).not.toContain('4242424242424242');
    const id = card.json.id as string;
    const { rows } = await yana.db.pool.query('select sealed, details from vault_items where id = $1', [id]);
    expect(rows[0].sealed).not.toContain('4242424242424242');
    // The contact's random id may hold these three digits itself.
    expect(rows[0].details.contactId).toBe(contact.json.id);
    expect(JSON.stringify({ ...rows[0].details, contactId: null })).not.toContain('123');

    await owner.post('/api/vault/unlock', { password: 'correct horse 1' });
    const value = async (field?: string) =>
      (await owner.post(`${home.path}/${id}/value`, { for: 'show', ...(field && { field }) })).json;
    expect((await value()).value).toBe('4242424242424242');
    expect((await value('cvc')).value).toBe('123');
    expect((await owner.post(`${home.path}/${contact.json.id}/value`, { for: 'show' })).status).toBe(400);

    // An edit keeps the number and code unless new ones come; the code can be removed.
    const edit = (change: Record<string, unknown>) =>
      owner.patch(`${home.path}/${id}`, {
        title: 'Visa',
        expiry: '09/29',
        name: 'OMAR HADDAD',
        contactId: null,
        ...change,
      });
    expect((await edit({})).json).toMatchObject({ hint: '4242', cvc: true, expiry: '09/29', contactId: null });
    expect((await value()).value).toBe('4242424242424242');
    expect((await edit({ number: '5555 5555 5555 4444', clear: ['cvc'] })).json).toMatchObject({
      brand: 'mastercard',
      hint: '4444',
      cvc: false,
    });
    expect((await value()).value).toBe('5555555555554444');
    expect((await owner.post(`${home.path}/${id}/value`, { for: 'show', field: 'cvc' })).status).toBe(400);
    const history = (await owner.get(`${home.path}/${id}/history`)).json as { what: string; field: string | null }[];
    expect(history.map((event) => event.what).slice(0, 3)).toEqual(['shown', 'keyReplaced', 'shown']);
    await owner.request('DELETE', '/api/vault/unlock');

    const refused = async (body: Record<string, unknown>) => {
      const response = await owner.post(home.path, body);
      expect(response.status).toBe(400);
      return String(response.json.message);
    };
    const visa = { kind: 'card', title: 'Card', number: '4242424242424242', expiry: '08/28' };
    expect(await refused({ ...visa, number: '4242424242424241' })).toMatch(/^number:/);
    expect(await refused({ ...visa, number: '' })).toMatch(/^number:/);
    expect(await refused({ ...visa, expiry: '13/28' })).toMatch(/^expiry:/);
    expect(await refused({ ...visa, cvc: '12' })).toMatch(/^cvc:/);
    expect(await refused({ ...visa, contactId: id })).toMatch(/^contactId:/);
    expect(await refused({ kind: 'contact', title: 'Work', name: '' })).toMatch(/^name:/);
    expect(await refused({ kind: 'contact', title: 'Work', name: 'Omar', email: 'not-an-email' })).toMatch(/^email:/);
    expect(await refused({ kind: 'contact', title: 'Work', name: 'Omar', country: 'Saudi' })).toMatch(/country/);
  });

  it('seals the details of an identity document, keeps them on an edit, and removes the ones it is told to', async () => {
    const home = await space('Documents');
    const body = {
      kind: 'document',
      title: 'Passport',
      type: 'passport',
      country: 'SA',
      number: 'K7741952',
      given: 'Omar Ahmed',
      family: 'Haddad',
      birth: '1990-03-17',
      expires: '2031-05-20',
    };
    const made = await owner.post(home.path, body);
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({
      kind: 'document',
      type: 'passport',
      country: 'SA',
      expires: '2031-05-20',
      saved: ['number', 'given', 'family', 'birth'],
    });
    const id = made.json.id as string;
    const { rows } = await yana.db.pool.query('select v::text as row from vault_items v where id = $1', [id]);
    for (const text of [JSON.stringify(made.json), rows[0].row])
      for (const value of ['K7741952', 'Omar Ahmed', 'Haddad', '1990-03-17']) expect(text).not.toContain(value);

    await owner.post('/api/vault/unlock', { password: 'correct horse 1' });
    const value = async (field?: string) =>
      (await owner.post(`${home.path}/${id}/value`, { for: 'show', ...(field && { field }) })).json.value;
    expect([await value(), await value('birth'), await value('issued')]).toEqual(['K7741952', '1990-03-17', undefined]);
    const edit = { title: 'Passport', type: 'passport', authority: 'Jeddah Passports', clear: ['birth'] };
    const changed = await owner.patch(`${home.path}/${id}`, edit);
    expect(changed.json).toMatchObject({ saved: ['number', 'given', 'family', 'authority'], expires: '2031-05-20' });
    expect([await value(), await value('birth'), await value('authority')]).toEqual([
      'K7741952',
      undefined,
      'Jeddah Passports',
    ]);
    const history = (await owner.get(`${home.path}/${id}/history`)).json as { what: string; field: string | null }[];
    expect(history.slice(0, 3)).toMatchObject([
      { what: 'shown', field: '@authority' },
      { what: 'shown', field: null },
      { what: 'changed' },
    ]);

    // A copy opens in the other space.
    const other = await space('Documents, copy');
    const copy = await owner.post(`${home.path}/${id}/copy`, { spaceId: other.path.split('/')[3] });
    expect((await owner.post(`${other.path}/${copy.json.id}/value`, { for: 'show' })).json.value).toBe('K7741952');
    await owner.request('DELETE', '/api/vault/unlock');
    for (const [change, field] of [
      [{ number: ' ' }, 'number'],
      [{ title: '' }, 'title'],
      [{ birth: '2090-01-01' }, 'birth'],
      [{ issued: '1990-13-01' }, 'issued'],
      [{ type: 'visa' }, 'type'],
    ] as const) {
      const refused = await owner.post(home.path, { ...body, ...change });
      expect([refused.status, String(refused.json.message)]).toEqual([400, expect.stringMatching(`^${field}:`)]);
    }
  });

  it('saves command variables with one name per vault, API keys given to commands, and notes for the owner only', async () => {
    const home = await space('Variables');
    const variable = await owner.post(home.path, { kind: 'variable', name: 'DEPLOY_TOKEN', value: 'dpl_77Ka0Q2mXk19' });
    expect(variable.status).toBe(201);
    expect(variable.json).toMatchObject({
      kind: 'variable',
      title: 'DEPLOY_TOKEN',
      name: 'DEPLOY_TOKEN',
      hint: 'Xk19',
    });
    expect(JSON.stringify(variable.json)).not.toContain('dpl_77Ka0Q2mXk19');

    // An API key given to commands takes a name of the same vault's names; another space may reuse it.
    const key = await owner.post(home.path, { ...notion, commandVar: 'NOTION_TOKEN' });
    expect(key.json.commandVar).toBe('NOTION_TOKEN');
    const plain = await owner.post(home.path, notion);
    expect(plain.json.commandVar).toBeNull();
    const refused = async (body: Record<string, unknown>, path = home.path, patch = false) => {
      const response = patch ? await owner.patch(path, body) : await owner.post(path, body);
      expect(response.status).toBe(400);
      return String(response.json.message);
    };
    expect(await refused({ kind: 'variable', name: 'NOTION_TOKEN', value: 'x' })).toMatch(/^name: This vault already/);
    expect(await refused({ ...notion, commandVar: 'DEPLOY_TOKEN' })).toMatch(/^commandVar: This vault already/);
    expect(await refused({ kind: 'variable', name: 'github-token', value: 'x' })).toMatch(/^name:/);
    expect(await refused({ kind: 'variable', name: 'PATH', value: 'x' })).toMatch(/^name: The computer/);
    expect(await refused({ kind: 'variable', name: 'EMPTY' })).toMatch(/^value:/);
    expect(await refused({ ...notion, commandVar: 'lower' })).toMatch(/^commandVar:/);
    const other = await space('Other');
    expect((await owner.post(other.path, { kind: 'variable', name: 'DEPLOY_TOKEN', value: 'y' })).status).toBe(201);

    // An edit keeps the value, may rename to a free name, and keeps its own name.
    const id = variable.json.id as string;
    expect((await owner.patch(`${home.path}/${id}`, { name: 'DEPLOY_TOKEN', note: 'Deploys' })).json).toMatchObject({
      hint: 'Xk19',
      note: 'Deploys',
    });
    expect(await refused({ name: 'NOTION_TOKEN' }, `${home.path}/${id}`, true)).toMatch(/^name:/);
    expect(
      (await owner.patch(`${home.path}/${key.json.id}`, { ...notion, key: undefined, commandVar: null })).json
        .commandVar,
    ).toBeNull();
    expect((await owner.post(home.path, { kind: 'variable', name: 'NOTION_TOKEN', value: 'z' })).status).toBe(201);

    // A note: its text is sealed, shown after Confirm it's you, and no assistant may be given it.
    const text = 'Network: Haddad-5G\nPassword: Sunny-Garden-2049';
    const note = await owner.post(home.path, { kind: 'note', title: 'Home Wi-Fi', text });
    expect(note.status).toBe(201);
    expect(JSON.stringify(note.json)).not.toContain('Sunny');
    expect(note.json).toMatchObject({ kind: 'note', title: 'Home Wi-Fi', except: [], ask: false });
    expect(await refused({ kind: 'note', title: 'Empty', text: '  ' })).toMatch(/^text:/);
    expect((await owner.put(`${home.path}/${note.json.id}/access`, { except: [], ask: true })).status).toBe(400);
    await owner.post('/api/vault/unlock', { password: 'correct horse 1' });
    const shown = async (itemId: string) =>
      (await owner.post(`${home.path}/${itemId}/value`, { for: 'show' })).json.value;
    expect(await shown(note.json.id)).toBe(text);
    expect(await shown(id)).toBe('dpl_77Ka0Q2mXk19');
    await owner.patch(`${home.path}/${note.json.id}`, { title: 'Wi-Fi' });
    expect(await shown(note.json.id)).toBe(text);
    await owner.patch(`${home.path}/${note.json.id}`, { title: 'Wi-Fi', text: 'New' });
    expect(await shown(note.json.id)).toBe('New');
    await owner.request('DELETE', '/api/vault/unlock');
  });

  it('keeps an expiry date, a card’s from its month, and copies an item to another space with its value', async () => {
    const home = await space('Expiry');
    const work = await space('Work');
    const key = await owner.post(home.path, { ...notion, commandVar: 'NOTION_TOKEN', expires: '2027-01-15' });
    expect(key.json.expires).toBe('2027-01-15');
    expect((await owner.post(home.path, { ...notion, expires: '15/01/2027' })).status).toBe(400);
    const id = key.json.id as string;
    // An edit without `expires` keeps it; null clears it.
    expect(
      (await owner.patch(`${home.path}/${id}`, { ...notion, key: undefined, commandVar: 'NOTION_TOKEN' })).json.expires,
    ).toBe('2027-01-15');
    expect(
      (
        await owner.patch(`${home.path}/${id}`, {
          ...notion,
          key: undefined,
          commandVar: 'NOTION_TOKEN',
          expires: null,
        })
      ).json.expires,
    ).toBeNull();
    await owner.patch(`${home.path}/${id}`, {
      ...notion,
      key: undefined,
      commandVar: 'NOTION_TOKEN',
      expires: '2027-02-01',
    });
    const card = await owner.post(home.path, {
      kind: 'card',
      title: 'Visa',
      number: '4242424242424242',
      expiry: '02/28',
      expires: '2030-01-01',
    });
    expect(card.json.expires).toBe('2028-02-29');

    // A copy: same words and value, default access, a fresh history; the variable name must be free there.
    await owner.put(`${home.path}/${id}/access`, { except: [], ask: true });
    const copy = await owner.post(`${home.path}/${id}/copy`, { spaceId: work.id });
    expect(copy.status).toBe(201);
    expect(copy.json).toMatchObject({
      kind: 'apiKey',
      title: 'Notion, work',
      hint: KEY.slice(-4),
      commandVar: 'NOTION_TOKEN',
      expires: '2027-02-01',
      ask: false,
      except: [],
    });
    expect(copy.json.id).not.toBe(id);
    await owner.post('/api/vault/unlock', { password: 'correct horse 1' });
    expect((await owner.post(`${work.path}/${copy.json.id}/value`, { for: 'show' })).json.value).toBe(KEY);
    await owner.request('DELETE', '/api/vault/unlock');
    const events = async (path: string) =>
      ((await owner.get(`${path}/history`)).json as { what: string; field: string | null }[]).slice(0, 2);
    expect(await events(`${work.path}/${copy.json.id}`)).toEqual([
      expect.objectContaining({ what: 'shown' }),
      expect.objectContaining({ what: 'copiedFrom', field: 'Expiry' }),
    ]);
    expect((await events(`${home.path}/${id}`))[0]).toMatchObject({ what: 'copiedTo', field: 'Work' });
    expect((await owner.post(`${home.path}/${id}/copy`, { spaceId: work.id })).status).toBe(409);
    expect((await owner.post(`${home.path}/${id}/copy`, { spaceId: home.id })).status).toBe(400);

    // A card's billing contact stays behind; another person's space is refused.
    const contact = await owner.post(home.path, { kind: 'contact', title: 'Home', name: 'Omar' });
    await owner.patch(`${home.path}/${card.json.id}`, { title: 'Visa', expiry: '02/28', contactId: contact.json.id });
    expect((await owner.post(`${home.path}/${card.json.id}/copy`, { spaceId: work.id })).json.contactId).toBeNull();
    const theirs = await other.post('/api/spaces', { name: 'Theirs', assistantName: 'Nora' });
    expect((await owner.post(`${home.path}/${id}/copy`, { spaceId: theirs.json.id })).status).toBe(400);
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

describe('vault: SSH keys', () => {
  // A server that accepts one public key for omar, with an identity that can change.
  const sshServer = async () => {
    const identity = () => ssh2.utils.generateKeyPairSync('ed25519').private;
    let accepted = '';
    const signedIn: string[] = [];
    const listen = async (key: string, port = 0) => {
      const server = new ssh2.Server({ hostKeys: [key] }, (client) => {
        client
          .on('authentication', (ctx) => {
            const ours =
              ctx.method === 'publickey' &&
              ctx.username === 'omar' &&
              accepted.includes(ctx.key.data.toString('base64'));
            if (!ours) return ctx.reject(['publickey']);
            if (ctx.signature) signedIn.push(ctx.username);
            ctx.accept();
          })
          .on('error', () => {});
      });
      await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
      return server;
    };
    let server = await listen(identity());
    const { port } = server.address() as { port: number };
    return {
      port,
      signedIn,
      accept: (key: string) => {
        accepted = key;
      },
      replace: async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        server = await listen(identity(), port);
      },
      close: () => server.close(),
    };
  };

  it('makes a key, tests it, and signs in only to the identity the person confirmed', async () => {
    const home = await space('Servers');
    const server = await sshServer();
    const body = { kind: 'ssh', title: 'Web', address: '127.0.0.1', port: server.port, username: 'omar', make: true };
    const added = await owner.post(home.path, body);
    expect(added.status).toBe(201);
    expect(added.json).toMatchObject({ kind: 'ssh', port: server.port, passphrase: false, fingerprint: null });
    expect(added.json.publicKey).toMatch(/^ssh-ed25519 \S+ yana$/);
    expect(JSON.stringify(added.json)).not.toContain('PRIVATE KEY');
    const item = `${home.path}/${added.json.id}`;
    const test = async () => (await owner.post(`${item}/test`)).json;

    expect(await test()).toMatchObject({ result: 'refused' });
    server.accept(added.json.publicKey);
    const found = await test();
    expect(found).toMatchObject({ result: 'new', type: 'ssh-ed25519' });
    expect((await owner.put(`${item}/fingerprint`, { fingerprint: 'mine' })).status).toBe(400);
    expect((await other.post(`${item}/test`)).status).toBe(404);
    expect((await other.put(`${item}/fingerprint`, { fingerprint: found.fingerprint })).status).toBe(404);
    const trusted = await owner.put(`${item}/fingerprint`, { fingerprint: found.fingerprint });
    expect(trusted.json.fingerprint).toBe(found.fingerprint);
    expect((await test()).result).toBe('ok');

    const before = server.signedIn.length;
    await server.replace();
    expect(await test()).toMatchObject({ result: 'changed' });
    expect(server.signedIn.length).toBe(before);

    // An edit keeps the key and the identity; another port is another server.
    const { make: _, ...kept } = body;
    const edited = await owner.patch(item, { ...kept, title: 'Web server' });
    expect(edited.json).toMatchObject({ publicKey: added.json.publicKey, fingerprint: found.fingerprint });
    expect((await owner.patch(item, { ...kept, port: 2222 })).json.fingerprint).toBeNull();
    server.close();
  });

  it('takes a key with a passphrase, says what is wrong with others, and shows it only after Confirm it’s you', async () => {
    const home = await space('Own keys');
    const pair = ssh2.utils.generateKeyPairSync('ed25519', {
      passphrase: 'open sesame',
      cipher: 'aes256-ctr',
      rounds: 4,
    });
    const body = { kind: 'ssh', title: 'Box', address: 'box.example.com', username: 'omar' };
    const said = async (more: object) => (await owner.post(home.path, { ...body, ...more })).json.message;
    expect(await said({})).toContain('Paste the private key');
    expect(await said({ key: 'hello' })).toContain('not a private SSH key');
    expect(await said({ key: pair.public })).toContain('public key');
    expect(await said({ key: pair.private })).toContain('has a passphrase');
    expect(await said({ key: pair.private, passphrase: 'no' })).toContain('not the passphrase');
    expect(await said({ key: pair.private, passphrase: 'open sesame', address: 'omar@box' })).toContain('Enter only');
    const added = await owner.post(home.path, {
      ...body,
      key: pair.private.replace(/\n/g, '\r\n'),
      passphrase: 'open sesame',
    });
    expect(added.json).toMatchObject({ passphrase: true, port: 22 });
    expect(pair.public).toContain(added.json.publicKey.split(' ')[1]);
    const value = `${home.path}/${added.json.id}/value`;
    await owner.request('DELETE', '/api/vault/unlock');
    expect((await owner.post(value, { for: 'show' })).status).toBe(403);
    await owner.post('/api/vault/unlock', { password: 'correct horse 1' });
    expect((await owner.post(value, { for: 'show' })).json.value.trim()).toBe(pair.private.trim());
    expect((await owner.post(value, { for: 'copy', field: 'passphrase' })).json.value).toBe('open sesame');
  });

  it('never reaches Yana’s own machine or internal network', async () => {
    const { key } = makeKey();
    const own = Object.values(networkInterfaces())
      .flatMap((list) => list ?? [])
      .find((each) => !each.internal && each.family === 'IPv4')?.address;
    for (const host of ['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1', '169.254.169.254', '0.0.0.0', own ?? ''])
      expect((await openSsh({ host, port: 22, username: 'x', fingerprint: null }, { key }, false)).test).toEqual({
        result: 'notAllowed',
      });
    expect(
      (await openSsh({ host: 'no.such.invalid', port: 22, username: 'x', fingerprint: null }, { key }, false)).test,
    ).toEqual({ result: 'notFound' });
  });
});
