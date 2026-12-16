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
    method: 'GET' | 'POST' | 'PUT',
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
    expect((await admin.get('/api/home')).json).toMatchObject({
      serverName: 'Home',
      user: { email: ADMIN.email, role: 'admin' },
      spaces: [{ name: 'Personal', mainAssistant: { name: 'Sami', personality: null, kite: expect.any(String) } }],
    });

    // A custom address is trusted for sign-in.
    const outside = await browser().post(
      '/api/auth/sign-in/email',
      { email: ADMIN.email, password: ADMIN.password },
      { origin: 'https://yana.example.com' },
    );
    expect(outside.status).toBe(200);
  });
});
