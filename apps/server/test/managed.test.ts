import { createServer } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { Computers } from '../../computers/src/computers';
import { handler as managerHandler, streamUpgrade } from '../../computers/src/main';
import { ComputerServiceError, computerClient } from '../src/computers/client';
import type { Config } from '../src/config';
import { createDb, migrateDb } from '../src/db';
import { managedPlugins, user } from '../src/db/schema';
import type { PluginCatalogService } from '../src/plugins/catalog';
import { ManagedService } from '../src/plugins/managed.service';
import { startDatabase, stopDatabase } from './database';

let container: StartedPostgreSqlContainer;
let db: ReturnType<typeof createDb>;
const image = `ghcr.io/example/test@sha256:${'a'.repeat(64)}`;
const next = image.replace('aaaa', 'bbbb');
const config = {
  COMPUTERS_NETWORK: 'restricted',
  COMPUTERS_SECRET: 'x'.repeat(40),
  COMPUTERS_URL: 'http://manager.invalid',
} as Config;
const approved = vi.fn((plugin: string, pin: string) =>
  plugin === 'test' && [image, next].includes(pin) ? {} : undefined,
);
const catalog = { managedPackage: approved, managedBlocked: () => false } as unknown as PluginCatalogService;
const command = vi.fn();
function manager() {
  const service = new ManagedService(db.db, config, catalog);
  if (!service.client) throw new Error('Missing manager');
  vi.spyOn(service.client, 'managed').mockImplementation(command);
  return service;
}
beforeAll(async () => {
  container = await startDatabase();
  db = createDb(container.getConnectionUri());
  await migrateDb(db.db);
});
afterAll(async () => {
  await stopDatabase(db.pool, container);
});
beforeEach(async () => {
  await db.db.delete(managedPlugins);
  await db.db
    .insert(user)
    .values(['alice', 'bob'].map((id) => ({ id, name: id, email: `${id}@example.org` })))
    .onConflictDoNothing();
  command
    .mockReset()
    .mockImplementation(async (_id, c) =>
      c.action === 'status' ? { state: 'absent' } : { state: 'running', image: c.image },
    );
});

it('binds private sign-in requests to the owner, revision and listener without following redirects', async () => {
  const service = manager();
  const row = await service.install('alice', 'test', image);
  if (!row || !service.client) throw new Error('Missing installation');
  command.mockResolvedValue({ state: 'running', image, port: '8080' });
  await service.tick();
  const running = await service.get('alice', row.id);
  const http = createServer((_req, res) => res.writeHead(303, { location: 'https://other.invalid/' }).end());
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const socket = vi
    .spyOn(service.client, 'managedStream')
    .mockImplementation(async () => connect((http.address() as AddressInfo).port, '127.0.0.1'));
  try {
    await expect(service.authorization('bob', row.id)).rejects.toThrow();
    await expect(service.authorization('alice', row.id, -1)).rejects.toThrow();
    const route = await service.authorization('alice', row.id, running?.revision);
    for (const url of [
      'http://localhost:8080/register',
      'http://127.0.0.1:8081/register',
      'http://127.0.0.1:8080/mcp',
      'http://127.0.0.1:8080/other',
    ])
      await expect(route.request(url)).rejects.toThrow();
    expect(socket).not.toHaveBeenCalled();
    const url = new URL('/authorize', route.endpoint);
    expect((await route.request(url)).status).toBe(303);
    await service.change('alice', row.id, { action: 'pause' });
    await expect(route.request(url)).rejects.toThrow();
    expect(socket).toHaveBeenCalledTimes(1);
  } finally {
    http.close();
  }
});

it('uses the private transport for one running installation and rechecks access after pause', async () => {
  const handler = toNodeHandler(
    createMcpHandler(() => {
      const server = new McpServer({ name: 'test', version: '1' });
      server.registerTool('ping', { description: 'ping' }, async () => ({ content: [{ type: 'text', text: 'pong' }] }));
      return server;
    }),
  );
  let redirect = false;
  let followed = false;
  const http = createServer(async (req, res) => {
    if (req.url === '/outside') followed = true;
    if (redirect) {
      res.writeHead(307, { location: '/outside' }).end();
      return;
    }
    if (req.url !== '/mcp' || req.headers.authorization !== 'Bearer test') {
      res.writeHead(403).end();
      return;
    }
    let body = '';
    for await (const part of req) body += part;
    await handler(req, res, body ? JSON.parse(body) : undefined);
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const port = (http.address() as AddressInfo).port;
  const tunnel = vi.fn(async () => connect(port, '127.0.0.1'));
  const computers = {} as Computers;
  const relay = createServer(
    managerHandler(computers, config.COMPUTERS_SECRET, undefined, undefined, undefined, undefined, command),
  );
  relay.on('upgrade', streamUpgrade(computers, config.COMPUTERS_SECRET, tunnel));
  await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  const service = new ManagedService(db.db, { ...config, COMPUTERS_URL: url }, catalog);
  command.mockResolvedValue({ state: 'running', image, port: '8080' });
  const headers = { authorization: 'Bearer test' };
  try {
    const a = await service.install('alice', 'test', image);
    if (!a || !service.client) throw new Error('Missing installation');
    const route = { owner: 'alice', plugin: 'test', image };
    await expect(computerClient(url, 'wrong').managedStream(a.id, route)).rejects.toThrow();
    const override = { ...route, port: 4000 };
    await expect(service.client.managedStream(a.id, override)).rejects.toThrow();
    await service.tick();
    await expect(service.connect('bob', a.id, headers)).rejects.toThrow();
    expect(tunnel).not.toHaveBeenCalled();
    const client = await service.connect('alice', a.id, headers);
    try {
      expect((await client.listTools()).tools[0]?.name).toBe('ping');
      expect(await client.callTool({ name: 'ping', arguments: {} })).toMatchObject({
        content: [{ type: 'text', text: 'pong' }],
      });
      expect(tunnel).toHaveBeenCalledWith(a.id, { owner: 'alice', plugin: 'test', image });
      redirect = true;
      await expect(client.listTools()).rejects.toThrow();
      expect(followed).toBe(false);
      redirect = false;
      await service.change('alice', a.id, { action: 'pause' });
      await expect(client.listTools()).rejects.toThrow();
    } finally {
      await client.close();
    }
  } finally {
    relay.closeAllConnections();
    relay.close();
    http.closeAllConnections();
    http.close();
  }
});

it('starts work after install and checks health without waiting for the minute timer', async () => {
  const service = manager();
  service.start();
  try {
    await service.tick();
    command.mockResolvedValueOnce({ state: 'absent' }).mockResolvedValue({ state: 'running', image });
    const a = await service.install('alice', 'test', image);
    if (!a) throw new Error('Missing installation');
    await vi.waitFor(async () => expect((await service.get('alice', a.id))?.state).toBe('running'), {
      timeout: 8000,
      interval: 200,
    });
    expect(command).toHaveBeenCalledWith(a.id, { action: 'ensure', owner: 'alice', plugin: 'test', image });
  } finally {
    await service.onApplicationShutdown();
  }
});

it('stops a running blocked digest and prevents automatic retry', async () => {
  const service = manager();
  const a = await service.install('alice', 'test', image);
  if (!a) throw new Error('Missing installation');
  command.mockResolvedValue({ state: 'running', image });
  await service.tick();
  const blocked = vi.spyOn(catalog, 'managedBlocked').mockReturnValue(true);
  try {
    command.mockClear();
    await expect(service.connect('alice', a.id, {})).rejects.toThrow();
    expect(command).not.toHaveBeenCalled();
    await service.tick();
    expect(command).toHaveBeenLastCalledWith(a.id, { action: 'stop', owner: 'alice', plugin: 'test' });
    expect((await service.get('alice', a.id))?.state).toBe('blocked');
    command.mockClear();
    await service.tick();
    expect(command).not.toHaveBeenCalled();
  } finally {
    blocked.mockRestore();
  }
});

it('does not launch stale work when the owner pauses during inspection', async () => {
  const service = manager();
  const a = await service.install('alice', 'test', image);
  if (!a) throw new Error('Missing installation');
  command.mockImplementationOnce(async () => {
    await service.change('alice', a.id, { action: 'pause' });
    return { state: 'absent' };
  });
  await service.tick();
  expect(command).toHaveBeenCalledTimes(1);
  await service.tick();
  expect((await service.get('alice', a.id))?.state).toBe('paused');
});

it('backs off repeated crashes and never treats a successful start as a health check', async () => {
  const service = manager();
  const a = await service.install('alice', 'test', image);
  if (!a) throw new Error('Missing installation');
  await service.tick();
  expect((await service.get('alice', a.id))?.state).toBe('starting');
  await service.tick();
  expect((await service.get('alice', a.id))?.failures).toBe(1);
  await db.db.update(managedPlugins).set({ retryAt: new Date(0) });
  await manager().tick();
  await service.tick();
  const crashed = await service.get('alice', a.id);
  expect(crashed?.failures).toBe(2);
  expect(crashed?.retryAt?.getTime()).toBeGreaterThan(Date.now() + 100_000);
  await db.db.update(managedPlugins).set({ retryAt: new Date(0) });
  command.mockResolvedValueOnce({ state: 'running', image, health: 'unhealthy' });
  await service.tick();
  expect(command).toHaveBeenLastCalledWith(a.id, { action: 'stop', owner: 'alice', plugin: 'test' });
});

it('rejects unapproved releases and hosts without isolation before writing state', async () => {
  const off = new ManagedService(db.db, { ...config, COMPUTERS_SECRET: '' }, catalog);
  expect(await off.install('alice', 'test', image)).toBeNull();
  expect(await manager().install('alice', 'test', image.replace('aaaa', 'cccc'))).toBeNull();
  expect(await db.db.select().from(managedPlugins)).toHaveLength(0);
});

it('isolates owners, survives restart and retains the volume identity until explicit deletion', async () => {
  const service = manager();
  const a = await service.install('alice', 'test', image);
  if (!a) throw new Error('install failed');
  expect((await service.install('alice', 'test', image))?.id).toBe(a.id);
  expect((await service.install('bob', 'test', image))?.id).not.toBe(a.id);
  expect(await service.change('bob', a.id, { action: 'pause' })).toBeNull();
  await manager().tick();
  expect(command).toHaveBeenCalledWith(a.id, { action: 'ensure', owner: 'alice', plugin: 'test', image });
  await service.change('alice', a.id, { action: 'pause' });
  await service.tick();
  expect(command).toHaveBeenCalledWith(a.id, { action: 'stop', owner: 'alice', plugin: 'test' });
  await service.change('alice', a.id, { action: 'remove', deleteData: false });
  await service.tick();
  expect(command).toHaveBeenCalledWith(a.id, { action: 'remove', owner: 'alice', plugin: 'test', deleteData: false });
  expect((await manager().install('alice', 'test', image))?.id).toBe(a.id);
  await service.change('alice', a.id, { action: 'remove', deleteData: true });
  await service.tick();
  expect((await service.install('alice', 'test', image))?.id).not.toBe(a.id);
});

it('persists restart backoff, checks upgrades and holds explicitly blocked releases', async () => {
  const service = manager();
  const a = await service.install('alice', 'test', image);
  if (!a) throw new Error('install failed');
  command.mockRejectedValueOnce(new ComputerServiceError('docker', 'disk full'));
  await service.tick();
  await manager().tick();
  expect(command).toHaveBeenCalledTimes(1);
  expect(await service.change('alice', a.id, { action: 'upgrade', image: 'other' })).toBeNull();
  await service.change('alice', a.id, { action: 'upgrade', image: next });
  command.mockRejectedValueOnce(new ComputerServiceError('blocked', 'blocked'));
  await service.tick();
  await manager().tick();
  expect(command).toHaveBeenCalledTimes(2);
  expect((await service.get('alice', a.id))?.state).toBe('blocked');
});

it('starts and resumes an installed release that left the catalog, but never installs it anew or starts a blocked one', async () => {
  const service = manager();
  const a = await service.install('alice', 'test', image);
  if (!a) throw new Error('install failed');
  command.mockResolvedValue({ state: 'running', image, port: '8080', health: 'healthy' });
  await service.tick();
  const due = () => db.db.update(managedPlugins).set({ retryAt: null }).where(eq(managedPlugins.id, a.id));
  const ensure = { action: 'ensure', owner: 'alice', plugin: 'test', image };
  approved.mockImplementation(() => undefined);
  const blocked = vi.spyOn(catalog, 'managedBlocked');
  try {
    // The host was restarted.
    command.mockClear().mockResolvedValue({ state: 'stopped', image });
    await service.tick();
    await due();
    await service.tick();
    expect(command).toHaveBeenCalledWith(a.id, ensure);
    await service.change('alice', a.id, { action: 'pause' });
    await service.tick();
    expect((await service.change('alice', a.id, { action: 'enable' }))?.desired).toBe('running');
    command.mockClear();
    await service.tick();
    expect(command).toHaveBeenCalledWith(a.id, ensure);
    command.mockClear().mockResolvedValue({ state: 'absent' });
    await service.tick();
    await due();
    await service.tick();
    expect(command).not.toHaveBeenCalledWith(a.id, ensure);
    await service.change('alice', a.id, { action: 'pause' });
    await service.tick();
    blocked.mockReturnValue(true);
    expect(await service.change('alice', a.id, { action: 'enable' })).toBeNull();
  } finally {
    blocked.mockRestore();
    approved.mockImplementation((plugin, pin) => (plugin === 'test' && [image, next].includes(pin) ? {} : undefined));
  }
});

async function upgrading() {
  const service = manager();
  const a = await service.install('alice', 'test', image);
  if (!a) throw new Error('Missing installation');
  command.mockResolvedValue({ state: 'running', image, port: '8080' });
  await service.tick();
  await service.change('alice', a.id, { action: 'upgrade', image: next });
  command.mockClear();
  return { service, id: a.id };
}

it('keeps the previous release usable during a download failure and retries the approved replacement', async () => {
  const { service, id } = await upgrading();
  command
    .mockResolvedValueOnce({ state: 'running', image })
    .mockRejectedValueOnce(new ComputerServiceError('catalog', 'offline'));
  await service.tick();
  const pending = await service.get('alice', id);
  expect(pending).toMatchObject({ previousImage: image, image: next, failures: 1 });
  if (!service.client) throw new Error('Missing manager');
  const tunnel = vi.spyOn(service.client, 'managedStream').mockRejectedValue(new Error('test ends at socket'));
  await expect(service.connect('alice', id, {})).rejects.toThrow();
  expect(tunnel).toHaveBeenCalledWith(id, { owner: 'alice', plugin: 'test', image });
  await db.db.update(managedPlugins).set({ retryAt: new Date(0) });
  await manager().tick();
  expect(command).toHaveBeenLastCalledWith(id, { action: 'ensure', owner: 'alice', plugin: 'test', image: next });
  command.mockResolvedValue({ state: 'running', image: next, health: 'healthy' });
  await service.tick();
  expect(await service.get('alice', id)).toMatchObject({ state: 'running', image: next, previousImage: null });
});

it('holds a replacement that exits just after its first status check without a health probe', async () => {
  const { service, id } = await upgrading();
  await service.tick();
  command.mockResolvedValueOnce({ state: 'running', image: next });
  await service.tick();
  expect(await service.get('alice', id)).toMatchObject({ state: 'running', previousImage: image });
  command.mockResolvedValueOnce({ state: 'stopped', image: next });
  await manager().tick();
  expect(await service.get('alice', id)).toMatchObject({ state: 'attention', retryAt: null });
});

it('settles an upgrade after two running checks without a probe', async () => {
  const { service, id } = await upgrading();
  await service.tick();
  command.mockResolvedValue({ state: 'running', image: next });
  await service.tick();
  await manager().tick();
  expect(await service.get('alice', id)).toMatchObject({ state: 'running', previousImage: null });
});

it('distinguishes an intentional pause from a failed replacement', async () => {
  const { service, id } = await upgrading();
  await service.tick();
  await service.change('alice', id, { action: 'pause' });
  await service.tick();
  await service.change('alice', id, { action: 'enable' });
  command.mockResolvedValue({ state: 'stopped', image: next });
  await service.tick();
  expect(await service.get('alice', id)).toMatchObject({ state: 'starting' });
});

it('holds a failed replacement across restarts until the owner retries without deleting data', async () => {
  const { service, id } = await upgrading();
  await service.tick();
  command.mockResolvedValue({ state: 'stopped', image: next });
  await manager().tick();
  expect(await service.get('alice', id)).toMatchObject({ state: 'attention', retryAt: null });
  command.mockClear();
  await manager().tick();
  expect(command).not.toHaveBeenCalled();
  expect(await service.change('bob', id, { action: 'retry' })).toBeNull();
  command.mockResolvedValue({ state: 'absent' });
  await service.change('alice', id, { action: 'retry' });
  expect(command).toHaveBeenCalledWith(id, { action: 'remove', owner: 'alice', plugin: 'test', deleteData: false });
  await service.tick();
  expect(command.mock.calls.map(([, c]) => c.action)).toEqual(['remove', 'status', 'ensure']);
  expect(command).toHaveBeenLastCalledWith(id, { action: 'ensure', owner: 'alice', plugin: 'test', image: next });
});

it('stops an unhealthy replacement and requires current owner confirmation to reset storage', async () => {
  const { service, id } = await upgrading();
  command.mockResolvedValue({ state: 'running', image: next, health: 'unhealthy' });
  await service.tick();
  expect(command).toHaveBeenLastCalledWith(id, { action: 'stop', owner: 'alice', plugin: 'test' });
  const row = await service.get('alice', id);
  if (!row) throw new Error('Missing installation');
  expect(row.state).toBe('attention');
  const reset = { action: 'reset' as const, confirmDeleteData: true, revision: row.revision };
  expect(await service.change('bob', id, reset)).toBeNull();
  expect(await service.change('alice', id, { ...reset, confirmDeleteData: false })).toBeNull();
  expect(await service.change('alice', id, { ...reset, revision: row.revision - 1 })).toBeNull();
  command.mockResolvedValue({ state: 'absent' });
  await service.change('alice', id, reset);
  expect(command).toHaveBeenLastCalledWith(id, { action: 'remove', owner: 'alice', plugin: 'test', deleteData: true });
  expect(await service.change('alice', id, reset)).toBeNull();
  await manager().tick();
  expect(command).toHaveBeenLastCalledWith(id, { action: 'ensure', owner: 'alice', plugin: 'test', image: next });
});

it('holds an upgrade when creation fails after the old container has been removed', async () => {
  const { service, id } = await upgrading();
  command
    .mockResolvedValueOnce({ state: 'running', image })
    .mockRejectedValueOnce(new ComputerServiceError('docker', 'disk full'))
    .mockResolvedValueOnce({ state: 'absent' });
  await service.tick();
  expect(await service.get('alice', id)).toMatchObject({ state: 'attention', retryAt: null });
  command.mockClear();
  await manager().tick();
  expect(command).not.toHaveBeenCalled();
});

it('reports a pending installation failure and backs off while the manager is offline', async () => {
  const service = manager();
  const a = await service.install('alice', 'test', image);
  if (!a) throw new Error('Missing installation');
  command.mockRejectedValueOnce(new ComputerServiceError('unreachable', 'offline'));
  await service.tick();
  expect(await service.get('alice', a.id)).toMatchObject({ state: 'failed', retryAt: expect.any(Date) });
  await service.tick();
  expect(command).toHaveBeenCalledTimes(1);
});

it('does not reset healthy installations on redundant enable or manager outages', async () => {
  const service = manager();
  const a = await service.install('alice', 'test', image);
  if (!a) throw new Error('Missing installation');
  command.mockResolvedValueOnce({ state: 'running', image });
  await service.tick();
  command.mockRejectedValueOnce(new ComputerServiceError('unreachable', 'offline'));
  await service.tick();
  expect(await service.get('alice', a.id)).toMatchObject({ state: 'running', failures: 0, retryAt: null });
  expect(await service.change('alice', a.id, { action: 'enable' })).toMatchObject({
    state: 'running',
    revision: a.revision,
  });
});

it('backs off failed deletion of an orphaned installation', async () => {
  const service = manager();
  await service.install('alice', 'test', image);
  await db.db.delete(user).where(eq(user.id, 'alice'));
  command.mockRejectedValueOnce(new ComputerServiceError('docker', 'busy'));
  await service.tick();
  await manager().tick();
  expect(command).toHaveBeenCalledTimes(1);
});

it('removes resources after the owner is deleted even when the server restarted', async () => {
  const service = manager();
  const a = await service.install('alice', 'test', image);
  await db.db.delete(user).where(eq(user.id, 'alice'));
  await manager().tick();
  expect(command).toHaveBeenCalledWith(a?.id, { action: 'remove', owner: 'alice', plugin: 'test', deleteData: true });
});
