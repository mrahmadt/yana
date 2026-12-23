import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSetupLink } from '../src/setup/links';
import { VaultPaymentsService } from '../src/vault/payments';
import { PUBLIC_URL, startYana, type Yana } from './harness';

let yana: Yana;
let owner: ReturnType<Yana['browser']>;
let other: ReturnType<Yana['browser']>;
let service: VaultPaymentsService;

beforeAll(async () => {
  yana = await startYana();
  owner = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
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
  service = yana.app.get(VaultPaymentsService);
}, 180_000);

afterAll(async () => yana?.close());

const sar = (amount: number) => ({
  url: 'https://shop.example/pay',
  button: 'Pay',
  total: { shown: `${amount} SAR`, thousandths: amount * 1000, currency: 'SAR' },
});
const space = async (name: string) => {
  const { json } = await owner.post('/api/spaces', { name, assistantName: 'Nora' });
  const nora = (await owner.get(`/api/spaces/${json.id}/assistants`)).json[0].id as string;
  return { path: `/api/spaces/${json.id}/payments`, book: service.book(json.id, nora), nora };
};
const LIMIT = { currency: 'SAR', total: 500_000, period: 'week', each: 200_000 };

describe('payments of a space', () => {
  it('lists each payment once, newest first, and removes one; nobody else sees them', async () => {
    const home = await space('Home');
    expect((await owner.get(home.path)).json).toEqual({ limit: null, payments: [] });
    expect(await home.book.take('a', 'shop.example', sar(84))).toBeNull();
    expect(await home.book.take('a', 'shop.example', sar(84))).toBeNull();
    expect(await home.book.take('b', 'other.example', { url: '', button: 'Pay', total: null })).toBeNull();
    const { payments } = (await owner.get(home.path)).json;
    expect(payments).toMatchObject([
      { site: 'other.example', shown: null, amount: null, assistant: 'Nora' },
      { site: 'shop.example', shown: '84 SAR', amount: 84_000, currency: 'SAR' },
    ]);
    expect((await other.get(home.path)).status).toBe(404);
    expect((await other.put(`${home.path}/limit`, LIMIT)).status).toBe(404);
    expect((await other.request('DELETE', `${home.path}/${payments[0].id}`)).status).toBe(404);
    expect((await owner.request('DELETE', `${home.path}/${payments[0].id}`)).status).toBe(204);
    await home.book.putBack('a');
    expect((await owner.get(home.path)).json.payments).toEqual([]);
  });

  it('refuses over the limits, in another currency and without a total; a removed payment frees its amount', async () => {
    const { path, book } = await space('Limits');
    expect((await owner.put(`${path}/limit`, { ...LIMIT, total: null, each: null })).status).toBe(400);
    expect((await owner.put(`${path}/limit`, LIMIT)).json.limit).toMatchObject({ ...LIMIT, used: 0 });
    expect(await book.refusal(sar(200))).toBeNull();
    expect((await book.refusal(sar(201)))?.line).toBe('201 SAR is over the limit of 200 SAR for one purchase');
    expect((await book.refusal({ ...sar(1), total: null }))?.line).toContain('no total could be read');
    const dollars = { ...sar(1), total: { shown: '$1.00', thousandths: 1000, currency: 'USD' } };
    expect((await book.refusal(dollars))?.line).toContain('$1.00 is not in SAR');

    // Two at once: only one of the two fits.
    await book.take('a', 'shop.example', sar(200));
    const both = await Promise.all([
      book.take('b', 'shop.example', sar(200)),
      book.take('c', 'shop.example', sar(200)),
    ]);
    expect(both.filter((one) => one === null)).toHaveLength(1);
    expect(both.find((one) => one)?.line).toBe(
      '200 SAR is over what is left of the limit of 500 SAR a week (100 SAR left)',
    );
    const view = (await owner.get(path)).json;
    expect(view.limit.used).toBe(400_000);
    await owner.request('DELETE', `${path}/${view.payments[0].id}`);
    expect(await book.refusal(sar(200))).toBeNull();

    expect((await owner.request('DELETE', `${path}/limit`)).status).toBe(204);
    expect(await book.refusal(sar(9000))).toBeNull();
  });

  it.each(['day', 'week', 'month'] as const)('a %s starts anew at the person’s midnight', async (period) => {
    const { path, book } = await space(`Each ${period}`);
    const { limit } = (await owner.put(`${path}/limit`, { ...LIMIT, period })).json;
    // The next start is a midnight in Riyadh; one period before it is this one's start.
    const next = new Date(`${limit.resets}T00:00:00+03:00`);
    expect(next.getTime()).toBeGreaterThan(Date.now());
    if (period === 'week') expect(new Date(`${limit.resets}T00:00:00Z`).getUTCDay()).toBe(0);
    if (period === 'month') expect(limit.resets).toMatch(/-01$/);
    const start = new Date(`${limit.resets}T00:00:00Z`);
    if (period === 'month') start.setUTCMonth(start.getUTCMonth() - 1);
    else start.setUTCDate(start.getUTCDate() - (period === 'week' ? 7 : 1));
    const began = start.getTime() - 3 * 3_600_000;
    await book.take(`old ${period}`, 'shop.example', sar(150));
    const move = (at: number) =>
      yana.db.pool.query('update vault_payments set at = $1 where call_key = $2', [new Date(at), `old ${period}`]);
    await move(began - 1000);
    expect((await owner.get(path)).json.limit.used).toBe(0);
    await move(began);
    expect((await owner.get(path)).json.limit.used).toBe(150_000);
  });

  it('keeps the 50 newest, and the older ones that a month still counts', async () => {
    const { path, book, nora } = await space('Many');
    const spaceId = path.split('/')[3];
    await yana.db.pool.query(
      `insert into vault_payments (space_id, assistant_id, call_key, site, at)
       select $1, $2, 'many ' || n, 'shop.example', now() - n * interval '1 day' from generate_series(1, 60) n`,
      [spaceId, nora],
    );
    await book.take('newest', 'new.example', sar(1));
    const { rows } = await yana.db.pool.query('select count(*)::int as n from vault_payments where space_id = $1', [
      spaceId,
    ]);
    expect(rows[0].n).toBe(50);
    const { payments } = (await owner.get(path)).json;
    expect(payments).toHaveLength(50);
    expect(payments[0].site).toBe('new.example');
  });
});
