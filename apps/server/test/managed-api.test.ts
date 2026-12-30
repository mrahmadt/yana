import { createServer } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { EventsExtension } from '@modelcontextprotocol/server/ext/events';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { releaseFailure } from '../src/chat/plugin-release';
import { ComputerServiceError } from '../src/computers/client';
import {
  plugins as installed,
  managedPlugins,
  managedRevocations,
  pluginAccounts,
  pluginConfiguration,
  pluginServers,
  pluginSkills,
  pluginToolRules,
  pluginTools,
} from '../src/db/schema';
import { PluginCatalogService } from '../src/plugins/catalog';
import { eventHash } from '../src/plugins/events';
import { ManagedService } from '../src/plugins/managed.service';
import { ManagedRevocations } from '../src/plugins/managed-revocations';
import { ManagedTools } from '../src/plugins/managed-tools';
import { connect as connectMcp } from '../src/plugins/mcp';
import { PluginsService } from '../src/plugins/plugins.service';
import { chooseServerTools } from '../src/plugins/server-tools';
import { PluginChecks } from '../src/routines/plugin-checks';
import { createSetupLink } from '../src/setup/links';
import { SECRET_BOX } from '../src/tokens';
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
let preferences = false;
const fieldText = { en: 'Folder', es: 'Carpeta', ar: 'المجلد' };
const command = vi.fn();

beforeAll(async () => {
  yana = await startYana({ COMPUTERS_SECRET: 'x'.repeat(40), COMPUTERS_NETWORK: 'restricted' });
  service = yana.app.get(ManagedService);
  // Step the reconciler explicitly; only the external manager is simulated.
  await service.onApplicationShutdown();
  await yana.app.get(ManagedRevocations).onApplicationShutdown();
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
          ...(preferences && {
            pairingWarning: { version: 2, message: fieldText },
            configuration: {
              folder: {
                scope: 'account',
                required: false,
                label: fieldText,
                help: fieldText,
                tools: ['pages'],
                schema: { type: 'string', maxLength: 48 },
              },
            },
          }),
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
  preferences = false;
  await yana.app.get(PluginCatalogService).refresh();
});
afterAll(async () => {
  await yana?.close();
});

it('offers configured tools only on ready targets and refuses stale approvals without saving field values in choices', async () => {
  const app = yana.app.get(PluginsService);
  const user = (await owner.get('/api/me')).json.user.id;
  const assistant = (await owner.post('/api/spaces', { name: 'Preferences', assistantName: 'Main' })).json
    .mainAssistantId;
  const db = yana.db.db;
  const label = { en: 'Units', es: 'Unidades', ar: 'الوحدات' };
  const [row] = await db
    .insert(managedPlugins)
    .values({
      ...install,
      owner: user,
      userId: user,
      state: 'running',
      policy: {
        access: 'installation',
        configuration: {
          units: {
            scope: 'assistant',
            label,
            help: label,
            required: true,
            tools: ['read'],
            schema: { type: 'string', maxLength: 32 },
          },
        },
      },
    })
    .returning();
  if (!row) throw Error('missing installation');
  const { id } = row;
  await db
    .insert(installed)
    .values({ id, userId: user, name: 'Readings', kind: 'server', slug: 'readings', source: `managed:${id}` });
  await db.insert(pluginServers).values({ pluginId: id, address: `managed:${id}` });
  const [target] = await db.insert(pluginAccounts).values({ pluginId: id, installationOnly: true }).returning();
  if (!target) throw Error('missing target');
  await db.insert(pluginTools).values(
    ['read', 'public'].map((name) => ({
      pluginId: id,
      name,
      description: name,
      schema: {},
      hash: 'known',
      readOnly: true,
    })),
  );
  expect(
    (
      await owner.put(`/api/plugins/${id}/assistants/${assistant}`, {
        accounts: { [target.id]: {} },
        installation: { image, skills: [] },
      })
    ).status,
  ).toBe(204);
  const choices = async () => chooseServerTools(await app.serverTools(assistant)).filter((c) => c.pluginId === id);
  expect((await choices()).map((c) => c.tool)).toEqual(['public']);
  const path = `/api/plugins/managed/${id}/configuration/assistant/${assistant}`;
  const edit = async (units: string) =>
    owner.put(path, { values: { units }, image, version: (await owner.get(path)).json.version });
  expect((await edit('metric')).status).toBe(200);
  const picked = (await choices()).find((c) => c.tool === 'read');
  const offered = picked?.accounts?.[0];
  if (!picked || !offered?.release) throw Error('missing configured choice');
  expect(JSON.stringify(picked)).not.toContain('metric');
  expect(await app.accountFor(user, assistant, id, target.id, picked, offered)).toBeTruthy();
  const release = offered.release;
  const checks = yana.app.get(PluginChecks);
  const scheduled = await checks.resolve(picked, picked.name, {});
  expect(scheduled.release).toEqual(release);
  expect((await checks.listTarget(assistant, scheduled))?.choice.release).toEqual(release);
  expect(await db.transaction((tx) => releaseFailure(tx, user, target.id, release))).toBeNull();
  expect((await edit('imperial')).status).toBe(200);
  await expect(
    app.setRule(user, id, picked.toolId, target.id, 'allow', {
      assistant,
      version: `${image}:${release.configuration?.version}`,
    }),
  ).rejects.toMatchObject({ status: 409 });
  await expect(checks.items({ userId: user, assistantId: assistant }, scheduled, true)).rejects.toMatchObject({
    reason: 'tool_gone',
  });
  expect(await app.accountFor(user, assistant, id, target.id, picked, offered)).toBeNull();
  expect(await db.transaction((tx) => releaseFailure(tx, user, target.id, release))).toBe('tool_gone');
  expect((await choices()).find((c) => c.tool === 'public')?.accounts?.[0]?.release).toBeUndefined();
  await db.delete(installed).where(eq(installed.id, id));
});

it('requires an explicit installation target and limits companion skills to each assignment', async () => {
  const app = yana.app.get(PluginsService);
  const user = (await owner.get('/api/me')).json.user.id;
  const space = (await owner.post('/api/spaces', { name: 'Test', assistantName: 'Main' })).json.id;
  const assistant = (
    await owner.post(`/api/spaces/${space}/assistants`, {
      name: 'Reader',
      personality: 'calm',
      kite: null,
      instructions: 'Read carefully.',
      about: '',
    })
  ).json.id;
  const db = yana.db.db;
  const skills = { guide: 'required', brief: 'recommended', packing: 'optional' } as const;
  const companion = {
    github: { address: 'https://github.com/example/pages', commit: 'a'.repeat(40), folder: 'plugin' },
    skills,
  };
  const [row] = await db
    .insert(managedPlugins)
    .values({
      ...install,
      owner: user,
      userId: user,
      state: 'running',
      policy: { access: 'installation', companion },
    })
    .returning();
  if (!row) throw Error('missing installation');
  const id = row.id;
  await db
    .insert(installed)
    .values({ id, userId: user, name: 'Pages', kind: 'server', slug: 'pages', source: `managed:${id}` });
  await db.insert(pluginServers).values({ pluginId: id, address: `managed:${id}` });
  const [target] = await db.insert(pluginAccounts).values({ pluginId: id, installationOnly: true }).returning();
  if (!target) throw Error('missing target');
  const saved = await db
    .insert(pluginSkills)
    .values(Object.keys(skills).map((name) => ({ pluginId: id, name, description: name, instructions: `Use ${name}` })))
    .returning();
  const path = `/api/plugins/${id}`;
  const assignment = `${path}/assistants/${assistant}`;
  const give = (names: string[], pin = image) =>
    owner.put(assignment, { accounts: { [target.id]: {} }, installation: { image: pin, skills: names } });
  expect((await owner.put(assignment, {})).status).toBe(409);
  expect((await give(['brief'], next)).status).toBe(409);
  expect((await give(['unknown'])).status).toBe(409);
  expect((await give(['brief'])).status).toBe(204);
  expect(
    (await admin.put(assignment, { accounts: { [target.id]: {} }, installation: { image, skills: [] } })).status,
  ).toBe(404);
  await db
    .update(managedPlugins)
    .set({ previousImage: next, previousPolicy: { access: 'installation' } })
    .where(eq(managedPlugins.id, id));
  expect((await app.one(user, id))?.installation?.image).toBe(image);
  expect((await app.skillLines(assistant)).map((s) => s.name)).toEqual(['brief', 'guide']);
  await db.update(managedPlugins).set({ previousImage: null, previousPolicy: null }).where(eq(managedPlugins.id, id));
  expect(await app.accountFor(user, assistant, id, null)).toBeNull();
  expect(await app.accountFor(user, assistant, id, target.id)).toMatchObject({ address: `managed:${id}` });
  expect(await app.one(user, id)).toMatchObject({
    server: { accounts: [] },
    installation: { target: target.id, available: true, selections: { [assistant]: ['brief'] } },
  });
  expect((await owner.put(`${path}/accounts/${target.id}`, { label: 'Work' })).status).toBe(404);
  expect((await owner.request('DELETE', `${path}/accounts/${target.id}`)).status).toBe(404);
  expect((await app.skillLines(assistant)).map((s) => s.name)).toEqual(['brief', 'guide']);
  expect(await app.skillNamed(assistant, 'packing')).toBeNull();
  expect(await app.skillFor(user, assistant, saved.find((s) => s.name === 'packing')?.id ?? '')).toBeNull();
  expect(await app.requiredSkills(user, assistant, id)).toMatchObject([{ name: 'guide', instructions: 'Use guide' }]);
  expect((await give(['packing'])).status).toBe(204);
  expect((await app.skillLines(assistant)).map((s) => s.name)).toEqual(['guide', 'packing']);
  expect((await owner.request('DELETE', assignment)).status).toBe(204);
  expect(await app.requiredSkills(user, assistant, id)).toBeNull();
  expect((await give([])).status).toBe(204);
  expect((await app.skillLines(assistant)).map((s) => s.name)).toEqual(['guide']);
  const own = await app.create(user, {
    name: 'Own',
    skills: [{ name: 'brief', description: 'Short', instructions: 'Write briefly' }],
  });
  if (!('plugin' in own)) throw Error('missing own skill');
  expect(await app.assign(user, own.plugin.id, assistant, true)).toEqual({ ok: true });
  expect((await give(['brief'])).status).toBe(409);
  expect(await app.skillNamed(assistant, 'brief')).toMatchObject({ pluginId: own.plugin.id });
  expect((await give(['packing'])).status).toBe(204);
  await db.update(managedPlugins).set({ desired: 'paused' }).where(eq(managedPlugins.id, id));
  expect((await app.one(user, id))?.installation?.available).toBe(false);
  const [tool] = await db
    .insert(pluginTools)
    .values({
      pluginId: id,
      name: 'read',
      description: 'Read',
      schema: {},
      hash: 'known',
      readOnly: true,
      callers: 'assistant',
    })
    .returning();
  if (!tool) throw Error('missing tool');
  expect(await app.setRule(user, id, tool.id, target.id, 'block')).toBe(true);
  await expect(app.setRule(user, id, tool.id, target.id, 'ask')).rejects.toThrow();
  await expect(app.setRule(user, id, tool.id, target.id, 'allow')).rejects.toThrow();
  expect((await give([])).status).toBe(204);
  expect((await give(['packing'])).status).toBe(409);
  expect(await app.requiredSkills(user, assistant, id)).toBeNull();
  expect(await app.skillNamed(assistant, 'guide')).toBeNull();
  expect((await app.skillLines(assistant)).map((s) => s.name)).toEqual(['brief']);
  expect(await app.skillFor(user, assistant, saved.find((s) => s.name === 'guide')?.id ?? '')).toBeNull();
  await app.remove(user, own.plugin.id);
  await db.delete(installed).where(eq(installed.id, id));
});

it('keeps installation credentials out of owner views and rejects stale, foreign and malformed changes', async () => {
  const user = (await owner.get('/api/me')).json.user.id;
  const label = { en: 'Key', ar: 'مفتاح', es: 'Clave' };
  const [row] = await yana.db.db
    .insert(managedPlugins)
    .values({
      ...install,
      owner: user,
      userId: user,
      state: 'running',
      policy: {
        access: 'installation',
        headers: [{ name: 'X-Page-Key', description: 'Key', format: 'string', isSecret: true, isRequired: true }],
        settings: { key: { header: 'X-Page-Key', scope: 'installation', tools: ['read'], label, help: label } },
      },
    })
    .returning();
  if (!row) throw Error('missing installation');
  const path = `${api}/${row.id}/key`;
  const input = { revision: row.revision, credentialRevision: 0, value: 'synthetic-personal-key' };
  expect((await admin.put(path, input)).status).toBe(409);
  const malformed = await owner.put(path, { ...input, value: `${input.value}\r\nX-Other: value` });
  expect(malformed.status).toBe(400);
  expect(JSON.stringify(malformed.json)).not.toContain(input.value);
  expect((await owner.put(path, input)).status).toBe(204);
  expect((await owner.put(path, input)).status).toBe(409);
  const overview = (await owner.get(api)).json;
  expect(overview.installations).toMatchObject([{ credentialRevision: 1, keyState: 'saved' }]);
  const stored = await service.get(user, row.id);
  expect(stored?.credential).toBeTruthy();
  expect(stored?.credential).not.toContain(input.value);
  expect(JSON.stringify(overview)).not.toContain(input.value);
  expect(JSON.stringify(overview)).not.toContain(stored?.credential);
  const db = yana.db.db;
  await db
    .insert(installed)
    .values({ id: row.id, userId: user, name: 'Pages', kind: 'server', slug: 'pages', source: `managed:${row.id}` });
  const [target] = await db.insert(pluginAccounts).values({ pluginId: row.id, installationOnly: true }).returning();
  if (!target) throw Error('missing target');
  const tools = await db
    .insert(pluginTools)
    .values(
      ['read', 'public'].map((name) => ({
        pluginId: row.id,
        name,
        description: name,
        schema: {},
        hash: name,
        readOnly: true,
        callers: 'assistant' as const,
      })),
    )
    .returning();
  for (const tool of tools)
    await db.insert(pluginToolRules).values({ accountId: target.id, toolId: tool.id, rule: 'allow' });
  expect((await owner.put(path, { ...input, value: null, credentialRevision: 1 })).status).toBe(204);
  expect(await db.select().from(pluginToolRules).where(eq(pluginToolRules.accountId, target.id))).toMatchObject([
    { toolId: tools.find((t) => t.name === 'public')?.id, rule: 'allow' },
  ]);
  await db.delete(installed).where(eq(installed.id, row.id));
  expect((await service.get(user, row.id))?.credential).toBeNull();
  await yana.db.db
    .update(managedPlugins)
    .set({ desired: 'paused', state: 'paused' })
    .where(eq(managedPlugins.id, row.id));
  expect((await owner.put(path, { ...input, credentialRevision: 2 })).status).toBe(204);
  await yana.db.db
    .update(managedPlugins)
    .set({ policy: { access: 'linked' }, credential: null })
    .where(eq(managedPlugins.id, row.id));
  expect((await owner.put(path, { ...input, credentialRevision: 3 })).status).toBe(409);
});

it('pairs through the private listener, keeps credentials private and rejects stale and foreign handoffs', async () => {
  preferences = true;
  await yana.app.get(PluginCatalogService).refresh();
  const delivered: unknown[] = [];
  const base = 'http://127.0.0.1:8080';
  const events = new EventsExtension();
  const check = vi.fn(async () => ({ events: [], cursor: '0', hasMore: false }));
  events.registerEvent('page.created', {
    inputSchema: z.object({ folder: z.string() }),
    payloadSchema: z.object({ title: z.string() }),
    check,
  });
  let offerEvents = false;
  let updated = false;
  const mcp = toNodeHandler(
    createMcpHandler(() => {
      const server = new McpServer({ name: 'Pages', version: '1' }, offerEvents ? { extensions: [events] } : {});
      const ok = async () => ({ content: [{ type: 'text' as const, text: 'ok' }] });
      server.registerTool('pages', { description: updated ? 'List all pages' : 'List pages' }, ok);
      server.registerTool('index', { description: 'Read the index' }, ok);
      if (updated) server.registerTool('find', { description: 'Find a page' }, ok);
      return server;
    }),
  );
  let ready = false,
    seq = 0,
    issued = 0;
  const grants = new Map<string, URLSearchParams>();
  const revoked: string[] = [];
  let refuseRevocation = '';
  let rejectToken = false;
  let refreshes = 0;
  let lookups = 0;
  let monitoring = false;
  const http = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url ?? '/', base);
    const form = new URLSearchParams(body);
    const json = (data: unknown, status = 200) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    const redirect = (location: string) => res.writeHead(303, { location }).end();
    const session = url.searchParams.get('session') ?? url.searchParams.get('request_uri') ?? '';
    const g = grants.get(session);
    switch (url.pathname) {
      case '/.well-known/oauth-protected-resource/mcp':
        return json({ resource: `${base}/mcp`, authorization_servers: [base] });
      case '/.well-known/oauth-authorization-server':
        lookups++;
        return json({
          ...(monitoring && {
            scopes_supported: ['yana.status.v1'],
            grant_types_supported: ['urn:ietf:params:oauth:grant-type:token-exchange'],
          }),
          issuer: base,
          registration_endpoint: `${base}/register`,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          pushed_authorization_request_endpoint: `${base}/par`,
          revocation_endpoint: `${base}/revoke`,
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_basic'],
        });
      case '/register':
        return json(
          {
            ...JSON.parse(body),
            client_id: `app${++seq}`,
            client_secret: 'private-secret',
            client_secret_expires_at: 0,
          },
          201,
        );
      case '/par':
        grants.set(form.get('state') ?? '', form);
        return json({ request_uri: form.get('state'), expires_in: 60 }, 201);
      case '/authorize':
        if (g) return redirect(`${base}/continue?session=${session}`);
        break;
      case '/continue':
        if (!g) break;
        if (ready) return redirect(`${g.get('redirect_uri')}?code=${session}&state=${session}`);
        return res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'bad=1' }).end('<p>Scan</p>');
      case '/token':
        if (form.get('grant_type') === 'refresh_token') {
          if (form.get('refresh_token') !== 'refresh-1') return json({ error: 'invalid_grant' }, 400);
          refreshes++;
          return json({
            access_token: 'private-token-rotated',
            refresh_token: 'refresh-rotated',
            token_type: 'Bearer',
          });
        }
        if (!grants.delete(form.get('code') ?? '')) break;
        return json({
          access_token: `private-token-${++issued}`,
          refresh_token: issued === 4 ? 'refresh-3' : `refresh-${issued}`,
          token_type: 'Bearer',
        });
      case '/revoke':
        if (form.get('token') === refuseRevocation) return res.writeHead(503).end();
        revoked.push(form.get('token') ?? '');
        return res.writeHead(200).end();
      case '/mcp':
        if (rejectToken) return res.writeHead(401).end();
        if (body && JSON.parse(body).params?._meta?.['yana.app/configuration']) {
          const rpc = JSON.parse(body);
          delivered.push({
            method: rpc.method,
            args: rpc.params.arguments,
            preferences: rpc.params._meta['yana.app/configuration'],
          });
        }
        if (req.headers.authorization?.startsWith('Bearer private-token-'))
          return mcp(req, res, body ? JSON.parse(body) : undefined);
        break;
    }
    res.writeHead(403).end();
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  if (!service.client) throw new Error('Missing manager');
  const listener = async () => connect((http.address() as AddressInfo).port, '127.0.0.1');
  const tunnel = vi.spyOn(service.client, 'managedStream').mockImplementation(listener);
  try {
    const { id } = (await owner.post(api, install)).json;
    command.mockResolvedValue({ state: 'running', image, port: '8080' });
    await service.tick();
    let { revision } = (await owner.get(api)).json.installations[0];
    const start = `${api}/${id}/pair`;
    const before = Date.now();
    const discoveries = lookups;
    expect((await owner.post(start, { revision, label: 'Work' })).status).toBe(409);
    expect((await owner.post(start, { revision, label: 'Work', acceptedWarning: 1 })).status).toBe(409);
    expect(lookups).toBe(discoveries);
    const pair = async (input: object) => {
      ready = false;
      const made = await owner.post(start, { revision, acceptedWarning: 2, ...input });
      expect(made.status, made.json.message).toBe(201);
      expect(made.json.expiresAt - Date.now()).toBeGreaterThan(60000);
      expect(JSON.stringify(made.json)).not.toContain('private-');
      const path = `${api}/pair/${made.json.id}`;
      expect((await admin.get(path)).status).toBe(404);
      expect((await admin.post(path, {})).status).toBe(404);
      const page = await owner.raw('GET', path);
      expect(page.status).toBe(200);
      expect(page.headers['content-security-policy']).toContain("sandbox; default-src 'none'");
      expect(page.headers['set-cookie']).toBeUndefined();
      expect(page.body.toString()).toBe('<p>Scan</p>');
      expect((await owner.get(path)).status).toBe(404);
      expect((await owner.post(path, {})).json).toEqual({ state: 'waiting' });
      ready = true;
      return path;
    };
    expect((await admin.post(start, { revision, label: 'Work' })).status).toBe(404);
    const first = await pair({ label: 'Work' });
    expect((await owner.post(first, {})).json).toEqual({ state: 'connected' });
    expect((await owner.post(first, {})).status).toBe(404);
    const plugin = (await owner.get('/api/plugins')).json[0];
    expect(plugin.assistants).toEqual([]);
    expect(plugin.server.accounts).toMatchObject([{ label: 'Work', signIn: true }]);
    const status = `${api}/${id}/accounts/${plugin.server.accounts[0].id}/status`;
    expect((await admin.post(status, {})).status).toBe(404);
    expect((await owner.post(status, {})).json).toEqual({ result: 'unsupported' });
    const support = `${api}/${id}/status-support`;
    const count = lookups;
    expect((await owner.get(support)).json).toEqual({ revision, supported: false });
    expect(lookups).toBe(count);
    expect((await admin.get(support)).status).toBe(404);
    monitoring = true;
    await yana.db.db
      .update(managedPlugins)
      .set({ statusSupport: null, statusCheckedAt: null })
      .where(eq(managedPlugins.id, id));
    const checks = await Promise.all([owner.get(support), owner.get(support)]);
    for (const check of checks) expect(check.json).toEqual({ revision, supported: true });
    expect(lookups).toBe(count + 1);
    monitoring = false;
    expect(JSON.stringify(plugin)).not.toContain('private-');
    const space = (await owner.post('/api/spaces', { name: 'Work', assistantName: 'Main' })).json.id;
    const assistant = (
      await owner.post(`/api/spaces/${space}/assistants`, {
        name: 'Tester',
        personality: 'calm',
        kite: null,
        instructions: 'Use tools with care.',
        about: '',
      })
    ).json.id;
    const plugins = yana.app.get(PluginsService);
    expect((await owner.put(`/api/plugins/${id}/assistants/${assistant}`, {})).status).toBe(204);
    expect((await owner.post(`/api/plugins/${id}/accounts`, { label: 'Bypass' })).status).toBe(409);
    const second = await pair({ label: 'Home' });
    expect((await owner.post(second, {})).json).toEqual({ state: 'connected' });
    const userId = (await owner.get('/api/me')).json.user.id;
    const accountId = plugin.server.accounts[0].id;
    const acceptance = async () => (await plugins.managedCredential(userId, id, accountId))?.warningAcceptance;
    expect(await acceptance()).toMatchObject({ version: 2, at: expect.any(Number) });
    expect((await acceptance())?.at).toBeGreaterThanOrEqual(before);
    expect((await owner.post(start, { revision, accountId })).status).toBe(409);
    const reconnect = Date.now();
    const again = await pair({ accountId });
    const previous = await plugins.accountFor(userId, assistant, id, plugin.server.accounts[0].id);
    rejectToken = true;
    if (!previous) throw new Error('Missing account');
    await expect(connectMcp(previous.address, previous.access)).rejects.toThrow();
    rejectToken = false;
    expect(refreshes).toBe(1);
    expect((await acceptance())?.version).toBe(2);
    refuseRevocation = 'private-token-rotated';
    expect((await owner.post(again, {})).json).toEqual({ state: 'connected' });
    expect((await acceptance())?.at).toBeGreaterThanOrEqual(reconnect);
    expect(seq).toBe(2);
    expect(revoked).not.toContain('private-token-rotated');
    const workPath = `/api/plugins/${id}/accounts/${plugin.server.accounts[0].id}`;
    expect((await owner.request('DELETE', workPath)).status).toBe(409);
    expect(revoked).not.toContain('private-token-3');
    refuseRevocation = '';
    const waiting = await yana.db.db.select().from(managedRevocations);
    expect(waiting).toHaveLength(1);
    expect(JSON.stringify(waiting)).not.toContain('private-token');
    expect(waiting[0]?.failures).toBe(1);
    const restarted = new ManagedRevocations(yana.db.db, yana.app.get(SECRET_BOX), service);
    await restarted.tick();
    expect(revoked).not.toContain('private-token-rotated');
    await yana.db.db.update(managedRevocations).set({ retryAt: new Date(0) });
    await restarted.tick();
    expect(await yana.db.db.select().from(managedRevocations)).toHaveLength(0);
    expect(revoked).toContain('private-token-rotated');
    expect(revoked).toContain('refresh-rotated');
    const after = (await owner.get('/api/plugins')).json[0];
    expect(after.server.accounts).toMatchObject([
      { id: plugin.server.accounts[0].id, label: 'Work' },
      { label: 'Home' },
    ]);
    expect((await plugins.serverTools(assistant))[0]?.accounts.map((a) => a.label)).toEqual(['Work']);
    expect(await plugins.accountFor(userId, assistant, id, after.server.accounts[1].id)).toBeNull();
    const folder = async (index: number, value: string) => {
      const path = `${api}/${id}/configuration/account/${after.server.accounts[index].id}`;
      expect((await owner.put(path, { image, version: null, values: { folder: value } })).status).toBe(200);
    };
    await folder(0, 'Reports');
    await folder(1, 'Personal');
    const selected = chooseServerTools(await plugins.serverTools(assistant)).find((c) => c.tool === 'pages');
    const workAccount = selected?.accounts?.[0];
    if (!selected || !workAccount?.release) throw Error('missing account release');
    const reached = await plugins.accountFor(userId, assistant, id, workAccount.id, selected, workAccount);
    if (!reached) throw Error('missing configured account');
    const configured = await connectMcp(reached.address, reached.access);
    try {
      await configured.callTool({ name: 'pages', arguments: {} });
    } finally {
      await configured.close();
    }
    expect(delivered).toEqual([{ method: 'tools/call', args: {}, preferences: { folder: 'Reports' } }]);
    const discover = (account: number) => plugins.eventsFor(userId, assistant, id, after.server.accounts[account].id);
    expect(await discover(0)).toEqual([]);
    offerEvents = true;
    const streams = tunnel.mock.calls.length;
    expect(await discover(1)).toBeNull();
    expect(tunnel.mock.calls).toHaveLength(streams);
    const offered = await discover(0);
    expect(offered).toMatchObject([
      {
        name: 'page.created',
        delivery: ['poll', 'push'],
        inputSchema: { properties: { folder: { type: 'string' } } },
        payloadSchema: { properties: { title: { type: 'string' } } },
      },
    ]);
    expect(check).not.toHaveBeenCalled();
    const definition = offered?.[0];
    if (!definition) throw new Error('Missing event');
    const poll = (account: number) =>
      plugins.pollFor(
        userId,
        assistant,
        id,
        after.server.accounts[account].id,
        { name: definition.name, hash: eventHash(definition), input: { folder: 'work' } },
        null,
      );
    expect(await poll(1)).toBeNull();
    expect(check).not.toHaveBeenCalled();
    expect(await poll(0)).toMatchObject({ cursor: '0', events: [] });
    expect(delivered).toHaveLength(1);
    expect(check).toHaveBeenCalledTimes(1);
    const baseline = (account: number) =>
      plugins.streamFor(
        userId,
        assistant,
        id,
        after.server.accounts[account].id,
        { name: definition.name, hash: eventHash(definition), input: { folder: 'work' } },
        null,
        async () => {
          throw new Error('Baseline tried to deliver an event');
        },
      );
    expect(await baseline(1)).toBeNull();
    expect(await baseline(0)).toBe('0');
    const stopped = await owner.post(`${api}/${id}`, { action: 'pause', revision });
    expect(stopped.json.desired).toBe('paused');
    expect(await plugins.requiredSkills(userId, assistant, id)).toEqual([]);
    await expect(discover(0)).rejects.toMatchObject({ kind: 'unreachable' });
    await expect(baseline(0)).rejects.toMatchObject({ kind: 'unreachable' });
    const resumed = await owner.post(`${api}/${id}`, { action: 'enable', revision: stopped.json.revision });
    revision = resumed.json.revision;
    await service.tick();
    expect(await discover(0)).toMatchObject([{ name: 'page.created' }]);
    expect(await baseline(0)).toBe('0');
    // An update brings its tools by itself: a changed one asks again, a block and the others' rules stay.
    const tools = yana.app.get(ManagedTools);
    const saved = async () =>
      (
        await yana.db.db
          .select({ name: pluginTools.name, description: pluginTools.description, rule: pluginToolRules.rule })
          .from(pluginTools)
          .leftJoin(pluginToolRules, eq(pluginToolRules.toolId, pluginTools.id))
          .where(eq(pluginTools.pluginId, id))
      )
        .map(({ name, description, rule }) => `${name}: ${description}, ${rule}`)
        .sort();
    const allow = async () => {
      for (const tool of await yana.db.db.select().from(pluginTools).where(eq(pluginTools.pluginId, id)))
        await yana.db.db
          .insert(pluginToolRules)
          .values({ toolId: tool.id, accountId, rule: 'allow' })
          .onConflictDoNothing();
    };
    await tools.refresh();
    await allow();
    const kept = ['index: Read the index, allow', 'pages: List pages, allow'];
    expect(await saved()).toEqual(kept);
    const release = async (pinned: string) => {
      await yana.db.db.update(managedPlugins).set({ image: pinned }).where(eq(managedPlugins.id, id));
      command.mockResolvedValue({ state: 'running', image: pinned, port: '8080' });
    };
    updated = true;
    await tools.refresh();
    expect(await saved()).toEqual(kept);
    await release(next);
    tunnel.mockRejectedValue(new Error('not ready'));
    await tools.refresh();
    expect(await saved()).toEqual(kept);
    tunnel.mockImplementation(listener);
    await tools.refresh();
    expect(await saved()).toEqual([
      'find: Find a page, null',
      'index: Read the index, allow',
      'pages: List all pages, null',
    ]);
    await yana.db.db.update(pluginToolRules).set({ rule: 'block' });
    const [pages] = await yana.db.db.select().from(pluginTools).where(eq(pluginTools.name, 'pages'));
    await yana.db.db.insert(pluginToolRules).values({ toolId: pages?.id ?? '', accountId, rule: 'block' });
    updated = false;
    await release(image);
    // The older account must sign in again: the other one is used.
    const waits = (needsSignIn: boolean) =>
      yana.db.db.update(pluginAccounts).set({ needsSignIn }).where(eq(pluginAccounts.id, accountId));
    await waits(true);
    await tools.refresh();
    await waits(false);
    expect(await saved()).toEqual(['index: Read the index, block', 'pages: List pages, block']);
    const work = await plugins.accountFor(userId, assistant, id, after.server.accounts[0].id);
    if (!work) throw new Error('Missing account');
    const client = await connectMcp(work.address, work.access);
    try {
      expect((await client.listTools()).tools[0]?.name).toBe('pages');
    } finally {
      await client.close();
    }
    expect((await owner.request('DELETE', `/api/plugins/${id}/accounts/${after.server.accounts[1].id}`)).status).toBe(
      200,
    );
    expect(revoked).toContain('private-token-2');
    rejectToken = true;
    await expect(connectMcp(work.address, work.access)).rejects.toThrow();
    expect((await owner.get('/api/plugins')).json[0].server.accounts[0].needsSignIn).toBe(true);
    rejectToken = false;
    const cancelled = await pair({ label: 'Other' });
    expect((await owner.request('DELETE', cancelled)).status).toBe(204);
    expect((await owner.post(cancelled, {})).status).toBe(404);
    const broken = (await owner.post(start, { revision, acceptedWarning: 2, label: 'No display' })).json;
    const failed = `${api}/pair/${broken.id}`;
    // A redirect instead of a private display cannot be used as an account approval.
    expect((await owner.get(failed)).status).toBe(404);
    expect((await owner.post(failed, {})).status).toBe(404);
    // Tool discovery failed after exchange. The connector reused the live
    // refresh token, so only the abandoned access token should be retired.
    const abandoned = await pair({ accountId: plugin.server.accounts[0].id });
    rejectToken = true;
    refuseRevocation = 'private-token-4';
    expect((await owner.post(abandoned, {})).status).toBeGreaterThanOrEqual(400);
    expect(revoked).not.toContain('refresh-3');
    expect(await yana.db.db.select().from(managedRevocations)).toHaveLength(1);
    rejectToken = false;
    refuseRevocation = '';
    await yana.db.db.update(managedRevocations).set({ retryAt: new Date(0) });
    const stale = await pair({ label: 'Another' });
    const paused = await owner.post(`${api}/${id}`, { action: 'pause', revision });
    await restarted.tick();
    expect(revoked).not.toContain('private-token-4');
    expect(await yana.db.db.select().from(managedRevocations)).toHaveLength(1);
    expect((await owner.post(stale, {})).status).toBe(409);
    expect(issued).toBe(4);
    expect(await plugins.serverTools(assistant)).toEqual([]);
    await expect(discover(0)).rejects.toMatchObject({ kind: 'signIn' });
    await owner.post(`${api}/${id}`, { action: 'enable', revision: paused.json.revision });
    await service.tick();
    await yana.db.db.update(managedRevocations).set({ retryAt: new Date(0) });
    await restarted.tick();
    expect(revoked).toContain('private-token-4');
    expect(revoked).not.toContain('refresh-3');
    expect((await owner.request('DELETE', workPath)).status).toBe(200);
    expect(revoked).toContain('refresh-3');
    expect(revoked).toContain('private-token-3');
  } finally {
    tunnel.mockRestore();
    http.close();
  }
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
  await yana.db.db
    .insert(pluginConfiguration)
    .values({ installation: id, image, version: 'retain', values: { units: 'metric' } });
  const path = `${api}/${id}`;
  const removed = await owner.post(path, { action: 'remove', revision, deleteData: false });
  command.mockResolvedValue({ state: 'absent' });
  await service.tick();
  expect((await owner.get(api)).json.installations).toMatchObject([{ id, state: 'retained' }]);
  expect(
    await yana.db.db.select().from(pluginConfiguration).where(eq(pluginConfiguration.installation, id)),
  ).toHaveLength(0);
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
  await yana.db.db
    .insert(pluginConfiguration)
    .values({ installation: failed.id, image, version: 'reset', values: { units: 'metric' } });
  await yana.db.db.insert(managedRevocations).values({ installation: failed.id, credential: 'sealed' });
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
  expect(await yana.db.db.select().from(managedRevocations)).toHaveLength(1);
  expect((await owner.post(path, reset)).json.state).toBe('pending');
  expect(
    await yana.db.db.select().from(pluginConfiguration).where(eq(pluginConfiguration.installation, failed.id)),
  ).toHaveLength(0);
  expect(await yana.db.db.select().from(managedRevocations)).toHaveLength(0);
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
