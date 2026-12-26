import { join } from 'node:path';
import { parseModelCatalog } from '@app/ai';
import { type DebugReport, DebugReportSchema, debugReportText } from '@app/contracts';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ModelCatalogService } from '../src/ai/model-catalog';
import * as tables from '../src/db/schema';
import { PluginCatalogService, parseCatalog } from '../src/plugins/catalog';
import { recentErrors } from '../src/quiet-errors';
import { createSetupLink } from '../src/setup/links';
import { UpdatesService } from '../src/updates/updates.service';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const API = '/api/settings/about/report';
const NOTION = 'https://mcp.notion.example/mcp';
let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let person: ReturnType<Yana['browser']>;

// A value that must never be in a report. Each names the place it was put in, so that a failure says where it came from.
const planted: string[] = [];
const secret = (place: string) => {
  const value = `hunt-${place}-7f3a9c`;
  planted.push(value);
  return value;
};
const report = async () => (await admin.get(API)).json as DebugReport;
// A failure as the database gives it: its message holds what a person wrote, here also a line that looks like a place.
const failing = (over: object = {}) =>
  Object.assign(
    new Error(
      `Failed query ${secret('error-message')}\n    at x (${join(import.meta.dirname, '..')}/src/${secret('error-place')}.ts:1:1)`,
    ),
    over,
  );

beforeAll(async () => {
  yana = await startYana({ COMPUTERS_NETWORK: 'restricted' });
  admin = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  await admin.post(
    '/api/auth/sign-up/email',
    { name: secret('admin-name'), email: `${secret('admin-email')}@example.com`, password: 'correct horse 1' },
    { 'x-setup-token': new URL(link ?? '').searchParams.get('token') ?? '' },
  );
  await admin.put('/api/setup/server', { name: secret('server-name'), timeZone: 'Asia/Riyadh' });
  await admin.post('/api/people', { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' });
  person = yana.browser();
  await person.post('/api/auth/sign-in/email', { email: 'mira@example.com', password: 'correct horse 2' });
  // A model list is read only when it has a model of each of the three big providers.
  const row = {
    type: 'chat',
    modalities: { input: ['text'], output: ['text'] },
    capabilities: { reasoning: { supported: true, effort: ['low', 'high'] } },
    limit: { context: 1000, output: 1000 },
  };
  const list = { openai: 'gpt-6.3-astra', anthropic: 'claude-x', google: 'gemini-x' };
  const catalog = parseModelCatalog(
    'models.dev',
    Object.fromEntries(Object.entries(list).map(([id, model]) => [id, { id, models: { [model]: row } }])),
  );
  expect(catalog).not.toBeNull();
  Object.assign(yana.app.get(ModelCatalogService), { catalog });
  Object.assign(yana.app.get(PluginCatalogService), {
    file: parseCatalog({
      format: 1,
      plugins: [
        {
          id: 'notion',
          name: 'Notion',
          summary: 'Read and write your pages.',
          publisher: 'Notion',
          homepage: 'https://notion.example',
          category: 'Work',
          tier: 'verified',
          signIn: { kind: 'self' },
          server: { address: NOTION },
        },
      ],
    }),
  });
});
afterAll(() => yana?.close());

it('is for admins only', async () => {
  expect((await person.get(API)).status).toBe(403);
  expect((await yana.browser().get(API)).status).toBe(401);
});

it('says of an empty server what is true', async () => {
  expect(await report()).toMatchObject({
    install: 'release',
    lastUpdate: 'none',
    server: { cpus: expect.any(Number), memoryGb: expect.any(Number), freeDiskGb: expect.any(Number) },
    ai: { providers: [], chat: 'none', embedding: 'none' },
    setup: { memory: 'off', search: 'off', effort: 'balanced', plugins: [], remoteAccess: 'local' },
    computers: { on: false, network: 'restricted', ready: '0', problem: '0', problems: [] },
    backups: { on: false, last: 'none' },
    size: { people: '2-5', assistants: '0', groups: '0', routines: '0' },
    errors: [],
    failedReplies: [],
  });
});

it('holds none of the secrets that a full server has', async () => {
  const { db } = yana.db;
  const [me] = await db.select().from(tables.user).limit(1);
  const userId = me?.id ?? '';
  const [openai, own, odd] = await db
    .insert(tables.aiConnections)
    .values([
      { provider: 'openai', label: secret('connection-label'), credential: secret('credential') },
      {
        provider: 'openai-compatible',
        label: 'x',
        baseUrl: `http://${secret('base-url')}.lan:8000`,
        credential: 'x',
        models: [{ id: secret('listed-model'), label: secret('listed-model-label') }],
      },
      { provider: secret('provider'), label: 'x', credential: 'x' },
    ])
    .returning();
  const model = (of: { id: string } | undefined, name: string) => ({ connectionId: of?.id ?? '', model: name });
  await db.update(tables.serverSettings).set({
    aiDefaults: {
      assistantModel: model(openai, 'gpt-6.3-astra'),
      backgroundModel: model(own, secret('background-model')),
      judgeModel: null,
      dictation: { kind: 'model', model: model(own, secret('dictation-model')) },
      readAloud: {
        kind: 'connection',
        connectionId: odd?.id,
        voice: { provider: 'openai', id: secret('voice-id'), name: secret('voice-name') },
      },
      pictures: { kind: 'model', model: model(openai, `ft:gpt-6.3-astra:${secret('trained-model')}`) },
      videos: { kind: secret('videos-kind') },
    },
    memory: { mode: 'advanced', memoryModel: model(own, 'x'), embeddingModel: model(odd, secret('embedding-model')) },
    search: { engine: secret('engine'), backupEngine: null, searxngUrl: `http://${secret('searxng')}.lan` },
    remote: { mode: 'custom', customUrl: `https://${secret('remote-address')}.example.com` },
    effort: { defaultLevel: secret('effort'), highestLevel: 'thorough', overrides: {} },
    backups: { on: true, keep: 3, failure: { at: secret('backup-time'), reason: secret('backup-reason') } },
  });
  await db.insert(tables.serverSecrets).values({ name: secret('secret-name'), sealed: secret('secret-value') });

  const [space] = await db
    .insert(tables.spaces)
    .values({ userId, name: secret('space'), aboutYou: secret('about-you') })
    .returning();
  const spaceId = space?.id ?? '';
  const made = await db
    .insert(tables.assistants)
    .values(
      [1, 2, 3].map((n) => ({
        userId,
        spaceId,
        name: secret(`assistant-${n}`),
        about: secret('about'),
        instructions: secret('instructions'),
        personality: secret('personality'),
      })),
    )
    .returning();
  const [first, second, third] = made.map(({ id }) => id);
  const assistantId = first ?? '';
  await db.insert(tables.computers).values([
    { assistantId, state: 'ready' },
    { assistantId: second ?? '', state: 'problem', problem: secret('computer-problem'), problemCode: 'not-ready' },
    { assistantId: third ?? '', state: 'problem', problem: 'x', problemCode: secret('problem-code') },
  ]);
  await db.insert(tables.groups).values({ userId, spaceId, name: secret('group'), purpose: secret('group-purpose') });
  const [chat] = await db.insert(tables.chats).values({ userId, assistantId }).returning();
  const reply = { chatId: chat?.id ?? '', role: 'assistant' as const, status: 'failed' as const };
  await db.insert(tables.messages).values([
    { chatId: reply.chatId, role: 'user', text: secret('message') },
    {
      ...reply,
      text: secret('reply'),
      error: secret('reply-error'),
      errorKey: 'chat.tooLong',
      errorValues: { model: secret('reply-error-value') },
      model: `${openai?.id}:gpt-6.3-astra`,
      tools: [{ name: secret('tool') }],
    },
    { ...reply, error: 'x', errorKey: secret('reply-error-key'), model: `${own?.id}:${secret('reply-model')}` },
    {
      ...reply,
      error: secret('reply-error-no-key'),
      errorKey: `chat.${secret('reply-error-name')}`,
      model: secret('x'),
    },
  ]);
  await db.insert(tables.memoryNotes).values({ assistantId, userId, content: secret('memory-notes') });
  await db.insert(tables.memoryFacts).values({ assistantId, userId, content: secret('fact'), source: 'chat' });
  await db.insert(tables.files).values({
    userId,
    assistantId,
    name: secret('file'),
    description: secret('file-description'),
    folder: secret('folder'),
    kind: 'text',
    mediaType: 'text/plain',
    size: 1,
    sha256: secret('sha'),
    chars: 1,
  } as never);
  await db.insert(tables.vaultItems).values({
    userId,
    spaceId,
    kind: 'login',
    title: secret('vault-title'),
    note: secret('vault-note'),
    address: secret('vault-address'),
    sealed: secret('vault-sealed'),
    hint: secret('vault-hint'),
  } as never);
  const added = await db
    .insert(tables.plugins)
    .values([
      { userId, kind: 'server', name: secret('plugin'), source: NOTION },
      { userId, kind: 'server', name: 'x', source: `https://${secret('plugin-source')}.example/mcp` },
      { userId, kind: 'own', name: secret('own-plugin') },
    ])
    .returning();
  await db
    .insert(tables.pluginServers)
    .values(
      added.slice(0, 2).map(({ id, source }) => ({ pluginId: id, address: source, lastError: secret('plugin-error') })),
    );
  await db
    .insert(tables.pluginAccounts)
    .values({ pluginId: added[0]?.id ?? '', label: secret('account'), headers: secret('headers') } as never);

  // Errors that no route expected, through the server's own filter.
  const updates = yana.app.get(UpdatesService);
  const { about } = updates;
  const errors = [
    () => failing({ cause: { code: '23505', detail: secret('error-detail') } }),
    () => failing({ code: 'ECONNREFUSED', address: secret('error-address') }),
    () => failing({ code: secret('error-code'), name: secret('error-name') }),
  ];
  for (const error of errors) {
    updates.about = () => {
      throw error();
    };
    expect((await admin.get('/api/settings/about')).status).toBe(500);
  }
  updates.about = about;

  const view = await report();
  const text = debugReportText(view);
  const everything = JSON.stringify(view) + text;
  expect(planted.length).toBeGreaterThan(55);
  expect(planted.filter((value) => everything.includes(value))).toEqual([]);
  expect(everything).not.toMatch(/hunt-|7f3a9c|yana\.test|example\.com|\.lan|Riyadh|Mira|127\.0\.0\.1/i);
  for (const { id } of [...made, ...added, ...(me ? [me] : [])]) expect(everything).not.toContain(id);
  // No path of this machine.
  expect(everything).not.toContain(process.cwd());
  expect(everything).not.toMatch(/\/(home|root|app|tmp|Users)\//);

  // What is known is named; the rest is `custom` or `other`.
  expect(view).toMatchObject({
    ai: {
      providers: ['custom', 'openai', 'openai-compatible'],
      chat: 'openai/gpt-6.3-astra',
      background: 'openai-compatible/custom',
      dictation: 'openai-compatible/custom',
      readAloud: 'custom',
      pictures: 'openai/custom',
      videos: 'other',
      embedding: 'custom',
    },
    setup: {
      memory: 'advanced',
      search: 'custom',
      effort: 'other',
      plugins: ['custom', 'notion'],
      remoteAccess: 'custom',
    },
    computers: { ready: '1', problem: '2-5', problems: ['not-ready', 'other'] },
    backups: { on: true, last: 'other' },
    size: { people: '2-5', assistants: '2-5', groups: '1', routines: '0' },
  });
  expect(view.errors.map(({ code }) => code)).toEqual(['other', 'ECONNREFUSED', '23505']);
  for (const { place } of view.errors) expect(place).toMatch(/^src\/about\/about\.controller\.ts:\d+$/);
  expect(view.failedReplies.map(({ code, model: name }) => [code, name])).toEqual([
    ['other', 'custom'],
    ['other', 'openai-compatible/custom'],
    ['chat.tooLong', 'openai/gpt-6.3-astra'],
  ]);
  // The text says it all, and the schema lets nothing else through.
  for (const words of ['openai/gpt-6.3-astra', 'notion', 'ECONNREFUSED', 'chat.tooLong']) expect(text).toContain(words);
  expect(DebugReportSchema.safeParse({ ...view, name: 'x' }).success).toBe(false);
  expect(DebugReportSchema.safeParse({ ...view, ai: { ...view.ai, chat: 'two words' } }).success).toBe(false);
});

it('keeps the newest 20 errors', async () => {
  const updates = yana.app.get(UpdatesService);
  const { about } = updates;
  updates.about = () => {
    throw new TypeError('x');
  };
  for (let i = 0; i < 25; i++) await admin.get('/api/settings/about');
  updates.about = about;
  expect(recentErrors).toHaveLength(20);
  expect((await report()).errors.map(({ code }) => code)).toEqual(Array(20).fill('TypeError'));
});
