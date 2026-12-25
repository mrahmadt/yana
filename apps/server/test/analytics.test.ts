import { AnalyticsReportSchema } from '@app/cloud-protocol';
import type { AnalyticsView } from '@app/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { AnalyticsService } from '../src/analytics/analytics.service';
import { aiConnections, aiUsage, pluginServers, plugins, serverSettings, user } from '../src/db/schema';
import { PluginCatalogService, parseCatalog } from '../src/plugins/catalog';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const API = '/api/settings/analytics';
const MCP = 'https://mcp.notion.example/mcp';
const NOTION = {
  id: 'notion',
  name: 'Notion',
  summary: 'Read and write your pages.',
  publisher: 'Notion',
  homepage: 'https://notion.example',
  category: 'Work',
  tier: 'verified',
  signIn: { kind: 'self' },
  server: { address: MCP },
};
let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let analytics: AnalyticsService;

// Stands in for Yana Cloud: what it was sent, and how it answers.
let sent: { address: string; init: RequestInit }[] = [];
let status = 200;

beforeAll(async () => {
  yana = await startYana();
  analytics = yana.app.get(AnalyticsService);
  Object.assign(analytics, {
    fetchImpl: async (address: URL, init: RequestInit) => {
      sent.push({ address: String(address), init });
      return new Response('{}', { status });
    },
  });
  admin = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Olivia Admin', email: 'olivia@example.com', password: 'correct horse 1' },
    { 'x-setup-token': new URL(link ?? '').searchParams.get('token') ?? '' },
  );
});
afterAll(async () => {
  await yana?.close();
});

const stored = async () =>
  (await yana.db.db.select().from(serverSettings))[0]?.analytics as { on?: boolean; sentMonth?: string; next?: string };
const server = { name: 'Olivia’s house', timeZone: 'Asia/Riyadh' };

it('is off until the admin turns it on, and setup asks', async () => {
  expect((await admin.get('/api/setup/progress')).json.analytics).toBe(false);
  // Setup without an answer changes nothing.
  expect((await admin.put('/api/setup/server', server)).status).toBe(204);
  expect(((await admin.get(API)).json as AnalyticsView).on).toBe(false);
  expect((await admin.put('/api/setup/server', { ...server, analytics: true })).status).toBe(204);
  expect((await admin.get('/api/setup/progress')).json.analytics).toBe(true);

  expect((await yana.browser().get(API)).status).toBe(401);
  expect((await admin.put(API, { on: 'yes' })).status).toBe(400);
});

it('reports ranges and public names, and nothing that a person typed', async () => {
  const { db } = yana.db;
  const [me] = await db.select().from(user);
  const userId = me?.id ?? '';
  const [openai] = await db
    .insert(aiConnections)
    .values([
      { provider: 'openai', label: 'Olivia key', credential: 'sealed' },
      { provider: 'openai-compatible', label: 'Basement', baseUrl: 'http://10.1.2.3:8000', credential: 'sealed' },
    ])
    .returning();
  await db.update(serverSettings).set({
    aiDefaults: { assistantModel: { connectionId: openai?.id, model: 'ft:gpt:acme-corp:olivia:1' }, judgeModel: null },
  });
  const catalog = yana.app.get(PluginCatalogService);
  Object.assign(catalog, { file: parseCatalog({ format: 1, plugins: [NOTION] }) });
  const added = await db
    .insert(plugins)
    .values([
      { userId, kind: 'own', name: 'Olivia secret skill' },
      { userId, kind: 'server', name: 'My notes', source: MCP },
      { userId, kind: 'server', name: 'Intranet', source: 'https://intranet.acme.example/mcp' },
    ])
    .returning();
  await db
    .insert(pluginServers)
    .values(added.filter(({ kind }) => kind === 'server').map(({ id, source }) => ({ pluginId: id, address: source })));
  await db.insert(aiUsage).values([1, 2, 3].map(() => ({ userId, kind: 'reply' as const, model: 'gpt-6.3-astra' })));
  await db
    .insert(aiUsage)
    .values({ userId, kind: 'judge', model: 'gpt-6.3-astra', createdAt: new Date(Date.now() - 40 * 86_400_000) });

  const { report } = (await admin.get(API)).json as AnalyticsView;
  // What Yana Cloud accepts, with nothing that it would drop.
  expect(AnalyticsReportSchema.parse(report)).toEqual(report);
  expect(report).toMatchObject({
    people: '1',
    activePeople: '1',
    aiProviders: ['openai', 'openai-compatible'],
    models: { assistant: 'other', judge: 'automatic' },
    plugins: ['notion', 'other'],
    calls: { reply: '1-100' },
    backups: false,
  });
  expect(report.calls).not.toHaveProperty('judge');
  expect(JSON.stringify(report)).not.toMatch(/olivia|acme|basement|10\.1\.2\.3|riyadh|secret|yana\.test/i);
  expect(JSON.stringify(report)).not.toContain(userId);
});

it('sends one report a month, after setup, at a time of its own', async () => {
  const start = new Date('2027-03-01T00:00:00Z');
  const later = new Date('2027-03-20T00:00:00Z');
  await analytics.check(start);
  expect(await stored()).toEqual({ on: true });

  await admin.post('/api/setup/finish');
  await analytics.check(start);
  const { next = '' } = await stored();
  expect(Date.parse(next) - start.getTime()).toBeGreaterThanOrEqual(0);
  expect(Date.parse(next) - start.getTime()).toBeLessThan(7 * 86_400_000);
  expect(sent).toEqual([]);

  // It fails, is tried again, and then waits for the next month.
  status = 503;
  await expect(analytics.check(later)).rejects.toThrow('HTTP 503');
  expect((await stored()).sentMonth).toBeUndefined();
  status = 200;
  await analytics.check(later);
  await analytics.check(later);
  expect(sent).toHaveLength(2);
  expect(((await admin.get(API)).json as AnalyticsView).sentMonth).toBe('2027-03');
  expect(sent[1]?.address).toBe('http://cloud.invalid/api/analytics');
  expect(Object.keys(sent[1]?.init.headers ?? {})).toEqual(['content-type', 'user-agent']);

  // A report that Yana Cloud refuses is not sent again that month, nor shown as sent.
  const refusal = { on: true, sentMonth: '2027-03', next: '2027-04-02T00:00:00.000Z' };
  await yana.db.db.update(serverSettings).set({ analytics: refusal }).where(eq(serverSettings.id, 1));
  status = 400;
  await analytics.check(new Date('2027-04-10T00:00:00Z'));
  await analytics.check(new Date('2027-04-11T00:00:00Z'));
  status = 200;
  expect(sent).toHaveLength(3);
  expect(await stored()).toMatchObject({ sentMonth: '2027-03', refusedMonth: '2027-04' });
  await yana.db.db
    .update(serverSettings)
    .set({ analytics: { on: true } })
    .where(eq(serverSettings.id, 1));

  // Near the end of a month it is still sent in that month.
  const end = new Date('2027-04-30T20:00:00Z');
  await analytics.check(end);
  expect((await stored()).next?.slice(0, 7)).toBe('2027-04');
});

it('sends nothing once it is off, also when that happens during a report', async () => {
  sent = [];
  const day = new Date('2027-05-20T00:00:00Z');
  const due = { on: true, sentMonth: '2027-03', next: '2027-05-02T00:00:00.000Z' };
  await yana.db.db.update(serverSettings).set({ analytics: due }).where(eq(serverSettings.id, 1));
  const inner = analytics as unknown as { fetchImpl: unknown };
  const { fetchImpl } = inner;
  inner.fetchImpl = async () => {
    await admin.put(API, { on: false });
    return new Response('{}');
  };
  await analytics.check(day);
  inner.fetchImpl = fetchImpl;
  expect(await stored()).toMatchObject({ on: false, sentMonth: '2027-05' });
  await analytics.check(new Date('2027-06-20T00:00:00Z'));
  expect(sent).toEqual([]);
});
