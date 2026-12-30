import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import type { Computers } from './computers';
import { type Docker, DockerError, docker } from './docker';
import { handler } from './main';
import { managed, managedStream, stopBlocked } from './managed';
import { volumes } from './volumes';

const id = '35c5d5f2-c823-40a0-83e2-9c76533044cc';
const pin = `ghcr.io/acme/pages@sha256:${'a'.repeat(64)}`;
const request = { owner: 'owner-one', plugin: 'pages', image: pin };
const entry = {
  id: 'pages',
  name: 'Pages',
  summary: 'Read pages',
  category: 'Notes',
  publisher: 'Acme',
  tier: 'verified',
  homepage: 'https://acme.example',
  managed: {
    $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
    name: 'io.example/pages',
    description: 'Read pages',
    version: '1.0.0',
    packages: [
      {
        registryType: 'oci',
        identifier: pin,
        transport: { type: 'streamable-http', url: 'http://localhost:8080/mcp' },
      },
    ],
  },
};
const catalog = { format: 1, plugins: [entry] };
const secret = 'a'.repeat(40);

function fixture() {
  type Resource = { Id?: string; Name?: string; Config?: unknown; State?: { Running: boolean } };
  const resources = new Map<string, Resource>();
  const download = vi.fn(async () => Response.json(catalog));
  const pull = vi.fn<Docker['pull']>(async () => {});
  const proof = vi.fn(async () => 'restricted' as const);
  const info = { SecurityOptions: ['name=seccomp'] };
  const image = { Id: `sha256:${'b'.repeat(64)}`, RepoDigests: [pin], Config: {} };
  const call = vi.fn(async (method: string, path: string, body: Resource) => {
    if (path === '/info') return info;
    if (path === `/images/${pull.mock.lastCall?.[0]}/json`) return image;
    if (path === '/networks') return [];
    if (path.startsWith('/volumes?filters='))
      return { Volumes: [...resources].filter(([key]) => key.endsWith('-data')).map(([, resource]) => resource) };
    const [, kind, name = '', action] = path.split(/[/?]/);
    if (name === 'create') {
      const key = body.Name ?? path.split('name=')[1];
      if (!key) throw new Error(path);
      resources.set(
        key,
        kind === 'containers' ? { Id: 'immutable-id', Config: body, State: { Running: false } } : body,
      );
      return { Id: key };
    }
    const item = resources.get(name);
    if (!item) throw new DockerError(404, 'absent');
    if (method === 'GET') return item;
    if (method === 'DELETE') return resources.delete(name);
    if (item.State && (action === 'start' || action === 'stop')) {
      item.State.Running = action === 'start';
      return;
    }
    throw new Error(path);
  });
  const docker = { call, pull, tunnel: vi.fn() } as unknown as Docker;
  const run = managed(docker, 'site', { restricted: true, proof, download });
  const ensure = () => run(id, { ...request, action: 'ensure' });
  return { resources, download, pull, proof, info, image, run, ensure, docker };
}
const identity = { owner: request.owner, plugin: request.plugin };

it('checks the independently reviewed policy before starting or restarting a release', async () => {
  const f = fixture();
  const policy = { access: 'installation' as const, hostServices: { optional: ['speech.v1'] } };
  f.download.mockImplementation(async () => Response.json({ format: 1, plugins: [{ ...entry, ...policy }] }));
  await expect(f.ensure()).rejects.toMatchObject({ code: 'image' });
  expect(f.pull).not.toHaveBeenCalled();
  await expect(f.run(id, { ...request, action: 'ensure', policy })).resolves.toMatchObject({ state: 'running' });
  await f.run(id, { ...identity, action: 'stop' });
  await expect(f.run(id, { ...request, action: 'ensure', policy: { access: 'installation' } })).rejects.toMatchObject({
    code: 'image',
  });
  expect(f.pull).toHaveBeenCalledTimes(1);
});

it('refuses even a matching release that requires an unavailable service', async () => {
  const f = fixture();
  const policy = { access: 'linked' as const, hostServices: { required: ['speech.v1'] } };
  f.download.mockResolvedValueOnce(Response.json({ format: 1, plugins: [{ ...entry, ...policy }] }));
  await expect(f.run(id, { ...request, action: 'ensure', policy })).rejects.toMatchObject({ code: 'image' });
  expect(f.pull).not.toHaveBeenCalled();
});

it('keeps plugin storage out of ordinary computer backups, including after removal with storage retained', async () => {
  const f = fixture();
  await f.ensure();
  const backup = volumes(f.docker, 'site');
  expect(await backup.list()).toEqual([]);
  await f.run(id, { action: 'remove', ...identity, deleteData: false });
  expect(f.resources.size).toBe(1);
  expect(await backup.list()).toEqual([]);
});

it('answers status while another installation is downloading', async () => {
  const f = fixture();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.pull.mockImplementationOnce(() => {
    started.resolve();
    return release.promise;
  });
  const pending = f.ensure();
  await started.promise;
  try {
    const status = f.run('35c5d5f2-c823-40a0-83e2-9c76533044cd', { action: 'status', ...identity });
    expect(await Promise.race([status, new Promise((resolve) => setImmediate(() => resolve('queued')))])).toMatchObject(
      { state: 'absent' },
    );
  } finally {
    release.resolve();
    await pending;
  }
});

it('fixes the relay to the inspected container and port', async () => {
  const f = fixture();
  await f.ensure();
  const stream = managedStream(f.docker, 'site');
  for (const wrong of [{ owner: 'other' }, { plugin: 'other' }, { image: pin.replace('aaaa', 'bbbb') }]) {
    await expect(stream(id, { ...request, ...wrong })).rejects.toThrow();
  }
  expect(f.docker.tunnel).not.toHaveBeenCalled();
  await stream(id, request);
  expect(f.docker.tunnel).toHaveBeenCalledWith('immutable-id', ['nc', '-q', '0', '127.0.0.1', '8080'], {
    user: '10001:10001',
  });
  await f.run(id, { ...identity, action: 'stop' });
  await expect(stream(id, request)).rejects.toThrow();
  expect(f.docker.tunnel).toHaveBeenCalledTimes(1);
});

it('checks running services without a server request, stopping only explicitly blocked releases', async () => {
  const labels = { 'yana.installation': 'site', 'yana.managed': id, 'yana.managed.image': pin };
  const rows = [
    { Id: 'one', Labels: labels },
    { Id: 'two', Labels: { ...labels, 'yana.managed.image': pin.replace('aaaa', 'cccc') } },
    { Id: 'other', Labels: { ...labels, 'yana.installation': 'other' } },
  ];
  const call = vi.fn(async (method: string) => (method === 'GET' ? rows : null));
  const api = { call } as unknown as Docker;
  const blocked = [{ address: `https://${pin}`, reason: 'withdrawn' }];
  const download = vi.fn(async () => Response.json({ format: 1, plugins: [], blocked }));
  download.mockRejectedValueOnce(new Error('offline'));
  await expect(stopBlocked(api, 'site', download)).rejects.toMatchObject({ code: 'catalog' });
  for (const data of [
    { format: 1, plugins: [] },
    { ...catalog, blocked: [{}] },
    { format: 2, plugins: [], blocked },
  ]) {
    download.mockResolvedValueOnce(Response.json(data));
    await stopBlocked(api, 'site', download);
  }
  expect(call.mock.calls.every(([method]) => method === 'GET')).toBe(true);
  await stopBlocked(api, 'site', download);
  expect(call.mock.calls.filter(([method]) => method === 'POST')).toEqual([['POST', '/containers/one/stop']]);
});

it('keeps delisted releases running but stops a blocked release on ensure without deleting storage', async () => {
  const f = fixture();
  await f.ensure();
  f.download.mockResolvedValueOnce(Response.json({ format: 1, plugins: [] }));
  await expect(f.ensure()).resolves.toMatchObject({ state: 'running' });
  f.download.mockResolvedValue(
    Response.json({ format: 1, plugins: [], blocked: [{ address: 'https://ghcr.io/acme/pages', reason: 'unsafe' }] }),
  );
  await expect(f.ensure()).rejects.toMatchObject({ code: 'blocked' });
  await expect(f.run(id, { ...identity, action: 'status' })).resolves.toMatchObject({ state: 'stopped' });
  expect(f.resources.size).toBe(3);
  expect(f.pull).toHaveBeenCalledTimes(1);
});

it('starts a stopped release again after a newer one was listed, until it is blocked', async () => {
  const f = fixture();
  await f.ensure();
  const newer = structuredClone(catalog);
  for (const plugin of newer.plugins)
    for (const pkg of plugin.managed.packages) pkg.identifier = pin.replace('aaaa', 'cccc');
  const stop = () => f.run(id, { ...identity, action: 'stop' });
  for (const data of [newer, { format: 1, plugins: [] }]) {
    await stop();
    f.download.mockResolvedValueOnce(Response.json(data));
    await expect(f.ensure()).resolves.toMatchObject({ state: 'running', image: pin });
    await expect(f.run(id, { ...identity, action: 'status' })).resolves.toMatchObject({ state: 'running', image: pin });
  }
  expect(f.pull).toHaveBeenCalledTimes(1);
  await stop();
  f.download.mockResolvedValueOnce(Response.json({ format: 2, plugins: [] }));
  await expect(f.ensure()).rejects.toMatchObject({ code: 'image' });
  f.download.mockResolvedValueOnce(
    Response.json({ ...newer, blocked: [{ address: `https://${pin}`, reason: 'unsafe' }] }),
  );
  await expect(f.ensure()).rejects.toMatchObject({ code: 'blocked' });
  // Without its container it is a new installation, which needs the listed release.
  await f.run(id, { ...identity, action: 'remove', deleteData: false });
  f.download.mockResolvedValueOnce(Response.json(newer));
  await expect(f.ensure()).rejects.toMatchObject({ code: 'image' });
});

it('replaces a blocked digest with its approved successor in one request', async () => {
  const f = fixture();
  await f.ensure();
  const image = pin.replace('aaaa', 'cccc');
  const next = structuredClone(catalog);
  for (const plugin of next.plugins) for (const pkg of plugin.managed.packages) pkg.identifier = image;
  f.download.mockResolvedValueOnce(
    Response.json({ ...next, blocked: [{ address: `https://${pin}`, reason: 'unsafe' }] }),
  );
  f.image.RepoDigests = [image];
  f.image.Id = `sha256:${'d'.repeat(64)}`;
  await expect(f.run(id, { ...identity, action: 'ensure', image })).resolves.toMatchObject({ state: 'running', image });
  expect(f.pull).toHaveBeenLastCalledWith(image);
  await expect(f.run(id, { ...identity, action: 'status' })).resolves.toMatchObject({ state: 'running', image });
});

it.runIf(process.env.MANAGED_ROOTLESS_TEST === '1')('refuses this rootless daemon before downloading', async () => {
  const api = docker((process.env.DOCKER_HOST ?? '').replace('unix://', ''));
  const download = vi.fn(async () => {
    throw new Error('unexpected download');
  });
  const run = managed(api, 'test', { restricted: true, download });
  await expect(run(id, { ...request, action: 'ensure' })).rejects.toMatchObject({ code: 'network' });
  expect(download).not.toHaveBeenCalled();
});

it('checks a fresh independent catalog before pulling and verifies the result', async () => {
  const f = fixture();
  for (const data of [
    { ...catalog, plugins: [] },
    { ...catalog, plugins: [entry, entry] },
    { ...catalog, blocked: [{}] },
  ]) {
    f.download.mockResolvedValueOnce(Response.json(data));
    await expect(f.ensure()).rejects.toMatchObject({ code: 'image' });
  }
  f.download.mockResolvedValueOnce(
    Response.json({ ...catalog, blocked: [{ address: 'https://ghcr.io/acme', reason: 'withdrawn' }] }),
  );
  await expect(f.ensure()).rejects.toMatchObject({ code: 'blocked' });
  f.download.mockRejectedValueOnce(new Error('offline'));
  await expect(f.ensure()).rejects.toMatchObject({ code: 'catalog' });
  await expect(f.run(id, { ...request, action: 'ensure', image: pin.replace('aaaa', 'cccc') })).rejects.toMatchObject({
    code: 'image',
  });
  expect(f.pull).not.toHaveBeenCalled();
  f.image.RepoDigests = [];
  await expect(f.ensure()).rejects.toMatchObject({ code: 'image' });
  expect(f.pull).toHaveBeenCalledWith(pin);
  expect(f.resources.size).toBe(0);
});

it('requires a trusted registry, rootful Docker and proven isolation', async () => {
  const f = fixture();
  const open = managed(f.docker, 'site', { restricted: false, download: f.download, proof: f.proof });
  await expect(open(id, { action: 'ensure', ...request })).rejects.toMatchObject({ code: 'network' });
  f.info.SecurityOptions = ['name=rootless'];
  await expect(f.ensure()).rejects.toMatchObject({ code: 'network' });
  f.info.SecurityOptions = [];
  f.proof.mockRejectedValueOnce(new Error('missing'));
  await expect(f.ensure()).rejects.toThrow();
  expect(f.pull).not.toHaveBeenCalled();
});

it('keeps a running service during outages, restricts ownership and preserves storage until explicit deletion', async () => {
  const f = fixture();
  await f.ensure();
  expect(f.download).toHaveBeenCalledWith(
    new URL('https://cloud.yana-assistants.com/plugins/catalog.json'),
    expect.objectContaining({ redirect: 'error' }),
  );
  const box = [...f.resources.values()].find((x) => x.Config);
  if (!box?.State) throw new Error('Missing container');
  expect(box.Config).toMatchObject({
    Image: f.image.Id,
    User: '10001:10001',
    HostConfig: { ReadonlyRootfs: true, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges'], PidsLimit: 128 },
  });
  expect(box.Config).not.toHaveProperty('HostConfig.PortBindings');
  f.download.mockRejectedValue(new Error('offline'));
  await expect(f.ensure()).resolves.toMatchObject({ state: 'running' });
  await expect(f.run(id, { ...request, action: 'ensure', image: pin.replace('aaaa', 'cccc') })).rejects.toThrow();
  await expect(f.run(id, { ...identity, owner: 'other', action: 'stop' })).rejects.toMatchObject({ code: 'not-ours' });
  await expect(
    managed(f.docker, 'other', { restricted: false })(id, {
      ...identity,
      action: 'remove',
      deleteData: true,
    }),
  ).rejects.toMatchObject({ code: 'not-ours' });
  expect(box.State.Running).toBe(true);
  await f.run(id, { ...identity, action: 'stop' });
  expect(box.State.Running).toBe(false);
  await f.run(id, { ...identity, action: 'remove', deleteData: false });
  expect(f.resources.size).toBe(1);
  await f.run(id, { ...identity, action: 'remove', deleteData: true });
  expect(f.resources.size).toBe(0);
});

it('accepts only authenticated managed operations and never accepts Docker settings', async () => {
  const run = vi.fn(async () => ({ state: 'running' }));
  const server = http.createServer(handler({} as Computers, secret, undefined, undefined, undefined, undefined, run));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const send = async (body: object, token = secret, action = 'ensure') =>
    (
      await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/managed/${id}/${action}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      })
    ).status;
  try {
    expect(await send(request, 'bad')).toBe(401);
    for (const host of ['registry.example', 'ghcr.io.example', 'mirror.ghcr.io']) {
      expect(await send({ ...request, image: pin.replace('ghcr.io', host) })).toBe(400);
    }
    expect(await send({ ...request, HostConfig: { Privileged: true } })).toBe(400);
    expect(await send({ ...request, catalogUrl: 'https://test.invalid/plugins/catalog.json' })).toBe(400);
    expect(await send({ ...request, catalog })).toBe(400);
    expect(await send({ ...request, owner: '' })).toBe(400);
    expect(await send(request, secret, 'exec')).toBe(400);
    expect(run).not.toHaveBeenCalled();
    expect(await send(request)).toBe(200);
    const policy = { access: 'installation' };
    expect(await send({ ...request, policy })).toBe(200);
    expect(run).toHaveBeenLastCalledWith(id, { ...request, action: 'ensure', policy });
    expect(await send({ ...request, policy: { ...policy, ignored: true } })).toBe(400);
  } finally {
    server.close();
  }
});
