import { createServer } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { type ManagedPlugin, managedPolicy } from '@app/contracts';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { Config } from '../src/config';
import { createDb, migrateDb } from '../src/db';
import {
  assistantPluginAccounts,
  assistantPlugins,
  assistants,
  managedPlugins,
  pluginAccounts,
  pluginSkills,
  plugins,
  pluginTools,
  routines,
  spaces,
  user,
} from '../src/db/schema';
import type { PluginCatalogService } from '../src/plugins/catalog';
import { ManagedService, managedView, servingPolicy } from '../src/plugins/managed.service';
import { materializeInstallation } from '../src/plugins/managed-materialization';
import { readServer } from '../src/plugins/mcp';
import { startDatabase, stopDatabase } from './database';

const image = `ghcr.io/example/test@sha256:${'a'.repeat(64)}`;
const next = image.replace('aaaa', 'bbbb');
const skills = [{ name: 'guide', description: 'When checking', instructions: 'Read the report.' }];
const companion = {
  github: { address: 'https://github.com/example/test', commit: 'a'.repeat(40), folder: 'plugin' },
  skills: { guide: 'required' },
} as const;
const text = { en: 'Key', ar: 'مفتاح', es: 'Clave' };
const settings = {
  key: { scope: 'installation', header: 'X-Report-Key', tools: ['report'], label: text, help: text },
} as const;
const headers = [
  { name: 'X-Report-Key', description: 'Report key', format: 'string', isRequired: true, isSecret: true },
];
let container: StartedPostgreSqlContainer;
let store: ReturnType<typeof createDb>;
let assistantId: string;
const command = vi.fn();
let entry: ManagedPlugin;
function release(pin: string, extras: object = {}) {
  return {
    id: 'reports',
    name: 'Reports',
    access: 'installation',
    managed: { version: '1.0.0', packages: [{ identifier: pin, transport: { headers } }] },
    settings,
    ...extras,
  } as unknown as ManagedPlugin;
}
const catalog = {
  managedBlocked: () => false,
  managedPackage: (_id: string, pin: string) => (entry.managed.packages[0].identifier === pin ? entry : undefined),
  read: async () => {},
  managedListings: () => [entry],
} as unknown as PluginCatalogService;
let service: ManagedService;
const requests: string[] = [];
let invalidTools = false;
const eventsOnly = createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  const { method, id } = JSON.parse(body);
  requests.push(method);
  res.writeHead(200, { 'content-type': 'application/json' }).end(
    JSON.stringify({
      jsonrpc: '2.0',
      id,
      result:
        method === 'tools/list'
          ? { tools: [1, 2].map(() => ({ name: 'duplicate', inputSchema: { type: 'object' } })) }
          : {
              supportedVersions: ['2026-07-28'],
              capabilities: invalidTools ? { tools: {} } : { extensions: { 'io.modelcontextprotocol/events': {} } },
              ttlMs: 0,
              cacheScope: 'private',
            },
    }),
  );
});
function offerEvents() {
  if (!service.client) throw new Error('Missing manager');
  vi.mocked(service.client.managedStream).mockImplementation(async () =>
    connect((eventsOnly.address() as AddressInfo).port, '127.0.0.1'),
  );
}

beforeAll(async () => {
  container = await startDatabase();
  store = createDb(container.getConnectionUri());
  await migrateDb(store.db);
  await store.db.insert(user).values({ id: 'alice', name: 'Alice', email: 'alice@example.org' });
  const [space] = await store.db.insert(spaces).values({ userId: 'alice', name: 'Work' }).returning();
  if (!space) throw new Error('Missing space');
  const [assistant] = await store.db
    .insert(assistants)
    .values({ spaceId: space.id, userId: 'alice', name: 'Sam' })
    .returning();
  if (!assistant) throw new Error('Missing assistant');
  assistantId = assistant.id;
  await new Promise<void>((resolve) => eventsOnly.listen(0, '127.0.0.1', resolve));
});
afterAll(async () => {
  eventsOnly.closeAllConnections();
  eventsOnly.close();
  await stopDatabase(store.pool, container);
});
beforeEach(async () => {
  invalidTools = false;
  requests.length = 0;
  await store.db.delete(plugins);
  await store.db.delete(managedPlugins);
  entry = release(image);
  command.mockReset().mockResolvedValue({ state: 'running', image, port: '8080', health: 'healthy' });
  service = new ManagedService(
    store.db,
    {
      COMPUTERS_NETWORK: 'restricted',
      COMPUTERS_SECRET: 'x'.repeat(40),
      COMPUTERS_URL: 'http://manager.invalid',
    } as Config,
    catalog,
  );
  if (!service.client) throw new Error('Missing manager');
  vi.spyOn(service.client, 'managed').mockImplementation(command);
  vi.spyOn(service.client, 'managedStream').mockRejectedValue(new Error('offline'));
});

it('rejects required services, same-image rewrites and access changes, including on retained storage', async () => {
  entry = release(image, { hostServices: { required: ['data.read.v1'] } });
  expect(await service.install('alice', 'reports', image)).toBeNull();
  entry = release(image);
  const row = await service.install('alice', 'reports', image);
  if (!row) throw new Error('Missing installation');
  entry = release(image, { hostServices: { optional: ['data.read.v1'] } });
  expect(await service.install('alice', 'reports', image)).toBeNull();
  command.mockResolvedValue({ state: 'absent' });
  await service.tick();
  expect(command.mock.calls.map(([, c]) => c.action)).toEqual(['status']);
  entry = release(next, { hostServices: { required: ['data.read.v1'] } });
  expect(await service.change('alice', row.id, { action: 'upgrade', image: next })).toBeNull();
  entry = release(next, { access: 'linked', settings: undefined });
  expect(await service.change('alice', row.id, { action: 'upgrade', image: next })).toBeNull();
  await service.change('alice', row.id, { action: 'remove', deleteData: false });
  await service.tick();
  expect(await service.install('alice', 'reports', next)).toBeNull();
});

it('uses the approved policy for ensure, hides keys and discovers tools without credentials', async () => {
  const handler = toNodeHandler(
    createMcpHandler(() => {
      const server = new McpServer({ name: 'reports', version: '1' });
      server.registerTool('report', { description: 'Report' }, async () => ({ content: [] }));
      return server;
    }),
  );
  const received: unknown[] = [];
  const http = createServer(async (req, res) => {
    received.push(req.headers['x-report-key'] ?? req.headers.authorization);
    let body = '';
    for await (const part of req) body += part;
    await handler(req, res, body ? JSON.parse(body) : undefined);
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  try {
    const row = await service.install('alice', 'reports', image);
    if (!row || !service.client) throw new Error('Missing installation');
    vi.mocked(service.client.managedStream).mockImplementation(async () =>
      connect((http.address() as AddressInfo).port, '127.0.0.1'),
    );
    expect(
      managedView({
        ...row,
        desired: 'paused',
        state: 'paused',
        previousPolicy: row.policy,
        policy: { access: 'installation' },
      }),
    ).toMatchObject({
      policy: row.policy,
      canSaveKey: false,
    });
    expect(managedView(row)).toMatchObject({
      canSaveKey: true,
      keyState: 'missing',
      credentialRevision: 0,
      policy: { access: 'installation' },
    });
    await store.db.update(managedPlugins).set({ credential: 'private-value', credentialRevision: 1 });
    command.mockResolvedValueOnce({ state: 'absent' });
    await service.tick();
    expect(command).toHaveBeenCalledWith(
      row.id,
      expect.objectContaining({ action: 'ensure', policy: { access: 'installation', settings, headers } }),
    );
    await service.tick();
    expect(await store.db.select().from(pluginTools)).toMatchObject([{ pluginId: row.id, name: 'report' }]);
    const access = service.discoveryAccess('alice', row.id);
    expect(await readServer(`managed:${row.id}`, access)).toMatchObject({ tools: [{ name: 'report' }] });
    const client = await access.managed?.();
    if (!client) throw new Error('Missing discovery client');
    try {
      const count = received.length;
      await expect(client.callTool({ name: 'report', arguments: {} })).rejects.toThrow();
      expect(received).toHaveLength(count);
    } finally {
      await client.close();
    }
    expect(received.length).toBeGreaterThan(0);
    expect(received.every((value) => value === undefined)).toBe(true);
    const overview = await service.overview('alice');
    expect(overview.catalog).toMatchObject([{ policy: { access: 'installation' } }]);
    expect(overview.installations).toMatchObject([{ keyState: 'saved', credentialRevision: 1 }]);
    expect(JSON.stringify(overview)).not.toContain('private-value');
    await store.db.update(managedPlugins).set({ credentialRejected: true });
    expect((await service.overview('alice')).installations).toMatchObject([{ keyState: 'rejected' }]);
    await expect(service.authorization('alice', row.id)).rejects.toThrow();
    await expect(service.installationRoute('bob', row.id)).rejects.toThrow();
    const route = await service.installationRoute('alice', row.id);
    await service.change('alice', row.id, { action: 'pause' });
    await expect(route.request(route.endpoint)).rejects.toThrow();
  } finally {
    http.closeAllConnections();
    http.close();
  }
});

it('distinguishes temporary companion outages from review conflicts', async () => {
  entry = release(image, { companion });
  vi.stubGlobal('fetch', async () => new Response('', { status: 503 }));
  try {
    await expect(service.preview('reports', image)).rejects.toMatchObject({ status: 503 });
    await expect(service.install('alice', 'reports', image, skills)).rejects.toMatchObject({ status: 503 });
    expect(await store.db.select().from(managedPlugins)).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('stages verified guidance and switches the policy, skills and permissions only when running', async () => {
  offerEvents();
  entry = release(image, { companion });
  const body = '---\nname: guide\ndescription: When checking\n---\nRead the report.';
  vi.stubGlobal('fetch', async (url: string) =>
    url.includes('api.github.com')
      ? Response.json({
          tree: [
            {
              type: 'blob',
              mode: '100644',
              path: 'plugin/skills/guide/SKILL.md',
              size: body.length,
              sha: 'aba270ecb0ff97db453a46deb60c2d35dd517516',
            },
          ],
          truncated: false,
        })
      : new Response(body),
  );
  try {
    expect(await service.preview('reports', image)).toMatchObject({ skills, policy: { companion } });
    expect(await service.install('alice', 'reports', image)).toBeNull();
    expect(await service.install('alice', 'reports', image, [])).toBeNull();
    expect(
      await service.install(
        'alice',
        'reports',
        image,
        skills.map((skill) => ({ ...skill, instructions: 'Different instructions.' })),
      ),
    ).toBeNull();
    const row = await service.install('alice', 'reports', image, skills);
    if (!row) throw new Error('Missing installation');
    expect(await store.db.select().from(plugins)).toEqual([]);
    await service.tick();
    const targets = await store.db.select().from(pluginAccounts);
    expect(targets).toMatchObject([{ pluginId: row.id, installationOnly: true, signIn: null, headers: null }]);
    expect(await store.db.select().from(assistantPlugins)).toEqual([]);
    await store.db.insert(assistantPlugins).values({ assistantId, pluginId: row.id });
    await store.db.update(managedPlugins).set({ credential: 'sealed' });
    await service.change('alice', row.id, { action: 'pause' });
    await service.tick();
    await service.change('alice', row.id, { action: 'enable' });
    await service.tick();
    expect(await store.db.select().from(assistantPlugins)).toHaveLength(1);
    entry = release(next, { companion: { ...companion, skills: { guide: 'optional' } } });
    expect(await service.change('alice', row.id, { action: 'upgrade', image: next })).toBeNull();
    const pending = await service.change('alice', row.id, { action: 'upgrade', image: next, reviewed: skills });
    if (!pending) throw new Error('Missing upgrade');
    expect(servingPolicy(pending)).toMatchObject({ companion });
    expect(pending.credential).toBe('sealed');
    expect(await store.db.select().from(pluginSkills)).toMatchObject(skills);
    expect(await store.db.select().from(assistantPlugins)).toHaveLength(1);
    command.mockResolvedValue({ state: 'running', image: next, health: 'healthy', port: '8080' });
    await service.tick();
    expect(await service.get('alice', row.id)).toMatchObject({
      state: 'running',
      previousPolicy: null,
      credential: 'sealed',
    });
    expect(await store.db.select().from(assistantPlugins)).toEqual([]);
    expect(await store.db.select().from(pluginAccounts)).toEqual(targets);
    await store.db.update(managedPlugins).set({ credential: 'saved-after-upgrade' });
    await service.change('alice', row.id, { action: 'remove', deleteData: false });
    await service.tick();
    expect(await store.db.select().from(plugins)).toEqual([]);
    expect(await service.get('alice', row.id)).toMatchObject({
      state: 'retained',
      companionSkills: null,
      credential: null,
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps grants, skill identities and the key when only the reviewed pin changes', async () => {
  offerEvents();
  const policy = managedPolicy(release(image, { companion }));
  const [row] = await store.db
    .insert(managedPlugins)
    .values({
      plugin: 'reports',
      userId: 'alice',
      owner: 'alice',
      image,
      policy,
      companionSkills: skills,
      credential: 'sealed',
    })
    .returning();
  if (!row) throw new Error('Missing installation');
  await service.tick();
  await store.db.insert(assistantPlugins).values({ assistantId, pluginId: row.id });
  const original = await store.db.select().from(pluginSkills);
  await store.db.update(managedPlugins).set({
    state: 'pending',
    image: next,
    previousImage: image,
    previousPolicy: policy,
    policy: { ...policy, companion: { ...companion, github: { ...companion.github, commit: 'b'.repeat(40) } } },
  });
  command.mockResolvedValue({ state: 'running', image: next, health: 'healthy', port: '8080' });
  await service.tick();
  expect(await service.get('alice', row.id)).toMatchObject({ state: 'running', credential: 'sealed' });
  expect(await store.db.select().from(assistantPlugins)).toHaveLength(1);
  expect(await store.db.select().from(pluginSkills)).toEqual(original);
});

it('carries scheduled reads across an unchanged release without reviving stale approvals', async () => {
  const db = store.db;
  const policy = managedPolicy(entry);
  const [row] = await db
    .insert(managedPlugins)
    .values({
      owner: 'alice',
      userId: 'alice',
      plugin: 'reports',
      image,
      policy,
      credential: 'sealed',
      credentialRevision: 2,
    })
    .returning();
  if (!row) throw Error('missing installation');
  const discovery = {
    name: 'Reports',
    tools: [
      {
        name: 'report',
        description: 'Report',
        schema: {},
        hash: 'known',
        readOnly: true,
        callers: 'assistant' as const,
        view: null,
      },
    ],
  };
  await db.transaction((tx) => materializeInstallation(tx, row, 'Reports', discovery));
  const [target] = await db.select().from(pluginAccounts);
  if (!target) throw Error('missing target');
  await db.insert(assistantPlugins).values({ assistantId, pluginId: row.id });
  await db.insert(assistantPluginAccounts).values({ assistantId, pluginId: row.id, accountId: target.id });
  for (const [name, hash, credentialRevision] of [
    ['current', 'known', 2],
    ['old key', 'known', 1],
    ['old definition', 'changed', 2],
  ] as const)
    await db.insert(routines).values({
      userId: 'alice',
      assistantId,
      name,
      message: 'Check',
      kind: 'work',
      pluginCheck: {
        pluginId: row.id,
        plugin: 'Reports',
        accountId: target.id,
        account: null,
        hash,
        tool: 'report',
        every: 15,
        input: {},
        release: { image, credentialRevision },
      },
    });
  await db.transaction((tx) =>
    materializeInstallation(
      tx,
      { ...row, image: next, previousImage: image, previousPolicy: policy },
      'Reports',
      discovery,
    ),
  );
  const checks = await db.select().from(routines);
  for (const check of checks) {
    expect(check.pluginCheck).toMatchObject({ release: { image: check.name === 'current' ? next : image } });
  }
  await db.delete(routines);
});

it('stops a release blocked during discovery before marking it blocked', async () => {
  offerEvents();
  const row = await service.install('alice', 'reports', image);
  if (!row) throw new Error('Missing installation');
  const block = vi.spyOn(catalog, 'managedBlocked').mockImplementation(() => requests.length > 0);
  try {
    await service.tick();
    expect(command).toHaveBeenCalledWith(row.id, { action: 'stop', plugin: 'reports', owner: 'alice' });
    expect(await service.get('alice', row.id)).toMatchObject({ state: 'blocked' });
    expect(await store.db.select().from(plugins)).toEqual([]);
  } finally {
    block.mockRestore();
  }
});

it('drops only changed optional selections and updates descriptions without disturbing required consent', async () => {
  offerEvents();
  const policy = managedPolicy(
    release(image, {
      companion: { ...companion, skills: { guide: 'required', brief: 'optional', summary: 'recommended' } },
    }),
  );
  const staged = [
    ...skills,
    { name: 'brief', description: 'Brief', instructions: 'Old' },
    { name: 'summary', description: 'Summary', instructions: 'Keep' },
  ];
  const [row] = await store.db
    .insert(managedPlugins)
    .values({ plugin: 'reports', userId: 'alice', owner: 'alice', image, policy, companionSkills: staged })
    .returning();
  if (!row) throw new Error('Missing installation');
  await service.tick();
  await store.db
    .insert(assistantPlugins)
    .values({ assistantId, pluginId: row.id, managedSkills: ['brief', 'summary'] });
  const updated = staged.map((skill) =>
    skill.name === 'brief' ? { ...skill, instructions: 'New' } : { ...skill, description: 'Updated' },
  );
  await store.db
    .update(managedPlugins)
    .set({ state: 'pending', image: next, previousImage: image, previousPolicy: policy, companionSkills: updated });
  command.mockResolvedValue({ state: 'running', image: next, health: 'healthy', port: '8080' });
  await service.tick();
  expect(await store.db.select().from(assistantPlugins)).toMatchObject([{ managedSkills: ['summary'] }]);
  expect(await store.db.select().from(pluginSkills)).toContainEqual(
    expect.objectContaining({ name: 'guide', description: 'Updated' }),
  );
});

it('retries failed discovery after restore without serving the new image under earlier permissions', async () => {
  offerEvents();
  const row = await service.install('alice', 'reports', image);
  if (!row || !service.client) throw new Error('Missing installation');
  await service.tick();
  expect(requests).toEqual(['server/discover']);
  await store.db.insert(assistantPlugins).values({ assistantId, pluginId: row.id });
  await store.db
    .insert(pluginTools)
    .values({ pluginId: row.id, name: 'old', description: 'Old', schema: {}, hash: 'old' });
  await store.db.update(managedPlugins).set({ credential: 'old-key' });
  entry = release(next, { settings: { key: { ...settings.key, tools: ['other'] } } });
  await service.change('alice', row.id, { action: 'upgrade', image: next });
  await service.tick();
  await service.change('alice', row.id, { action: 'pause' });
  await service.tick();
  expect(await service.get('alice', row.id)).toMatchObject({ state: 'paused', previousPolicy: { settings } });
  // Restore pauses the desired release and clears the old container's routing pin.
  await store.db.update(managedPlugins).set({ previousImage: null, revision: sql`${managedPlugins.revision}+1` });
  await service.change('alice', row.id, { action: 'enable' });
  command.mockResolvedValue({ state: 'running', image: next, health: 'healthy', port: '8080' });
  vi.mocked(service.client.managedStream).mockRejectedValue(new Error('offline'));
  await service.tick();
  const failed = await service.get('alice', row.id);
  expect(failed).toMatchObject({ state: 'failed', previousPolicy: { settings }, retryAt: expect.any(Date) });
  if (!failed) throw new Error('Missing installation');
  expect(servingPolicy(failed)).toBeNull();
  await expect(service.installationRoute('alice', row.id)).rejects.toThrow();
  offerEvents();
  await store.db.update(managedPlugins).set({ retryAt: new Date(0) });
  await service.tick();
  expect(await service.get('alice', row.id)).toMatchObject({
    state: 'running',
    credential: null,
    previousPolicy: null,
  });
  expect(await store.db.select().from(pluginTools)).toEqual([]);
  expect(requests).toEqual(['server/discover', 'server/discover']);
});

it('does not publish a partial installation after ambiguous tool discovery', async () => {
  offerEvents();
  invalidTools = true;
  const row = await service.install('alice', 'reports', image);
  if (!row) throw new Error('Missing installation');
  await service.tick();
  expect(requests).toEqual(['server/discover', 'tools/list']);
  expect(await service.get('alice', row.id)).toMatchObject({ state: 'failed', retryAt: expect.any(Date) });
  expect(await store.db.select().from(plugins)).toEqual([]);
});

it('removes obsolete restriction IDs and both previous release fields after successful discovery without a probe', async () => {
  offerEvents();
  const row = await service.install('alice', 'reports', image);
  if (!row) throw new Error('Missing installation');
  await service.tick();
  const [target] = await store.db.select().from(pluginAccounts);
  const [tool] = await store.db
    .insert(pluginTools)
    .values({ pluginId: row.id, name: 'gone', description: 'Gone', schema: {}, hash: 'old' })
    .returning();
  if (!tool || !target) throw new Error('Missing grant target');
  await store.db.insert(assistantPlugins).values({ assistantId, pluginId: row.id });
  await store.db
    .insert(assistantPluginAccounts)
    .values({ assistantId, pluginId: row.id, accountId: target.id, restrictions: { [tool.id]: 'block' } });
  entry = release(next);
  await service.change('alice', row.id, { action: 'upgrade', image: next });
  command.mockResolvedValue({ state: 'running', image: next, port: '8080' });
  await service.tick();
  expect((await store.db.select().from(assistantPluginAccounts)).map((grant) => grant.restrictions)).toEqual([{}]);
  expect(await service.get('alice', row.id)).toMatchObject({
    state: 'running',
    previousImage: null,
    previousPolicy: null,
  });
});
