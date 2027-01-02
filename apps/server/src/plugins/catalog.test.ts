import {
  type ConfigurationFields,
  ConfigurationSaveSchema,
  type ConfigurationValues,
  ManagedChangeSchema,
  ManagedCommandSchema,
  ManagedInstallSchema,
  managedPolicy,
  PluginAssignmentSchema,
  sameManagedPolicy,
  validConfiguration,
} from '@app/contracts';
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

describe('reviewed release policy', () => {
  it('preserves reviewed instructions and assignment choices only for a pinned image', () => {
    const skill = { name: 'guide', description: 'Read pages', instructions: 'Use read.' };
    for (const [schema, body] of [
      [ManagedInstallSchema, { plugin: 'pages', image }],
      [ManagedChangeSchema, { action: 'upgrade', revision: 1, image }],
    ] as const) {
      expect(schema.safeParse({ ...body, reviewed: [skill] }).data).toEqual({ ...body, reviewed: [skill] });
      expect(schema.safeParse({ ...body, reviewed: [skill, skill] }).success).toBe(false);
    }
    const installation = { image, skills: ['guide'] };
    expect(PluginAssignmentSchema.safeParse({ installation }).data).toEqual({ installation });
    for (const extra of [
      { image: 'latest' },
      { skills: ['guide', 'guide'] },
      { skills: ['a--b'] },
      { target: 'other' },
    ]) {
      expect(PluginAssignmentSchema.safeParse({ installation: { ...installation, ...extra } }).success).toBe(false);
    }
  });
  const github = { address: 'https://github.com/acme/pages', commit: 'a'.repeat(40), folder: 'plugin' };
  const companion = { github, skills: { guide: 'required', brief: 'recommended', notes: 'optional' } };
  const header = { name: 'X-Pages-Key', description: 'Read pages', format: 'string', isRequired: true, isSecret: true };
  const label = { en: 'Key', ar: 'مفتاح', es: 'Clave' };
  const key = { scope: 'installation', header: header.name, tools: ['read'], label, help: label };
  const settings = { pageKey: key };
  const transport = (headers: unknown[]) => ({
    ...record,
    packages: [{ ...container, transport: { ...container.transport, headers } }],
  });
  const release = { ...managed, access: 'installation', companion, settings, managed: transport([header]) };
  const read = (entry: unknown) => parseCatalog({ format: 1, plugins: [server, entry] })?.managed;
  it('pins translated pairing warnings only for linked accounts', () => {
    const message = { en: 'Risk', es: 'Riesgo', ar: 'خطر' };
    const pairingWarning = { version: 2, message };
    const entry = { ...managed, pairingWarning };
    const parsed = read(entry)?.[0];
    expect(parsed && managedPolicy(parsed)).toEqual({ access: 'linked', pairingWarning });
    expect(read({ ...entry, access: 'installation' })).toEqual([]);
    for (const bad of [
      { version: 0, message },
      { version: 2, message: { en: 'Risk' } },
    ]) {
      expect(read({ ...entry, pairingWarning: bad })).toEqual([]);
    }
  });

  const field = {
    scope: 'account' as const,
    tools: ['read'],
    label,
    help: label,
    required: true,
    schema: { type: 'integer' as const, minimum: 1, maximum: 10 },
  };
  const choices = { enum: ['a', 'b'], labels: { a: label, b: label } };
  const configuration: ConfigurationFields = {
    count: field,
    brief: { ...field, scope: 'assistant', schema: { type: 'boolean', default: false } },
    region: { ...field, scope: 'admin', schema: { type: 'string', ...choices } },
    folders: {
      ...field,
      required: false,
      schema: { type: 'array', items: { type: 'string', enum: choices.enum }, labels: choices.labels, maxItems: 2 },
    },
    link: { ...field, scope: 'installation', schema: { type: 'string', maxLength: 30, format: 'uri' } },
  };
  const command = (configuration: unknown) =>
    ManagedCommandSchema.safeParse({
      action: 'ensure',
      owner: 'one',
      plugin: managed.id,
      image,
      policy: { access: 'linked', configuration },
    }).success;

  it('pins reviewed preferences to the release and accepts the same manager policy', () => {
    const parsed = read({ ...managed, configuration })?.[0];
    expect(parsed?.configuration).toEqual(configuration);
    if (!parsed) throw new Error('Missing release');
    const policy = managedPolicy(parsed);
    expect(policy).toEqual({ access: 'linked', configuration });
    expect(command(configuration)).toBe(true);
    expect(
      sameManagedPolicy(policy, {
        ...policy,
        configuration: { ...configuration, count: { ...field, tools: ['write'] } },
      }),
    ).toBe(false);
    expect(read({ ...release, configuration })).toEqual([]);
    expect(read({ ...release, configuration: { pageKey: { ...field, scope: 'installation' } } })).toEqual([]);
  });

  it('rejects unsafe and inconsistent preferences in both catalog and manager', () => {
    for (const bad of [
      ...['constructor', 'prototype', '__proto__', 'apiKey', 'token', 'password', 'launch', 'transcriptionConsent'].map(
        (id) => ({ count: field, [id]: field }),
      ),
      ...[
        { scope: 'user' },
        { label: { en: 'Count' } },
        { tools: ['*'] },
        { tools: ['read', 'read'] },
        { secret: true },
        { schema: { type: 'string' } },
        { schema: { ...field.schema, default: 11 } },
        { schema: { type: 'string', ...choices, enum: ['a', 'a'] } },
        { schema: { type: 'string', ...choices, labels: { a: label } } },
        { schema: { type: 'string', ...choices, default: 'c' } },
        { schema: { type: 'string', maxLength: 30, format: 'uri', default: 'http://example.org' } },
      ].map((change) => ({ count: { ...field, ...change } })),
    ]) {
      expect(read({ ...managed, configuration: bad })).toEqual([]);
      expect(command(bad)).toBe(false);
    }
  });

  it('validates full replacements against only the requested scope', () => {
    const save = { image, version: null, values: { count: 2, folders: ['a'] } };
    expect(ConfigurationSaveSchema.parse(save)).toEqual(save);
    for (const change of [
      { image: 'latest' },
      { values: { token: 'x' } },
      { values: { count: 2, ['__proto__']: 'x' } },
      { values: { count: {} } },
      { scope: 'account' },
    ])
      expect(ConfigurationSaveSchema.safeParse({ ...save, ...change }).success).toBe(false);
    expect(validConfiguration(configuration, 'account', save.values)).toBe(true);
    expect(validConfiguration(configuration, 'assistant', {})).toBe(true);
    expect(validConfiguration(configuration, 'admin', { region: 'a' })).toBe(true);
    expect(validConfiguration(configuration, 'installation', { link: 'https://example.org' })).toBe(true);
    for (const link of ['http://example.org', 'https://a:b@example.org', 'https://example.org/too-long-for-this-field'])
      expect(validConfiguration(configuration, 'installation', { link })).toBe(false);
    const invalid: ConfigurationValues[] = [
      {},
      { count: 0 },
      { count: 2.5 },
      { count: '2' },
      { count: 2, brief: true },
      { count: 2, extra: true },
      { count: 2, folders: ['a', 'a'] },
      { count: 2, folders: ['c'] },
    ];
    for (const values of invalid) expect(validConfiguration(configuration, 'account', values)).toBe(false);
  });

  it('binds the complete policy to a pin and compares nested objects independently of storage order', () => {
    const parsed = read(release)?.[0];
    const legacy = read(managed)?.[0];
    if (!parsed || !legacy) throw new Error('Missing release');
    expect(managedPolicy(legacy)).toStrictEqual({ access: 'linked' });
    const policy = managedPolicy(parsed);
    if (!policy.companion) throw new Error('Missing companion');
    expect(policy).toStrictEqual({ access: 'installation', companion, settings, headers: [header] });
    expect(
      sameManagedPolicy(policy, {
        ...policy,
        companion: { skills: { notes: 'optional', brief: 'recommended', guide: 'required' }, github },
      }),
    ).toBe(true);
    expect(
      sameManagedPolicy(policy, {
        ...policy,
        companion: { ...policy.companion, github: { ...github, commit: 'b'.repeat(40) } },
      }),
    ).toBe(false);
  });

  it('requires installation access and a safe pinned companion with bounded, known skill roles', () => {
    for (const bad of [
      { ...managed, companion },
      { ...release, access: 'linked' },
      ...[
        { address: 'https://github.com.evil/acme/pages' },
        { address: 'https://github.com/acme/..' },
        { commit: 'main' },
        { folder: '../private' },
      ].map((change) => ({ ...release, companion: { ...companion, github: { ...github, ...change } } })),
      ...[
        {},
        { guide: 'always' },
        { 'two--words': 'required' },
        Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`skill-${i}`, 'optional'])),
      ].map((skills) => ({ ...release, companion: { github, skills } })),
    ])
      expect(read(bad)).toEqual([]);
  });

  it('accepts exactly one declared personal key, with localized copy and exact named tools', () => {
    for (const bad of [
      { ...release, settings: undefined },
      { ...release, managed: record },
      { ...release, settings: { ...settings, another: key } },
      { ...release, managed: transport([header, header]) },
      ...[
        { value: 'literal' },
        { default: 'literal' },
        { isRequired: false },
        { isSecret: false },
        { name: 'X-Other-Key' },
      ].map((change) => ({ ...release, managed: transport([{ ...header, ...change }]) })),
      ...[
        { scope: 'account' },
        { tools: [] },
        { tools: ['*'] },
        { tools: ['read', 'read'] },
        { label: { en: 'Key' } },
        { help: { ...label, ar: ' ' } },
        { value: 'literal' },
      ].map((change) => ({ ...release, settings: { pageKey: { ...key, ...change } } })),
      ...[
        'Authorization',
        'X-Forwarded-Host',
        'X-Real-IP',
        'X-HTTP-Method-Override',
        'X-Original-URL',
        'X-MCP-Session-Id',
        'X-Auth-Token',
        'X-Routing-Key',
        'X-Yana-Key',
        'X-Proxy-Key',
        'X-Pages-Key\r\n',
      ].map((name) => ({
        ...release,
        managed: transport([{ ...header, name }]),
        settings: { pageKey: { ...key, header: name } },
      })),
    ])
      expect(read(bad)).toEqual([]);
  });

  it('keeps service requirements distinct, versioned and bounded without hiding unrelated entries', () => {
    const optional = ['speech.transcribe.v1'];
    const required = ['video.v2'];
    const entry = { ...managed, hostServices: { optional, required } };
    expect(read(entry)).toEqual([entry]);
    for (const hostServices of [
      {},
      { optional, required: optional },
      { optional: ['service'] },
      { optional: [...optional, ...optional] },
      { optional, required: Array.from({ length: 16 }, (_, i) => `service-${i}.v1`) },
    ]) {
      expect(parseCatalog({ format: 1, plugins: [managed, { ...entry, id: 'bad', hostServices }] })?.managed).toEqual([
        managed,
      ]);
    }
  });
});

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

  it('reads what a plugin can do, and keeps the plugin when it cannot read that', () => {
    const can = [{ icon: 'search', title: 'Finds pages', text: 'By their words.' }];
    const file = parseCatalog({
      format: 1,
      plugins: [
        { ...server, can },
        { ...server, id: 'later', can: [{ ...can[0], icon: 'hologram' }] },
        { ...server, id: 'broken', can: 'much' },
        { ...managed, can },
      ],
    });
    expect(file?.plugins.map((plugin) => plugin.can)).toEqual([can, [{ ...can[0], icon: 'star' }], undefined]);
    expect(file?.managed[0]?.can).toEqual(can);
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
