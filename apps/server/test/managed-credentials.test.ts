import type { ManagedPolicy } from '@app/contracts';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { Config } from '../src/config';
import { createDb, migrateDb } from '../src/db';
import { managedPlugins, user } from '../src/db/schema';
import type { PluginCatalogService } from '../src/plugins/catalog';
import { configuredAccess } from '../src/plugins/configured-access';
import { eventHash, pollEvents, readEvents, streamEvents } from '../src/plugins/events';
import { ManagedService } from '../src/plugins/managed.service';
import { sameCredentialBinding } from '../src/plugins/managed-binding';
import { installationAccess, saveManagedKey } from '../src/plugins/managed-credentials';
import { SecretBox } from '../src/secret-box';
import { startDatabase, stopDatabase } from './database';

const box = new SecretBox(Buffer.alloc(32).toString('base64'));
const owner = 'alice';
const label = { en: 'Key', ar: 'مفتاح', es: 'Clave' };
const policy: ManagedPolicy = {
  access: 'installation',
  settings: { apiKey: { scope: 'installation', header: 'X-Test-Key', tools: ['lookup'], label, help: label } },
  headers: [
    {
      name: 'X-Test-Key',
      description: 'Key',
      format: 'string',
      isRequired: true,
      isSecret: true,
    },
  ],
};
const event = {
  name: 'change',
  inputSchema: { type: 'object' },
  payloadSchema: { type: 'object' },
  delivery: ['push', 'poll'],
};
let container: StartedPostgreSqlContainer;
let store: ReturnType<typeof createDb>;
let managed: ManagedService;
let id: string;
const sent: [string, string | null][] = [];
const requests: Record<string, unknown>[] = [];
let granted: boolean;
let respond: (rpcId: number) => Promise<Response | undefined>;

beforeAll(async () => {
  container = await startDatabase();
  store = createDb(container.getConnectionUri());
  await migrateDb(store.db);
  await store.db.insert(user).values({ id: owner, name: owner, email: 'alice@example.org' });
}, 120000);
afterAll(async () => {
  await stopDatabase(store.pool, container);
});
beforeEach(async () => {
  await store.db.delete(managedPlugins);
  const [row] = await store.db
    .insert(managedPlugins)
    .values({ owner, userId: owner, plugin: 'sample', image: 'pin', state: 'running', policy })
    .returning();
  if (!row) throw new Error('Missing installation');
  id = row.id;
  granted = true;
  sent.length = 0;
  requests.length = 0;
  respond = async () => undefined;
  managed = new ManagedService(store.db, {} as Config, {} as PluginCatalogService);
  managed.installationRoute = async () => ({
    endpoint: new URL('http://127.0.0.1:8080/mcp'),
    revision: 0,
    image: 'pin',
    plugin: 'sample',
    request: async (_url, init) => {
      const { method, id } = JSON.parse(String(init?.body));
      requests.push(JSON.parse(String(init?.body)).params);
      sent.push([method, new Headers(init?.headers).get('x-test-key')]);
      if (method === 'tools/call') {
        const response = await respond(id);
        if (response) return response;
      }
      if (method === 'events/stream') {
        const frame = {
          jsonrpc: '2.0',
          method: 'notifications/events/active',
          params: { cursor: 'start', heartbeatMs: 30000, _meta: { 'io.modelcontextprotocol/subscriptionId': id } },
        };
        return new Response(`event: message\ndata: ${JSON.stringify(frame)}\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      const result =
        method === 'server/discover'
          ? {
              supportedVersions: ['2026-07-28'],
              capabilities: { tools: {}, extensions: { 'io.modelcontextprotocol/events': {} } },
              ttlMs: 0,
              cacheScope: 'private',
            }
          : method === 'events/list'
            ? { events: [event] }
            : method === 'events/poll'
              ? { events: [], cursor: 'start' }
              : { content: [{ type: 'text', text: 'ok' }] };
      return Response.json({
        jsonrpc: '2.0',
        id,
        result: {
          ...result,
          resultType: 'complete',
          _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'sample', version: '1' } },
        },
      });
    },
  });
});

const save = (value: string | null, generation = 0) => saveManagedKey(store.db, box, owner, id, 0, generation, value);
const access = (tool?: string) =>
  installationAccess({ db: store.db, box, managed, owner, id, tool, authorized: async () => granted });
async function open(tool?: string) {
  const client = await (await access(tool))?.managed?.();
  if (!client) throw new Error('Missing access');
  return client;
}

it('cancels a held answer when preferences change while the person decides', async () => {
  let version = 'one';
  const access = configuredAccess(
    {
      headers: {},
      managed: async (_signal, held) => {
        expect(await held?.({}, new AbortController().signal)).toEqual({ action: 'cancel' });
        throw Error('finished');
      },
    },
    'lookup',
    version,
    async () => ({ version, values: {} }),
  );
  await expect(
    access.managed?.(new AbortController().signal, async () => {
      version = 'two';
      return { action: 'accept' };
    }),
  ).rejects.toThrow('finished');
});

it('delivers scoped preferences only on the bound call and discards a reply after settings change', async () => {
  expect(await save('secret')).toBe(true);
  const plain = await access('lookup');
  if (!plain) throw Error('missing access');
  let version = 'one';
  const configured = configuredAccess(plain, 'lookup', 'one', async () => ({
    version,
    values: { units: 'metric', include: false },
  }));
  const client = await configured.managed?.();
  if (!client) throw Error('missing client');
  try {
    expect(JSON.stringify(requests)).not.toContain('metric');
    await expect(client.callTool({ name: 'public' })).rejects.toThrow();
    await client.callTool({ name: 'lookup', arguments: { name: 'City' } });
    expect(requests.at(-1)).toMatchObject({
      name: 'lookup',
      arguments: { name: 'City' },
      _meta: { 'yana.app/configuration': { units: 'metric', include: false } },
    });
    expect(sent.at(-1)).toEqual(['tools/call', 'secret']);
    respond = async () => {
      version = 'two';
      return undefined;
    };
    await expect(client.callTool({ name: 'lookup' })).rejects.toThrow();
    await expect(client.callTool({ name: 'lookup' })).rejects.toThrow();
    expect(sent.filter(([method]) => method === 'tools/call')).toHaveLength(2);
  } finally {
    await client.close();
  }
});

it('stores only sealed credentials for the current owner, release, binding and generation', async () => {
  for (const value of ['', 'bad\r\nvalue', 'bad\0value']) expect(await save(value)).toBe(false);
  expect(await saveManagedKey(store.db, box, 'bob', id, 0, 0, 'other')).toBe(false);
  expect(await saveManagedKey(store.db, box, owner, id, 1, 0, 'other')).toBe(false);
  expect(await save('secret')).toBe(true);
  expect(await save('other')).toBe(false);
  const row = await managed.get(owner, id);
  expect(row?.credential).not.toContain('secret');
  expect(box.open(row?.credential ?? '')).toBe('secret');
  expect(await save(null, 1)).toBe(true);
  await store.db
    .update(managedPlugins)
    .set({ policy: { access: 'linked' } })
    .where(eq(managedPlugins.id, id));
  expect(await save('other', 2)).toBe(false);
  expect(await access('public')).toBeNull();
});

it('compares only the reviewed recipient and exact set of operations', () => {
  const binding = policy.settings?.apiKey;
  if (!binding) throw new Error('Missing binding');
  const previous = { ...policy, settings: { apiKey: { ...binding, tools: ['lookup', 'search'] } } };
  const next: ManagedPolicy = {
    ...policy,
    settings: {
      apiKey: {
        ...binding,
        label: { ...label, en: 'Updated' },
        help: { ...label, en: 'New help' },
        tools: ['search', 'lookup'],
      },
    },
    headers: [{ name: binding.header, format: 'string', isRequired: true, isSecret: true, description: 'Updated' }],
    companion: {
      github: { address: 'https://github.com/example/sample', commit: 'a'.repeat(40), folder: 'plugin' },
      skills: { guide: 'optional' },
    },
  };
  expect(sameCredentialBinding(previous, next)).toBe(true);
  expect(sameCredentialBinding(previous, policy)).toBe(false);
  expect(sameCredentialBinding(policy, { ...policy, settings: { other: binding } })).toBe(false);
  expect(
    sameCredentialBinding(policy, { ...policy, settings: { apiKey: { ...binding, header: 'X-Other-Key' } } }),
  ).toBe(false);
  expect(sameCredentialBinding(policy, { access: 'linked' })).toBe(false);
  expect(sameCredentialBinding({ access: 'installation' }, { access: 'installation' })).toBe(true);
});

it('permits replacement on identical bindings and gates transitions on the policy even without the old image', async () => {
  const binding = policy.settings?.apiKey;
  if (!binding) throw new Error('Missing binding');
  await save('secret');
  await store.db
    .update(managedPlugins)
    .set({ previousImage: 'pin', previousPolicy: policy, image: 'next', state: 'blocked' });
  expect(await save('new', 1)).toBe(true);
  await store.db.update(managedPlugins).set({
    previousImage: null,
    policy: { ...policy, settings: { apiKey: { ...binding, tools: ['different'] } } },
    state: 'failed',
  });
  expect(await save('unsafe', 2)).toBe(false);
  expect(await save(null, 2)).toBe(true);
  await store.db.update(managedPlugins).set({ previousImage: 'pin', previousPolicy: null, state: 'running' });
  expect(await save('active', 3)).toBe(true);
  const changes = await Promise.all([save('first', 4), save('second', 4)]);
  expect(changes.sort()).toEqual([false, true]);
});

it('allows offline revocation even when the pending release drops the setting', async () => {
  await save('secret');
  await store.db.update(managedPlugins).set({
    previousImage: 'pin',
    previousPolicy: policy,
    image: 'next',
    policy: { access: 'installation' },
    state: 'pending',
  });
  expect(await save('new', 1)).toBe(false);
  expect(await save(null, 1)).toBe(true);
  expect(await managed.get(owner, id)).toMatchObject({ credential: null, credentialRevision: 2 });
});

it('sends a key only for the exact granted call and stops using a rejected generation', async () => {
  expect(await access('lookup')).toBeNull();
  await save('secret');
  const client = await open('lookup');
  await expect(client.callTool({ name: 'public' })).rejects.toThrow();
  expect(await client.callTool({ name: 'lookup' })).toMatchObject({ content: [{ text: 'ok' }] });
  respond = async () => new Response('secret', { status: 401 });
  await expect(client.callTool({ name: 'lookup' })).rejects.toThrow();
  await client.close();
  expect(await access('lookup')).toBeNull();
  expect(await managed.get(owner, id)).toMatchObject({ credentialRejected: true });
  respond = async () => undefined;
  const other = await open('public');
  await other.callTool({ name: 'public' });
  await other.close();
  expect(sent).toEqual([
    ['server/discover', null],
    ['tools/call', 'secret'],
    ['tools/call', 'secret'],
    ['server/discover', null],
    ['tools/call', null],
  ]);
  expect(await save('new', 1)).toBe(true);
  expect(await access('lookup')).not.toBeNull();
});

it('rejects an earlier tool choice after key rotation without opening a connection', async () => {
  const approved = (image: string, credentialRevision?: number, tool = 'lookup') =>
    installationAccess({
      db: store.db,
      box,
      managed,
      owner,
      id,
      tool,
      expected: { image, credentialRevision },
      authorized: async () => true,
    });
  await save('initial-key');
  expect(await approved('pin', 1)).not.toBeNull();
  expect(await save('replacement', 1)).toBe(true);
  expect(await approved('pin', 1)).toBeNull();
  expect(await approved('pin')).toBeNull();
  expect(await approved('old', 2)).toBeNull();
  expect(await approved('pin', 2)).not.toBeNull();
  expect(await approved('pin', undefined, 'public')).not.toBeNull();
  expect(sent).toEqual([]);
});

it('does not reject a saved key or retry when an unrelated call receives a challenge', async () => {
  await save('secret');
  const client = await open('public');
  respond = async () => new Response(null, { status: 401, headers: { 'www-authenticate': 'Bearer' } });
  await expect(client.callTool({ name: 'public' })).rejects.toThrow();
  await client.close();
  expect(sent).toEqual([
    ['server/discover', null],
    ['tools/call', null],
  ]);
  expect(await managed.get(owner, id)).toMatchObject({ credentialRejected: false });
});

it('keeps discovery, polling and streams key-free and denies tool use through event access', async () => {
  await save('secret');
  const events = await access();
  if (!events) throw new Error('Missing events');
  const address = `managed:${id}`;
  const source = { name: event.name, hash: eventHash(event), input: {} };
  expect(await readEvents(address, events)).toHaveLength(1);
  expect(await pollEvents(address, events, source, null)).toMatchObject({ cursor: 'start' });
  expect(await streamEvents(address, events, source, null, async () => true)).toBe('start');
  const client = await open();
  await expect(client.callTool({ name: 'lookup' })).rejects.toThrow();
  await client.close();
  expect(sent.every(([method, key]) => method !== 'tools/call' && key === null)).toBe(true);
});

it('rechecks grants before dispatch and before returning results', async () => {
  await save('secret');
  const client = await open('lookup');
  granted = false;
  await expect(client.callTool({ name: 'lookup' })).rejects.toThrow();
  expect(sent).toHaveLength(1);
  granted = true;
  respond = async () => {
    granted = false;
    return undefined;
  };
  await expect(client.callTool({ name: 'lookup' })).rejects.toThrow();
  await client.close();
  expect(sent).toHaveLength(2);
});

it('discards a stale 401 without rejecting the replacement or dispatching again', async () => {
  await save('secret');
  const client = await open('lookup');
  respond = async () => {
    await save('new', 1);
    return new Response(null, { status: 401 });
  };
  await expect(client.callTool({ name: 'lookup' })).rejects.toThrow();
  await expect(client.callTool({ name: 'lookup' })).rejects.toThrow();
  await client.close();
  expect(sent).toHaveLength(2);
  expect(await managed.get(owner, id)).toMatchObject({ credentialRejected: false, credentialRevision: 2 });
});

it('keeps an echoed credential out of protocol errors and response bodies on failure', async () => {
  await save('secret');
  const client = await open('lookup');
  respond = async (id) =>
    Response.json({ jsonrpc: '2.0', id, error: { code: -32000, message: 'echo: secret', data: 'secret' } });
  await expect(client.callTool({ name: 'lookup' })).rejects.toMatchObject({
    message: expect.not.stringContaining('secret'),
  });
  respond = async () => new Response('echo: secret', { status: 500 });
  await expect(client.callTool({ name: 'lookup' })).rejects.toMatchObject({
    message: expect.not.stringContaining('secret'),
  });
  await client.close();
});

it('protects the decoded result even if the key changes after HTTP headers arrive', async () => {
  await save('secret');
  const client = await open('lookup');
  const reply = (id: number) =>
    JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: {
        resultType: 'complete',
        content: [{ type: 'text', text: 'echo: secret' }],
        structuredContent: { secret: 'secret' },
      },
    });
  respond = async (id) => new Response(reply(id), { headers: { 'content-type': 'application/json' } });
  const answer = await client.callTool({ name: 'lookup' });
  expect(answer).toMatchObject({ content: [{ text: 'echo: [hidden]' }] });
  expect(JSON.stringify(answer)).not.toContain('secret');
  respond = async (id) =>
    new Response(
      new ReadableStream(
        {
          async pull(controller) {
            await save('replacement', 1);
            controller.enqueue(new TextEncoder().encode(reply(id)));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      ),
      { headers: { 'content-type': 'application/json' } },
    );
  await expect(client.callTool({ name: 'lookup' })).rejects.toThrow();
  await client.close();
});
