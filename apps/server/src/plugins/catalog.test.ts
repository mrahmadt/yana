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
