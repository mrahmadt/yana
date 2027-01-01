import sharp from 'sharp';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createSetupLink } from '../src/setup/links';
import { SiteIcons } from '../src/vault/site-icons';
import { PUBLIC_URL, startYana, type Yana } from './harness';

let yana: Yana;
let owner: ReturnType<Yana['browser']>;
let other: ReturnType<Yana['browser']>;
let path: string;
let red: Buffer;
// The websites that were looked for, and whether the outside service could be asked.
const looked: [string, boolean][] = [];

beforeAll(async () => {
  red = await sharp({ create: { width: 96, height: 96, channels: 4, background: '#ff0000' } })
    .png()
    .toBuffer();
  yana = await startYana();
  yana.app.get(SiteIcons).find = async (host, outside) => {
    looked.push([host, outside]);
    return host === 'www.shop.com' || (outside && host === 'api.service.com') ? red : null;
  };
  owner = yana.browser();
  const token = new URL((await createSetupLink(yana.db.db, PUBLIC_URL)) ?? '').searchParams.get('token') ?? '';
  await owner.post(
    '/api/auth/sign-up/email',
    { name: 'Sam', email: 'sam@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token },
  );
  await owner.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  const second = { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' };
  await owner.post('/api/people', second);
  other = yana.browser();
  await other.post('/api/auth/sign-in/email', { email: second.email, password: second.password });
  const { json } = await owner.post('/api/spaces', { name: 'Home', assistantName: 'Nora' });
  path = `/api/spaces/${json.id}/vault`;
});
afterAll(async () => yana?.close());

const settled = () =>
  vi.waitFor(async () => {
    const { json } = await owner.get(path);
    expect(json.finding).toBe(false);
    return json.items as { id: string; title: string; icon?: string }[];
  });
const login = (title: string, address: string) =>
  owner.post(path, { kind: 'login', title, address, username: 'sam', password: 'a password' });

it('finds the icon of a login and of an API key once, and shows it to its owner only', async () => {
  await owner.put('/api/settings/site-icons', { outside: false });
  const shop = (await login('Shop', 'https://www.shop.com')).json;
  expect((await login('Shop again', 'https://www.shop.com')).status).toBe(201);
  expect((await login('Router', 'https://192.168.1.1')).status).toBe(201);
  const key = { title: 'Service', address: 'https://api.service.com/v1', key: 'a-key', sentAs: 'bearer' };
  expect((await owner.post(path, key)).status).toBe(201);
  expect((await owner.get(path)).json.finding).toBe(true);

  const items = await settled();
  const icon = (title: string) => items.find((item) => item.title === title)?.icon;
  expect(icon('Shop')).toBeTruthy();
  expect(icon('Shop again')).toBe(icon('Shop'));
  expect(icon('Router')).toBeUndefined();
  expect(icon('Service')).toBeUndefined();
  expect(looked.toSorted()).toEqual([
    ['api.service.com', false],
    ['www.shop.com', false],
  ]);

  const shown = await owner.raw('GET', `${path}/${shop.id}/icon`);
  expect(shown.status).toBe(200);
  expect(shown.headers['content-type']).toBe('image/png');
  expect(shown.body.equals(red)).toBe(true);
  expect((await other.raw('GET', `${path}/${shop.id}/icon`)).status).toBe(404);
});

it('looks again for the missing ones when the admin turns the outside service on, which only an admin can', async () => {
  expect((await other.put('/api/settings/site-icons', { outside: true })).status).toBe(403);
  expect((await owner.put('/api/settings/site-icons', { outside: true })).status).toBe(204);
  expect((await owner.get('/api/settings/site-icons')).json).toEqual({ outside: true });
  looked.length = 0;
  expect((await owner.get(path)).json.finding).toBe(true);
  expect((await settled()).find((item) => item.title === 'Service')?.icon).toBeTruthy();
  expect(looked).toEqual([['api.service.com', true]]);
});

it('looks again for an old icon and keeps it when it is not found', async () => {
  await yana.db.pool.query("update site_icons set checked_at = now() - interval '31 days'");
  yana.app.get(SiteIcons).find = async () => null;
  const before = (await owner.get(path)).json;
  expect(before.finding).toBe(false);
  await vi.waitFor(async () => {
    const { rows } = await yana.db.pool.query("select 1 from site_icons where checked_at < now() - interval '1 day'");
    expect(rows).toEqual([]);
  });
  expect((await settled()).find((item) => item.title === 'Shop')?.icon).toBeTruthy();
});
