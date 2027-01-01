import { type ServerUsage, type SpaceUsage, usageTokens } from '@app/contracts';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AiService } from '../src/ai/ai.service';
import { aiConnections } from '../src/db/schema';
import type { SecretBox } from '../src/secret-box';
import { datesBetween, localMidnight } from '../src/settings/usage.service';
import { createSetupLink } from '../src/setup/links';
import { SECRET_BOX } from '../src/tokens';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const ADMIN = { name: 'Robin Admin', email: 'admin@example.com', password: 'correct horse 1' };
const SARA = { name: 'Sara', email: 'sara@example.com', password: 'sara password 1' };

let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let sara: ReturnType<Yana['browser']>;
let adminSpace: string;
let saraSpace: string;
let saraOther: string;
let nora: string;
let leo: string;
let saraId: string;

const query = (text: string, values: unknown[] = []) => yana.db.pool.query(text, values);
const cost = (provider: string | null, status: string, usd: string | null, earlier = false) =>
  JSON.stringify({ provider, earlier, status, usd });

// One call; `at` is an SQL expression for when it was made.
async function call(values: {
  at: string;
  user: string | null;
  assistant?: string | null;
  space?: string | null;
  kind?: string;
  model: string;
  input: number | null;
  output: number | null;
  cacheRead?: number | null;
  cost: string;
}) {
  await query(
    `insert into ai_usage (created_at, user_id, assistant_id, space_id, kind, model, input, output, cache_read, cost)
     values (${values.at}, $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      values.user,
      values.assistant ?? null,
      values.space ?? null,
      values.kind ?? 'reply',
      values.model,
      values.input,
      values.output,
      values.cacheRead ?? null,
      values.cost,
    ],
  );
}

beforeAll(async () => {
  yana = await startYana();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
  admin = yana.browser();
  await admin.post('/api/auth/sign-up/email', ADMIN, { 'x-setup-token': token });
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'UTC' });
  adminSpace = (await admin.post('/api/spaces', { name: 'Admin home', assistantName: 'Main' })).json.id;
  await admin.post('/api/people', SARA);
  sara = yana.browser();
  await sara.post('/api/auth/sign-in/email', { email: SARA.email, password: SARA.password });
  saraId = (await sara.get('/api/me')).json.user.id;
  saraSpace = (await sara.post('/api/spaces', { name: 'Work', assistantName: 'Nora' })).json.id;
  saraOther = (await sara.post('/api/spaces', { name: 'Family', assistantName: 'Mila' })).json.id;
  await query('update spaces set time_zone = $1 where id = $2', ['Asia/Riyadh', saraSpace]);
  nora = (await sara.get(`/api/spaces/${saraSpace}/assistants`)).json[0].id;
  leo = (
    await sara.post(`/api/spaces/${saraSpace}/assistants`, {
      name: 'Leo',
      personality: 'calm',
      kite: null,
      instructions: '',
      about: '',
    })
  ).json.id;
  const adminId = (await admin.get('/api/me')).json.user.id;
  const day = "date_trunc('day', now() at time zone 'Asia/Riyadh') at time zone 'Asia/Riyadh'";
  // Sara's space: Nora today on the ChatGPT plan; Leo today on an API key without a price; Nora 10 days ago on
  // Copilot; a deleted assistant 40 days ago.
  await call({
    at: day,
    user: saraId,
    assistant: nora,
    space: saraSpace,
    model: 'gpt-6.3-astra',
    input: 1000,
    output: 100,
    cacheRead: 200,
    cost: cost('chatgpt', 'priced', '0.012'),
  });
  await call({
    at: day,
    user: saraId,
    assistant: leo,
    space: saraSpace,
    kind: 'embed',
    model: 'local-embed',
    input: 300,
    output: null,
    cost: cost('openai-compatible', 'no-price', null),
  });
  await call({
    at: "now() - interval '10 days'",
    user: saraId,
    assistant: nora,
    space: saraSpace,
    model: 'claude-sonnet-5.5',
    input: 2000,
    output: 200,
    cost: cost('github-copilot', 'priced', '0.006'),
  });
  await call({
    at: "now() - interval '40 days'",
    user: saraId,
    assistant: null,
    space: saraSpace,
    model: 'gpt-6.2-sol',
    input: 4000,
    output: 400,
    cost: cost('openai', 'priced', '0.012', true),
  });
  // Just before today began in Riyadh: yesterday there, so not today.
  await call({
    at: `${day} - interval '1 second'`,
    user: saraId,
    assistant: nora,
    space: saraSpace,
    model: 'gpt-6.3-astra',
    input: 10,
    output: 1,
    cost: cost('chatgpt', 'priced', '0.0001'),
  });
  // Sara's other space, the admin's space and a draft that belongs to no space.
  await call({
    at: 'now()',
    user: saraId,
    space: saraOther,
    model: 'gpt-6.2-sol',
    input: 50,
    output: 5,
    cost: cost('openai', 'priced', '0.001'),
  });
  await call({
    at: 'now()',
    user: adminId,
    space: adminSpace,
    model: 'gpt-6.2-sol',
    input: 70,
    output: 7,
    cost: cost('openai', 'priced', '0.002'),
  });
  await call({
    at: 'now()',
    user: null,
    kind: 'draft',
    model: 'gpt-6.2-sol',
    input: 90,
    output: 9,
    cost: cost('openai', 'priced', '0.003'),
  });
});

afterAll(async () => {
  await yana?.close();
});

describe('usage', () => {
  it('lets only an admin read the server and only the owner read a space', async () => {
    expect((await yana.browser().get('/api/settings/usage')).status).toBe(401);
    expect((await sara.get('/api/settings/usage')).status).toBe(403);
    expect((await admin.get(`/api/spaces/${saraSpace}/usage`)).status).toBe(404);
    expect((await sara.get(`/api/spaces/${adminSpace}/usage`)).status).toBe(404);
    expect((await admin.get('/api/settings/usage?period=week')).status).toBe(400);
    expect((await sara.get(`/api/spaces/${saraSpace}/usage?period=week`)).status).toBe(400);
  });

  it('totals a space by assistant and model in its own days, with deleted assistants together', async () => {
    const all: SpaceUsage = (await sara.get(`/api/spaces/${saraSpace}/usage?period=all`)).json;
    expect(all.timeZone).toBe('Asia/Riyadh');
    expect(all.total).toEqual({
      calls: 5,
      input: 7310,
      output: 701,
      cacheRead: 200,
      cacheWrite: null,
      usd: '0.0301',
      unpriced: 1,
    });
    expect(all.plans).toMatchObject({ calls: 3, usd: '0.0181' });
    expect(all.api).toMatchObject({ calls: 2, usd: '0.012', unpriced: 1 });
    expect(all.earlierEstimates).toBe(true);
    expect(all.assistants.map((row) => [row.name, row.calls])).toEqual([
      [null, 1],
      ['Nora', 3],
      ['Leo', 1],
    ]);
    expect(all.assistants[1]).toMatchObject({ assistantId: nora, kite: expect.any(String) });
    expect(all.models.map((row) => [row.provider, row.model])).toEqual([
      ['openai', 'gpt-6.2-sol'],
      ['github-copilot', 'claude-sonnet-5.5'],
      ['chatgpt', 'gpt-6.3-astra'],
      ['openai-compatible', 'local-embed'],
    ]);
    expect(all.models[2]?.providerLabel).toBe('ChatGPT');

    const today: SpaceUsage = (await sara.get(`/api/spaces/${saraSpace}/usage?period=today`)).json;
    expect(today.total).toMatchObject({ calls: 2, input: 1300, output: 100, usd: '0.012', unpriced: 1 });
    expect(today.earlierEstimates).toBe(false);
    const month: SpaceUsage = (await sara.get(`/api/spaces/${saraSpace}/usage`)).json;
    expect(month.period).toBe('30d');
    expect(month.total.calls).toBe(4);
    // A bar for each day of the 30, whose sum is the total; none for one day.
    expect(today.series.bars).toEqual([]);
    expect(month.series.step).toBe('day');
    expect(month.series.bars).toHaveLength(30);
    expect(month.series.bars.at(-1)).toMatchObject({ usd: '0.012', tokens: 1400 });
    for (const report of [all, month])
      expect(report.series.bars.reduce((sum, bar) => sum + bar.tokens, 0)).toBe(usageTokens(report.total));
    for (const report of [all, today, month]) {
      const sum = (rows: { calls: number }[]) => rows.reduce((total, row) => total + row.calls, 0);
      expect(sum(report.assistants)).toBe(report.total.calls);
      expect(sum(report.models)).toBe(report.total.calls);
    }
  });

  it('totals the server by model, activity and person, without anyone’s spaces or assistants', async () => {
    const all: ServerUsage = (await admin.get('/api/settings/usage?period=all')).json;
    expect(all.total.calls).toBe(8);
    expect(all.people.map((row) => [row.name, row.calls])).toEqual([
      ['Sara', 6],
      [null, 1],
      ['Robin Admin', 1],
    ]);
    expect(all.activity.map((row) => [row.kind, row.calls])).toEqual([
      ['reply', 6],
      ['embed', 1],
      ['draft', 1],
    ]);
    const text = JSON.stringify(all);
    for (const hidden of [saraSpace, nora, leo, 'Nora', 'Work']) expect(text).not.toContain(hidden);
    const empty: ServerUsage = (await admin.get('/api/settings/usage?period=today')).json;
    expect(empty.from).not.toBeNull();
  });

  it('adds up voice in the period for the admin only, apart from the model calls', async () => {
    const read = async (period: string) =>
      (await admin.get(`/api/settings/usage?period=${period}`)).json as ServerUsage;
    const { total, voice } = await read('30d');
    expect(voice).toBeNull();
    await query(
      `insert into voice_usage (created_at, user_id, kind, provider, amount) values
       (now(), $1, 'dictation', 'groq', 90000), (now(), null, 'dictation', 'groq', 30000),
       (now(), $1, 'read-aloud', 'xai', 1200), (now() - interval '40 days', $1, 'read-aloud', 'xai', 800)`,
      [saraId],
    );
    const month = await read('30d');
    expect(month.voice).toEqual({ dictationMs: 120000, readAloudCharacters: 1200, plugins: null });
    expect(month.total).toEqual(total);
    expect((await read('all')).voice).toMatchObject({ dictationMs: 120000, readAloudCharacters: 2000 });
    expect((await sara.get(`/api/spaces/${saraSpace}/usage?period=all`)).json).not.toHaveProperty('voice');
  });

  it('names every day or month between two dates', () => {
    expect(datesBetween('2026-12-30', '2027-01-02', 'day')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
    expect(datesBetween('2026-10-31', '2026-12-01', 'month')).toEqual(['2026-10-01', '2026-11-01', '2026-12-01']);
  });

  it('starts a day at its first midnight, also when the clock goes back over midnight', async () => {
    const at = async (zone: string, date: string) =>
      (await yana.db.db.execute<{ at: Date }>(sql`select ${localMidnight(zone, sql`${date}::date`)} as at`)).rows[0]
        ?.at;
    // The Azores set their clocks back from 01:00 to midnight on 25 October 2026: midnight comes twice.
    expect(new Date(String(await at('Atlantic/Azores', '2026-10-25'))).toISOString()).toBe('2026-10-25T00:00:00.000Z');
    expect(new Date(String(await at('Asia/Riyadh', '2026-12-18'))).toISOString()).toBe('2026-12-17T21:00:00.000Z');
    expect(new Date(String(await at('America/New_York', '2026-03-08'))).toISOString()).toBe('2026-03-08T05:00:00.000Z');
  });

  it('reports nothing for a space without calls, and reads no model', async () => {
    const before = (await query('select count(*)::int as n from ai_usage')).rows[0].n;
    await query('delete from ai_usage where space_id = $1', [saraOther]);
    const none: SpaceUsage = (await sara.get(`/api/spaces/${saraOther}/usage?period=all`)).json;
    expect(none).toMatchObject({ from: null, assistants: [], models: [] });
    expect(none.total).toEqual({
      calls: 0,
      input: null,
      output: null,
      cacheRead: null,
      cacheWrite: null,
      usd: null,
      unpriced: 0,
    });
    expect((await query('select count(*)::int as n from ai_usage')).rows[0].n).toBe(before - 1);
  });
});

it('names the chat, or the routine run, to a ChatGPT plan, which finds its cache by it', async () => {
  const tokens = { clientId: 'c', subject: 's', email: null, accessToken: 'a', refreshToken: 'r' };
  const credential = yana.app
    .get<SecretBox>(SECRET_BOX)
    .sealJson({ provider: 'chatgpt', tokens: { ...tokens, expiresAt: Date.now() + 3_600_000 } });
  const [row] = await yana.db.db
    .insert(aiConnections)
    .values({ provider: 'chatgpt', label: 'ChatGPT', credential })
    .returning();
  const connectionId = row?.id ?? '';
  const sessions: (string | null)[] = [];
  const real = globalThis.fetch;
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (String(input) !== 'https://api.openai.com/v1/responses') return real(input, init);
    sessions.push(new Headers(init?.headers).get('session-id'));
    return Response.json({ error: { message: 'stop here' } }, { status: 500 });
  });
  try {
    const request = { system: '', messages: [{ role: 'user' as const, content: 'Hi' }], maxRetries: 0 };
    for (const meta of [
      { kind: 'reply' as const, chatId: 'chat-1' },
      { kind: 'routine' as const, routineRunId: 'run-1' },
    ]) {
      const reply = yana.app
        .get(AiService)
        .streamReply({ connectionId, model: 'gpt-6.3-astra' }, request, AbortSignal.timeout(10_000), meta);
      await expect(reply.next()).rejects.toMatchObject({ status: 500 });
    }
    expect(sessions).toEqual(['chat-1', 'run-1']);
  } finally {
    fetch.mockRestore();
    await yana.db.db.delete(aiConnections).where(eq(aiConnections.id, connectionId));
  }
});
