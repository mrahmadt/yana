import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ComputerServiceError } from '../src/computers/client';
import { managedPlugins } from '../src/db/schema';
import { PluginCatalogService } from '../src/plugins/catalog';
import { ManagedService } from '../src/plugins/managed.service';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const api = '/api/plugins/managed';
const image = `ghcr.io/example/pages@sha256:${'a'.repeat(64)}`;
const next = image.replace('aaaa', 'bbbb');
const install = { plugin: 'pages', image };
let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let owner: typeof admin;
let service: ManagedService;
let pin = image;
const command = vi.fn();

beforeAll(async () => {
  yana = await startYana({ COMPUTERS_SECRET: 'x'.repeat(40), COMPUTERS_NETWORK: 'restricted' });
  service = yana.app.get(ManagedService);
  // Step the reconciler explicitly; only the external manager is simulated.
  await service.onApplicationShutdown();
  if (!service.client) throw new Error('Missing manager');
  vi.spyOn(service.client, 'managed').mockImplementation(command);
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
          managed: {
            $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
            name: 'io.example/pages',
            description: 'Read pages.',
            version: pin === image ? '1.0.0' : pin === next ? '1.0.1' : '1.0.2',
            packages: [
              {
                registryType: 'oci',
                identifier: pin,
                transport: { type: 'streamable-http', url: 'http://localhost:8080/mcp' },
              },
            ],
          },
        },
      ],
    }),
  );
  admin = yana.browser();
  const token = new URL((await createSetupLink(yana.db.db, PUBLIC_URL)) ?? '').searchParams.get('token') ?? '';
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Admin', email: 'admin@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token },
  );
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  await admin.post('/api/people', { name: 'Sara', email: 'sara@example.com', password: 'sara password 1' });
  owner = yana.browser();
  await owner.post('/api/auth/sign-in/email', { email: 'sara@example.com', password: 'sara password 1' });
}, 180_000);
beforeEach(async () => {
  await yana.db.db.delete(managedPlugins);
  command.mockReset();
  pin = image;
  await yana.app.get(PluginCatalogService).refresh();
});
afterAll(async () => {
  await yana?.close();
});

it('offers only reviewed releases and rejects forged installation options', async () => {
  expect((await yana.browser().get(api)).status).toBe(401);
  const result = await owner.get(api);
  expect(result.status).toBe(200);
  expect(result.json.catalog).toMatchObject([{ id: 'pages', version: '1.0.0', image }]);
  expect(JSON.stringify(result.json)).not.toContain('localhost');
  expect((await owner.post(api, { ...install, owner: 'another' })).status).toBe(400);
  expect((await owner.post(api, { ...install, image: next })).status).toBe(409);
  expect((await owner.get(api)).json.installations).toEqual([]);
});

it('hides releases and refuses to install without restricted networking', async () => {
  yana.config.COMPUTERS_NETWORK = 'open';
  try {
    expect((await owner.get(api)).json).toEqual({ configured: false, catalog: [], installations: [] });
    expect((await owner.post(api, install)).status).toBe(409);
  } finally {
    yana.config.COMPUTERS_NETWORK = 'restricted';
  }
});

it('reuses retained storage on reinstall and rejects a stale delete', async () => {
  const { id, revision } = (await owner.post(api, install)).json;
  const path = `${api}/${id}`;
  const removed = await owner.post(path, { action: 'remove', revision, deleteData: false });
  command.mockResolvedValue({ state: 'absent' });
  await service.tick();
  expect((await owner.get(api)).json.installations).toMatchObject([{ id, state: 'retained' }]);
  expect(command.mock.calls[0]?.[1]).toMatchObject({ action: 'remove', deleteData: false });
  expect((await owner.post(api, install)).json).toMatchObject({ id, state: 'pending' });
  expect((await owner.post(path, { action: 'remove', revision: removed.json.revision, deleteData: true })).status).toBe(
    409,
  );
});

it('limits lifecycle changes to the owner and rejects stale deletion after resume', async () => {
  const created = await owner.post(api, install);
  expect(created.status).toBe(201);
  const { id, revision } = created.json;
  expect(created.json).not.toHaveProperty('owner');
  expect((await owner.post(api, install)).json.id).toBe(id);
  const path = `${api}/${id}`;
  expect((await admin.get(api)).json.installations).toEqual([]);
  expect((await admin.post(path, { action: 'pause', revision })).status).toBe(404);
  const paused = await owner.post(path, { action: 'pause', revision });
  expect(paused.json.desired).toBe('paused');
  const resumed = await owner.post(path, { action: 'enable', revision: paused.json.revision });
  expect(resumed.json.desired).toBe('running');
  expect((await owner.post(path, { action: 'remove', deleteData: true, revision })).status).toBe(409);
  expect((await owner.post(path, { action: 'remove', revision: resumed.json.revision })).status).toBe(400);
  expect(
    (await owner.post(path, { action: 'remove', revision: resumed.json.revision, deleteData: true })).json.desired,
  ).toBe('delete');
  command.mockResolvedValue({ state: 'absent' });
  await service.tick();
  expect((await owner.get(api)).json.installations).toEqual([]);
});

async function failedUpgrade() {
  const created = await owner.post(api, install);
  expect(created.status).toBe(201);
  const { id, revision } = created.json;
  const path = `${api}/${id}`;
  pin = next;
  const catalog = yana.app.get(PluginCatalogService);
  await catalog.refresh();
  const upgrade = await owner.post(path, { action: 'upgrade', image: next, revision });
  expect(upgrade.json.image).toBe(next);
  command.mockResolvedValue({ state: 'stopped', image: next });
  await service.tick();
  const [failed] = (await owner.get(api)).json.installations;
  expect(failed.state).toBe('attention');
  command.mockClear();
  return { path, failed, catalog };
}

it('keeps recovery pending on manager failure and requires fresh confirmation for a reset', async () => {
  const { path, failed } = await failedUpgrade();
  const reset = { action: 'reset', revision: failed.revision, confirmDeleteData: true };
  expect(
    (await owner.post(path, { action: 'reset', revision: failed.revision, confirmDeleteData: false })).status,
  ).toBe(400);
  expect((await admin.post(path, reset)).status).toBe(404);
  expect((await owner.post(path, { ...reset, revision: failed.revision - 1 })).status).toBe(409);
  expect(command).not.toHaveBeenCalled();
  command.mockRejectedValueOnce(new ComputerServiceError('unreachable', 'private detail'));
  const outage = await owner.post(path, { action: 'retry', revision: failed.revision });
  expect(outage.status).toBe(503);
  expect(outage.json.textKey).toBe('plugins.managedUnavailable');
  expect(JSON.stringify(outage.json)).not.toContain('private detail');
  expect((await owner.get(api)).json.installations).toEqual([failed]);
  expect((await owner.post(path, reset)).json.state).toBe('pending');
  expect((await owner.post(path, reset)).status).toBe(409);
  expect(command.mock.calls.map(([, c]) => [c.action, c.deleteData])).toEqual([
    ['remove', false],
    ['remove', true],
  ]);
});

it('retries the same approved release with storage retained', async () => {
  const { path, failed } = await failedUpgrade();
  const retry = await owner.post(path, { action: 'retry', revision: failed.revision });
  expect(retry.json).toMatchObject({ state: 'pending', image: next });
  expect(command.mock.calls[0]?.[1]).toMatchObject({ action: 'remove', deleteData: false });
});

it('recovers a failed release with the current catalog replacement without deleting storage', async () => {
  const { path, failed, catalog } = await failedUpgrade();
  const id = failed.id;
  expect((await owner.post(path, { action: 'upgrade', image: next, revision: failed.revision })).status).toBe(409);
  pin = image.replace('aaaa', 'cccc');
  await catalog.refresh();
  command.mockClear();
  expect((await owner.post(path, { action: 'retry', revision: failed.revision })).status).toBe(409);
  const fixed = await owner.post(path, { action: 'upgrade', revision: failed.revision, image: pin });
  expect(fixed.json).toMatchObject({ state: 'pending', image: pin });
  await service.tick();
  expect(command.mock.calls.map(([, c]) => c.action)).toEqual(['status', 'ensure']);
  command.mockResolvedValue({ state: 'running', image: pin, health: 'healthy' });
  await service.tick();
  expect((await owner.get(api)).json.installations).toMatchObject([{ id, state: 'running', image: pin }]);
});
