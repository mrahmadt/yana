import { describe, expect, it } from 'vitest';
import type { Config } from '../config';
import type { Db } from '../db';
import type { SettingsStore } from '../settings/settings-store';
import { PluginCatalogService, parseCatalog } from './catalog';

const listing = {
  id: 'pages',
  name: 'Pages',
  summary: 'Read and write pages.',
  category: 'Notes',
  publisher: 'Acme',
  tier: 'verified',
  homepage: 'https://acme.example',
};
const server = { ...listing, signIn: { kind: 'self' }, server: { address: 'https://MCP.acme.example' } };
const github = { address: 'https://github.com/acme/tools/tree/main/work', commit: 'a'.repeat(40), folder: 'work' };

const image = `ghcr.io/acme/pages@sha256:${'a'.repeat(64)}`;
const container = {
  registryType: 'oci',
  identifier: image,
  transport: { type: 'streamable-http', url: 'http://127.0.0.1:8080/mcp' },
};
const record = {
  $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
  name: 'io.example/pages',
  description: 'Read pages.',
  version: '1.0.0',
  packages: [container],
};
const managed = { ...listing, id: 'local-pages', managed: record };

describe('reviewed managed packages', () => {
  it('reads a pinned registry record without offering an ordinary remote server', () => {
    const file = parseCatalog({ format: 1, plugins: [managed] });
    expect(file?.managed).toEqual([managed]);
    expect(file?.plugins).toEqual([]);
  });

  it('distinguishes an explicit withdrawal from an unreadable catalog', () => {
    expect(parseCatalog({ format: 1, plugins: [] })).toBeNull();
    expect(parseCatalog({ format: 1, plugins: [] }, true)?.managed).toEqual([]);
    expect(parseCatalog({ format: 1, plugins: [], hidden: [managed] })?.managed).toEqual([]);
    expect(parseCatalog({ format: 1, plugins: [{ managed: 1 }] })).toBeNull();
  });

  it('allows an empty refresh only for a managed-only catalog', async () => {
    for (const ordinary of [
      { plugins: [server], hidden: [] },
      { plugins: [], hidden: [server] },
      { plugins: [], hidden: [] },
    ]) {
      const data = { format: 1, plugins: [...ordinary.plugins, managed], hidden: ordinary.hidden };
      let saved = false;
      const db = {
        select: () => ({ from: () => ({ where: async () => [{ data, fetchedAt: new Date() }] }) }),
        insert: () => ({
          values: () => ({
            onConflictDoUpdate: async () => {
              saved = true;
            },
          }),
        }),
      } as unknown as Db;
      const catalog = new PluginCatalogService(
        db,
        { YANA_CLOUD_URL: 'https://cloud.example' } as Config,
        { get: async () => ({ plugins: null }) } as unknown as SettingsStore,
      );
      await catalog.start(async () => Response.json({ format: 1, plugins: [] }));
      catalog.onApplicationShutdown();
      await catalog.refresh();
      if (ordinary.plugins.length || ordinary.hidden.length) {
        expect(saved).toBe(false);
        expect(catalog.serverName('https://mcp.acme.example/')).toBe('Pages');
      } else {
        expect(saved).toBe(true);
        expect(catalog.managedPackage(managed.id, image)).toBeUndefined();
      }
    }
  });

  it('rejects mutable or malformed image references and publisher runtime settings', () => {
    for (const change of [
      { identifier: 'ghcr.io/acme/pages:latest' },
      { identifier: 'ghcr.io/acme/pages:1.0.0' },
      { identifier: image.slice(0, -1) },
      { identifier: image.replace('ghcr.io', '127.0.0.1:5000') },
      { identifier: image.replace('ghcr.io', 'registry.example') },
      { identifier: image.replace('ghcr.io', 'ghcr.io.example') },
      { identifier: image.replace('ghcr.io', 'mirror.ghcr.io') },
      { identifier: `--privileged ${image}` },
      { registryType: 'npm' },
      { registryBaseUrl: 'https://other.example' },
      { runtimeArguments: [{ type: 'named', name: '--privileged' }] },
      { packageArguments: [{ type: 'positional', value: '-v/:/host' }] },
      { mounts: ['/var/run/docker.sock'] },
      { environmentVariables: [{ name: 'PATH', value: '/tmp' }] },
      { transport: { type: 'stdio' } },
      { transport: { ...container.transport, url: 'http://localhost:80/mcp' } },
      { transport: { ...container.transport, url: 'http://localhost:65536/mcp' } },
      { transport: { ...container.transport, headers: [{ name: 'Authorization' }] } },
      { transport: { ...container.transport, url: 'http://127.0.0.1:8080@other.example/mcp' } },
    ]) {
      const bad = { ...managed, managed: { ...record, packages: [{ ...container, ...change }] } };
      expect(parseCatalog({ format: 1, plugins: [server, bad] })?.managed, JSON.stringify(change)).toEqual([]);
    }
  });

  it('rejects ambiguous entries, including collisions with hidden or ordinary plugins', () => {
    for (const bad of [
      { ...managed, server: server.server, signIn: server.signIn },
      { ...managed, managed: { ...record, packages: [container, container] } },
      { ...managed, managed: { ...record, remotes: [container.transport] } },
      { ...managed, managed: { ...record, version: '1.x' } },
      { ...managed, managed: { ...record, name: '../..' } },
    ]) {
      const file = parseCatalog({ format: 1, plugins: [server, bad] });
      expect(file?.managed).toEqual([]);
      expect(file?.plugins).toHaveLength(1);
    }
    expect(parseCatalog({ format: 1, plugins: [server, managed], hidden: [managed] })?.managed).toEqual([]);
    expect(parseCatalog({ format: 1, plugins: [server, { ...managed, id: server.id }] })?.managed).toEqual([]);
  });

  it('honors a block on the registry, repository or exact release', () => {
    for (const address of ['https://ghcr.io/', 'https://ghcr.io/acme/pages', `https://${image}`]) {
      const blocked = [{ address, reason: 'Withdrawn' }];
      expect(parseCatalog({ format: 1, plugins: [managed], blocked })?.managed).toEqual([]);
    }
  });

  it('does not follow a redirect away from the configured catalog', async () => {
    const db = { select: () => ({ from: () => ({ where: async () => [] }) }) } as unknown as Db;
    const settings = { get: async () => ({ plugins: null }) } as unknown as SettingsStore;
    const catalog = new PluginCatalogService(db, { YANA_CLOUD_URL: 'https://cloud.example' } as Config, settings);
    let redirect: string | undefined;
    await catalog.start(async (_, options) => {
      redirect = options?.redirect;
      return Response.redirect('http://127.0.0.1/');
    });
    await catalog.refresh();
    catalog.onApplicationShutdown();
    expect(redirect).toBe('error');
  });

  it('serves a managed listing icon through the same catalog allowlist', async () => {
    const icon = `${'a'.repeat(32)}.png`;
    const data = { format: 1, plugins: [{ ...managed, icon }] };
    const db = {
      select: () => ({ from: () => ({ where: async () => [{ data, fetchedAt: new Date() }] }) }),
    } as unknown as Db;
    const settings = { get: async () => ({ plugins: null }) } as unknown as SettingsStore;
    const catalog = new PluginCatalogService(db, { YANA_CLOUD_URL: 'https://cloud.example' } as Config, settings);
    await catalog.start(async () => new Response('picture'));
    catalog.onApplicationShutdown();
    expect((await catalog.icon(icon))?.type).toBe('image/png');
    expect(await catalog.icon(`${'b'.repeat(32)}.png`)).toBeNull();
  });

  it('requires the exact reviewed image for the requested listing while the catalog is on', async () => {
    const data = { format: 1, plugins: [server, managed], hidden: [{ ...managed, id: 'old' }] };
    const db = {
      select: () => ({ from: () => ({ where: async () => [{ data, fetchedAt: new Date() }] }) }),
    } as unknown as Db;
    const settings = { get: async () => ({ plugins: null }), update: async () => {} } as unknown as SettingsStore;
    const catalog = new PluginCatalogService(db, {} as Config, settings);
    await catalog.start();
    catalog.onApplicationShutdown();
    expect(catalog.managedPackage(managed.id, image)).toEqual(managed);
    expect(catalog.managedPackage(managed.id, `${image.slice(0, -1)}b`)).toBeUndefined();
    expect(catalog.managedPackage(managed.id, image.replace('acme', 'another'))).toBeUndefined();
    expect(catalog.managedPackage('old', image)).toBeUndefined();
    expect(catalog.managedPackage(server.id, image)).toBeUndefined();
    await catalog.turn(true);
    expect(catalog.managedPackage(managed.id, image)).toBeUndefined();
  });
});

describe('the plugin catalog', () => {
  it('reads servers and packages, and leaves out what it does not know, so that the catalog can grow', () => {
    const file = parseCatalog({
      format: 1,
      later: true,
      plugins: [
        { ...server, stars: 5 },
        { ...listing, id: 'work', github, holds: { skills: 2, servers: 1 } },
        { ...server, id: 'new-way', signIn: { kind: 'passkey' } },
        { ...server, id: 'script', homepage: 'javascript:alert(1)' },
        { ...server, id: 'plain', server: { address: 'http://mcp.acme.example' } },
        { ...server, name: 'A second with its id' },
        null,
      ],
      hidden: [{ ...listing, id: 'old', github: { ...github, folder: 'old' }, holds: { skills: 1, servers: 0 } }, null],
    });
    const plugins = file?.plugins;
    expect(file?.hidden.map((plugin) => plugin.id)).toEqual(['old']);
    expect(plugins?.map((plugin) => plugin.id)).toEqual(['pages', 'work']);
    expect(plugins?.[0]).toMatchObject({ name: 'Pages', server: { address: 'https://mcp.acme.example/' } });
    expect(plugins?.[0]).not.toHaveProperty('stars');
  });

  it('refuses a file of another form, or with nothing it can read', () => {
    for (const data of [null, [], 'x', { format: 2, plugins: [server] }, { format: 1 }, { format: 1, plugins: [{}] }])
      expect(parseCatalog(data)).toBeNull();
  });

  it('hides a plugin from Browse, but still knows its version and sign-in', async () => {
    const data = {
      format: 1,
      plugins: [],
      hidden: [server, { ...listing, id: 'work', github, holds: { skills: 2, servers: 1 } }],
    };
    const db = {
      select: () => ({ from: () => ({ where: async () => [{ data, fetchedAt: new Date() }] }) }),
    } as unknown as Db;
    const settings = { get: async () => ({ plugins: null }) } as unknown as SettingsStore;
    const catalog = new PluginCatalogService(db, {} as Config, settings);
    await catalog.start();
    catalog.onApplicationShutdown();
    expect(await catalog.read()).toEqual({ plugins: [] });
    expect(catalog.signIn('https://mcp.acme.example/')).toEqual({ kind: 'self' });
    expect(catalog.serverName('https://mcp.acme.example/')).toBe('Pages');
    expect(catalog.serverName('https://mcp.acme.example/other')).toBeUndefined();
    expect(catalog.package(github.address)).toMatchObject({ commit: github.commit });
  });
});
