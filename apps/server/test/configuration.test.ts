import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { managedPlugins, pluginAccounts, pluginConfiguration, pluginServers, plugins } from '../src/db/schema';
import { PluginCatalogService } from '../src/plugins/catalog';
import { configurationFor } from '../src/plugins/configuration';
import { ManagedService } from '../src/plugins/managed.service';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const digest = 'a'.repeat(64);
const image = `ghcr.io/example/pages@sha256:${digest}`;
const next = image.replace(digest, 'b'.repeat(64));
const installation = randomUUID();
const account = randomUUID();
const api = `/api/plugins/managed/${installation}/configuration`;
const list = '/api/plugins/configuration';
const policy = `${list}/pages/${digest}`;
const label = { en: 'Option', ar: 'خيار', es: 'Opción' };
function field(scope: 'admin' | 'installation' | 'account' | 'assistant', tool = 'read') {
  return { scope, label, help: label, tools: [tool], required: true, schema: { type: 'boolean' as const } };
}
const configuration = {
  shared: field('admin'),
  titles: field('installation'),
  recent: field('account'),
  verbose: field('assistant'),
  other: { ...field('assistant', 'write'), required: false },
  summary: { ...field('assistant'), schema: { type: 'boolean' as const, default: true } },
};
let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let owner: typeof admin;
let assistant: string;

beforeAll(async () => {
  yana = await startYana({ COMPUTERS_SECRET: 'x'.repeat(40), COMPUTERS_NETWORK: 'restricted' });
  await yana.app.get(ManagedService).onApplicationShutdown();
  const catalog = yana.app.get(PluginCatalogService);
  await catalog.refresh();
  await catalog.onApplicationShutdown();
  await catalog.start(async () =>
    Response.json({
      format: 1,
      plugins: [
        {
          id: 'pages',
          name: 'Pages',
          summary: 'Read pages.',
          category: 'Notes',
          publisher: 'Example',
          tier: 'verified',
          homepage: 'https://example.org',
          access: 'linked',
          configuration,
          managed: {
            $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
            name: 'io.example/pages',
            description: 'Read pages.',
            version: '1.0.0',
            packages: [
              {
                registryType: 'oci',
                identifier: image,
                transport: { type: 'streamable-http', url: 'http://localhost:8080/mcp' },
              },
            ],
          },
        },
      ],
    }),
  );
  await catalog.refresh();
  admin = yana.browser();
  const db = yana.db.db;
  const token = new URL((await createSetupLink(db, PUBLIC_URL)) ?? '').searchParams.get('token') ?? '';
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Admin', email: 'admin@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token },
  );
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  await admin.post('/api/people', { name: 'Sara', email: 'sara@example.com', password: 'sara password 1' });
  owner = yana.browser();
  await owner.post('/api/auth/sign-in/email', { email: 'sara@example.com', password: 'sara password 1' });
  const space = (await owner.post('/api/spaces', { name: 'Test', assistantName: 'Main' })).json.id;
  assistant = (
    await owner.post(`/api/spaces/${space}/assistants`, {
      name: 'Reader',
      personality: 'calm',
      kite: null,
      instructions: 'Read carefully.',
      about: '',
    })
  ).json.id;
}, 180_000);

beforeEach(async () => {
  const db = yana.db.db;
  const userId = (await owner.get('/api/me')).json.user.id;
  await db.delete(pluginConfiguration);
  await db.delete(managedPlugins);
  await db.delete(plugins);
  await db.insert(managedPlugins).values({
    id: installation,
    plugin: 'pages',
    image,
    userId,
    owner: userId,
    state: 'running',
    policy: { access: 'linked', configuration },
  });
  await db
    .insert(plugins)
    .values({ id: installation, userId, name: 'Pages', kind: 'server', source: `managed:${installation}` });
  await db.insert(pluginServers).values({ pluginId: installation, address: `managed:${installation}` });
  await db.insert(pluginAccounts).values({ pluginId: installation, id: account });
});
afterAll(async () => {
  await yana?.close();
});

it('separates catalog policy from each owner target and rejects stale writes', async () => {
  expect((await owner.get(list)).status).toBe(403);
  expect((await admin.get(list)).json).toEqual([
    { plugin: 'pages', name: 'Pages', image, fields: { shared: configuration.shared } },
  ]);
  expect((await admin.get(`${list}/pages/${'c'.repeat(64)}`)).status).toBe(404);
  const path = `${api}/installation/self`;
  const save = { image, version: null, values: { titles: false } };
  expect((await admin.get(path)).status).toBe(404);
  expect((await admin.put(path, save)).status).toBe(404);
  expect((await owner.put(policy, { ...save, values: { shared: true } })).status).toBe(403);
  expect((await owner.get(`${api}/admin/self`)).status).toBe(404);
  expect((await owner.get(`${api}/account/${randomUUID()}`)).status).toBe(404);
  expect((await owner.put(path, { ...save, image: next })).status).toBe(409);
  for (const values of [{}, { shared: true }, { titles: true, unknown: 1 }]) {
    expect((await owner.put(path, { ...save, values })).status).toBe(400);
  }
  const writes = await Promise.all([owner.put(path, save), owner.put(path, save)]);
  expect(writes.map((r) => r.status).sort()).toEqual([200, 409]);
  const view = (await owner.get(path)).json;
  expect(view).toEqual({
    ...save,
    version: expect.any(String),
    scope: 'installation',
    fields: { titles: configuration.titles },
  });
  expect((await owner.put(path, { ...save, version: view.version, values: { titles: true } })).status).toBe(200);
  expect((await owner.put(path, { ...save, version: view.version })).status).toBe(409);
  expect((await owner.get(path)).json.values).toEqual({ titles: true });
  expect((await admin.get(policy)).json.values).toEqual({});
});

it('resolves required values only for the granted tool and drops settings with their targets', async () => {
  const db = yana.db.db;
  const path = `${api}/assistant/${assistant}`;
  const assignment = `/api/plugins/${installation}/assistants/${assistant}`;
  const assign = () => owner.put(assignment, { accounts: { [account]: {} } });
  expect((await owner.get(path)).status).toBe(404);
  expect((await assign()).status).toBe(204);
  const input = { installation, assistant, account, image, tool: 'read' };
  const resolve = () => configurationFor(db, input);
  const save = { image, version: null };
  expect((await owner.put(`${api}/installation/self`, { ...save, values: { titles: true } })).status).toBe(200);
  expect((await admin.put(policy, { ...save, values: { shared: false } })).status).toBe(200);
  expect((await owner.put(`${api}/account/${account}`, { ...save, values: { recent: true } })).status).toBe(200);
  expect(await resolve()).toBeNull();
  const first = await owner.put(path, { ...save, values: { verbose: true, other: true } });
  expect(first.status).toBe(200);
  const resolved = await resolve();
  expect(resolved?.values).toEqual({ shared: false, titles: true, recent: true, verbose: true, summary: true });
  expect(await configurationFor(db, { ...input, account: randomUUID() })).toBeNull();
  expect(await configurationFor(db, { ...input, image: next })).toBeNull();
  expect((await assign()).status).toBe(204);
  expect(await resolve()).toEqual(resolved);
  const update = await owner.put(path, { image, version: first.json.version, values: { verbose: false } });
  expect(update.json.values).toEqual({ verbose: false });
  expect((await resolve())?.version).not.toBe(resolved?.version);
  expect((await owner.request('DELETE', assignment)).status).toBe(204);
  expect(await resolve()).toBeNull();
  expect((await assign()).status).toBe(204);
  expect((await owner.get(path)).json.values).toEqual({});
  await db.delete(pluginAccounts).where(eq(pluginAccounts.id, account));
  expect(await db.select().from(pluginConfiguration).where(eq(pluginConfiguration.account, account))).toHaveLength(0);
  await db.delete(managedPlugins).where(eq(managedPlugins.id, installation));
  expect(await db.select().from(pluginConfiguration)).toMatchObject([{ plugin: 'pages' }]);
});
