import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { Config } from '../src/config';
import { createDb, migrateDb } from '../src/db';
import { createSetupLink } from '../src/setup/links';

const PUBLIC_URL = 'http://yana.test';

let container: StartedPostgreSqlContainer;
let app: NestFastifyApplication;
let db: ReturnType<typeof createDb>;

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:0.8.7-pg18-trixie').start();
  db = createDb(container.getConnectionUri());
  await migrateDb(db.db);
  const config: Config = {
    DATABASE_URL: container.getConnectionUri(),
    AUTH_SECRET: 'a-development-secret-that-is-long-enough-for-tests',
    SECRETS_KEY: Buffer.alloc(32, 7).toString('base64'),
    PUBLIC_URL,
    EXTRA_ORIGINS: [],
    PORT: 3999,
    SERVER_NAME: 'Test Yana',
    YANA_CLOUD_URL: 'http://cloud.invalid',
    MOBILE_DOWNLOAD_URL: 'https://yana-assistants.com/download',
    WEB_DIR: '/nonexistent',
    MODEL_CATALOG: 'off',
  };
  app = await createApp(config, db.db);
  await app.getHttpAdapter().getInstance().ready();
});

afterAll(async () => {
  await app?.close();
  await db?.pool.end();
  await container?.stop();
});

// A browser: keeps cookies and sends the Origin header that Better Auth checks.
function browser() {
  const cookies = new Map<string, string>();
  const request = async (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const response = await app
      .getHttpAdapter()
      .getInstance()
      .inject({
        method,
        url,
        headers: {
          origin: PUBLIC_URL,
          cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
        payload: body === undefined ? undefined : JSON.stringify(body),
      });
    for (const cookie of [response.headers['set-cookie'] ?? []].flat()) {
      const [pair] = cookie.split(';');
      const [name, value] = (pair ?? '').split('=');
      if (name) cookies.set(name, value ?? '');
    }
    return { status: response.statusCode, json: response.body ? JSON.parse(response.body) : undefined };
  };
  return {
    get: (url: string, headers?: Record<string, string>) => request('GET', url, undefined, headers),
    post: (url: string, body?: unknown, headers?: Record<string, string>) => request('POST', url, body ?? {}, headers),
    put: (url: string, body: unknown) => request('PUT', url, body),
    patch: (url: string, body: unknown) => request('PATCH', url, body),
    request: (method: 'DELETE', url: string) => request(method, url),
  };
}

const ADMIN = { name: 'Admin', email: 'admin@example.com', password: 'correct horse 1' };

describe('setup', () => {
  it('lets only the holder of the setup link create the admin, then walks setup to the end', async () => {
    const link = await createSetupLink(db.db, PUBLIC_URL);
    const token = new URL(link ?? '').searchParams.get('token') ?? '';
    const stranger = browser();
    expect((await stranger.get('/api/setup/status')).json).toEqual({ state: 'needs-admin', serverName: 'Test Yana' });
    expect((await stranger.get('/api/setup/checks')).status).toBe(403);
    expect((await stranger.post('/api/auth/sign-up/email', ADMIN)).status).toBe(403);
    expect((await stranger.post('/api/auth/sign-up/email', ADMIN, { 'x-setup-token': 'wrong' })).status).toBe(403);

    const admin = browser();
    const checks = await admin.get('/api/setup/checks', { 'x-setup-token': token });
    expect(checks.json.find((check: { id: string }) => check.id === 'database').status).toBe('passed');
    const signUp = await admin.post('/api/auth/sign-up/email', ADMIN, { 'x-setup-token': token });
    expect(signUp.status).toBe(200);
    expect(signUp.json.user.role).toBe('admin');

    // The link worked once.
    expect(
      (await stranger.post('/api/auth/sign-up/email', { ...ADMIN, email: 'b@example.com' }, { 'x-setup-token': token }))
        .status,
    ).toBe(403);
    expect(await createSetupLink(db.db, PUBLIC_URL)).toBeNull();
    expect((await stranger.get('/api/setup/progress')).status).toBe(401);

    expect((await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Not/AZone' })).status).toBe(400);
    expect((await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' })).status).toBe(204);
    expect((await admin.post('/api/setup/later', { step: 'ai' })).status).toBe(204);
    expect((await admin.put('/api/settings/memory', { mode: 'basic' })).status).toBe(204);
    expect(
      (
        await admin.put('/api/settings/search', {
          engine: 'brave',
          backupEngine: null,
          searxngUrl: null,
          keys: {},
          useModelSearch: false,
        })
      ).status,
    ).toBe(400);
    expect(
      (await admin.put('/api/remote', { mode: 'custom', customUrl: 'https://yana.example.com/path' })).json,
    ).toMatchObject({
      mode: 'custom',
      customUrl: 'https://yana.example.com',
    });
    const assistant = { name: 'Sam', personality: 'warm', kite: 'delta-sky', instructions: '', about: 'Plans' };
    expect((await admin.put('/api/setup/assistant', assistant)).status).toBe(204);
    expect((await admin.put('/api/setup/assistant', { ...assistant, kite: 'diamond-red' })).status).toBe(400);
    // Saving again changes the same assistant. Without AI, an answer's About is its first sentence.
    const again = {
      ...assistant,
      name: 'Sami',
      personality: null,
      kite: null,
      instructions: 'Plan trips. Book hotels.',
      about: '',
    };
    expect((await admin.put('/api/setup/assistant', again)).status).toBe(204);
    expect((await admin.get('/api/setup/assistant')).json.assistant).toMatchObject({
      name: 'Sami',
      kite: null,
      instructions: 'Plan trips. Book hotels.',
      about: 'Plan trips.',
    });
    // Writing help needs a default model.
    expect((await admin.post('/api/assistants/draft', { mode: 'about', goal: 'Plan trips' })).status).toBe(400);

    const progress = await admin.get('/api/setup/progress');
    expect(progress.json).toMatchObject({
      serverName: 'Home',
      timeZone: 'Asia/Riyadh',
      finished: false,
      steps: { server: 'done', ai: 'later', memory: 'done', search: 'pending', remote: 'done', assistant: 'done' },
    });

    expect((await admin.post('/api/setup/finish')).status).toBe(204);
    expect((await stranger.get('/api/setup/status')).json.state).toBe('finished');
    const me = await admin.get('/api/me');
    expect(me.json).toMatchObject({
      serverName: 'Home',
      setupFinished: true,
      user: { email: ADMIN.email, role: 'admin' },
    });
    expect(me.json.spaces).toMatchObject([{ name: 'Personal' }]);
    const assistants = await admin.get(`/api/spaces/${me.json.spaces[0].id}/assistants`);
    expect(assistants.json).toMatchObject([
      { name: 'Sami', personality: null, isMain: true, kite: expect.any(String) },
    ]);

    // A custom address is trusted for sign-in.
    const outside = await browser().post(
      '/api/auth/sign-in/email',
      { email: ADMIN.email, password: ADMIN.password },
      { origin: 'https://yana.example.com' },
    );
    expect(outside.status).toBe(200);
  });
});

describe('people and spaces', () => {
  it('lets the admin add people, who see only their own spaces and assistants', async () => {
    const admin = browser();
    expect((await admin.post('/api/auth/sign-in/email', { email: ADMIN.email, password: ADMIN.password })).status).toBe(
      200,
    );
    const sara = { name: 'Sara', email: 'Sara@Example.com', password: 'sara password 1' };
    expect((await admin.post('/api/people', sara)).status).toBe(204);
    expect((await admin.post('/api/people', sara)).status).toBe(400);
    const people = (await admin.get('/api/people')).json as { id: string; email: string; role: string }[];
    const saraRow = people.find((person) => person.email === 'sara@example.com');
    expect(saraRow?.role).toBe('user');

    // The admin plugin's own routes are closed.
    expect((await admin.post('/api/auth/admin/impersonate-user', { userId: saraRow?.id })).status).toBe(404);

    const user = browser();
    expect(
      (await user.post('/api/auth/sign-in/email', { email: 'sara@example.com', password: sara.password })).status,
    ).toBe(200);
    expect((await user.get('/api/me')).json.spaces).toEqual([]);
    expect((await user.get('/api/people')).status).toBe(403);
    const work = await user.post('/api/spaces', { name: 'Work', assistantName: 'Nora' });
    expect(work.json.name).toBe('Work');
    const listed = (await user.get(`/api/spaces/${work.json.id}/assistants`)).json;
    expect(listed).toMatchObject([{ name: 'Nora', isMain: true }]);
    const second = await user.post(`/api/spaces/${work.json.id}/assistants`, {
      name: 'Budget',
      personality: 'calm',
      kite: null,
      instructions: 'Track bills.',
      about: 'Tracks bills.',
    });
    expect(second.json.isMain).toBe(false);
    // The main assistant cannot be deleted; another one can.
    expect((await user.request('DELETE', `/api/assistants/${listed[0].id}`)).status).toBe(400);
    expect((await user.post(`/api/assistants/${second.json.id}/main`)).status).toBe(204);
    expect((await user.request('DELETE', `/api/assistants/${listed[0].id}`)).status).toBe(204);
    // The last space stays.
    expect((await user.request('DELETE', `/api/spaces/${work.json.id}`)).status).toBe(400);

    // A space has its own About you, next to the account's.
    expect(
      (await user.put(`/api/spaces/${work.json.id}/about-you`, { aboutYou: 'I lead a team of six.' })).status,
    ).toBe(204);
    expect((await user.get(`/api/spaces/${work.json.id}/about-you`)).json.aboutYou).toBe('I lead a team of six.');
    expect((await user.get('/api/me/about-you')).json.aboutYou).toBe('');
    expect((await admin.get(`/api/spaces/${work.json.id}/about-you`)).status).toBe(404);

    // Nobody else reaches them, the admin neither.
    const adminSpace = (await admin.get('/api/me')).json.spaces[0].id;
    expect((await admin.get(`/api/spaces/${work.json.id}/assistants`)).status).toBe(404);
    expect((await admin.get(`/api/assistants/${second.json.id}`)).status).toBe(404);
    expect((await user.get(`/api/spaces/${adminSpace}/assistants`)).status).toBe(404);

    // A new password signs Sara out.
    expect((await admin.post(`/api/people/${saraRow?.id}/password`, { password: 'new password 22' })).status).toBe(204);
    expect((await user.get('/api/me')).status).toBe(401);
    expect((await admin.patch(`/api/people/${saraRow?.id}`, { name: 'Sara A', email: ADMIN.email })).status).toBe(400);

    // Requiring two-step sign-in needs the admin's own first; once required, a person without it can only reach
    // their account.
    expect((await admin.put('/api/settings/server', { name: 'Home', timeZone: 'UTC', mfaRequired: true })).status).toBe(
      400,
    );
    await db.pool.query('update server_settings set mfa_required = true');
    const again = browser();
    await again.post('/api/auth/sign-in/email', { email: 'sara@example.com', password: 'new password 22' });
    expect((await again.get('/api/me')).json.mfaRequired).toBe(true);
    expect((await again.post('/api/spaces', { name: 'X', assistantName: 'Y' })).status).toBe(403);
    await db.pool.query('update server_settings set mfa_required = false');

    // Effort keeps only the numbers that differ from Yana's.
    const effort = (await admin.get('/api/settings/effort')).json;
    expect(effort).toMatchObject({
      defaultLevel: 'balanced',
      highestLevel: 'thorough',
      levels: { quick: { turns: 8 } },
    });
    expect(
      (await admin.put('/api/settings/effort', { ...effort, defaultLevel: 'thorough', highestLevel: 'quick' })).status,
    ).toBe(400);
    const changed = { ...effort, levels: { ...effort.levels, quick: { ...effort.levels.quick, turns: 12 } } };
    expect((await admin.put('/api/settings/effort', changed)).status).toBe(204);
    const stored = await db.pool.query('select effort from server_settings');
    expect(stored.rows[0].effort.overrides).toEqual({ quick: { turns: 12 } });
    expect((await user.get('/api/settings/effort')).status).toBe(401);

    // Computer settings refuse a size the server cannot hold.
    const computers = (await admin.get('/api/settings/computers')).json;
    expect(computers).toMatchObject({ size: 'standard', sleepAfterMinutes: 10, browserProtection: true });
    const { machine: _machine, ...base } = computers;
    expect((await admin.put('/api/settings/computers', { ...base, size: 'small', sleepAfterMinutes: 30 })).status).toBe(
      204,
    );
    expect((await admin.put('/api/settings/computers', { ...base, sleepAfterMinutes: 90 })).status).toBe(400);
    const huge = { ...base, size: 'custom', custom: { cpus: 16, memoryGb: 64, diskGb: 200 } };
    expect([204, 400]).toContain((await admin.put('/api/settings/computers', huge)).status);

    // Deleting Sara deletes her spaces.
    expect((await admin.request('DELETE', `/api/people/${saraRow?.id}`)).status).toBe(204);
    const left = await db.pool.query('select count(*)::int as n from spaces where id = $1', [work.json.id]);
    expect(left.rows[0].n).toBe(0);
  });
});
