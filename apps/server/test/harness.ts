import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { AiService } from '../src/ai/ai.service';
import { createApp } from '../src/app';
import type { Config } from '../src/config';
import { createDb, migrateDb } from '../src/db';

export const PUBLIC_URL = 'http://yana.test';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

// A Yana server on a disposable PostgreSQL. `url` is where it listens, for requests that must stream.
// `options`: settings that a test changes, as the practice action or a short wait for approval.
// `asksWindow`: Yana asks the test's own AI server for a loaded model's window, as it does in use.
export async function startYana(options: Partial<Config> = {}, { asksWindow = false } = {}) {
  const container = await new PostgreSqlContainer('pgvector/pgvector:0.8.7-pg18-trixie')
    // Each commit waits for the disk otherwise, for seconds on a busy machine, and this data is thrown away.
    .withCommand(['postgres', '-c', 'fsync=off'])
    // The usual check has 1 second. On a busy machine Docker cuts it off, and PostgreSQL, which takes what is left of it
    // for a crash of its own, then ends every connection.
    .withHealthCheck({
      test: ['CMD', 'pg_isready', '--host', 'localhost', '--username', 'test', '--dbname', 'test'],
      interval: 250,
      timeout: 60_000,
      retries: 1000,
    })
    .start();
  const db = createDb(container.getConnectionUri());
  await migrateDb(db.db);
  const config: Config = {
    DATABASE_URL: container.getConnectionUri(),
    AUTH_SECRET: 'a-development-secret-that-is-long-enough-for-tests',
    SECRETS_KEY: Buffer.alloc(32, 7).toString('base64'),
    PUBLIC_URL,
    EXTRA_ORIGINS: [],
    PORT: 3999,
    DIRECT_PORT: 3998,
    DIRECT_PUBLIC_PORT: 3998,
    SERVER_NAME: 'Test Yana',
    YANA_CLOUD_URL: 'http://cloud.invalid',
    YANA_PUSH_URL: 'http://push.invalid',
    MOBILE_DOWNLOAD_URL: 'https://yana-assistants.com/download',
    WEB_DIR: '/nonexistent',
    MODEL_CATALOG: 'off',
    UPDATE_CHECK: 'off',
    YANA_INSTALL: 'release',
    YANA_COMMIT: '',
    MODEL_CATALOG_SOURCE: 'models.dev',
    WEB_ADDRESS_RULE: 'on',
    // A folder of its own for each server's files.
    FILES_DIR: mkdtempSync(join(tmpdir(), 'yana-files-')),
    // A backup folder of its own, and the database's own container writes the copy: this machine may have no pg_dump.
    BACKUP_DATA_DIR: mkdtempSync(join(tmpdir(), 'yana-backups-')),
    BACKUP_DIR: './backups',
    PG_DUMP: [
      'docker',
      'exec',
      container.getId(),
      'pg_dump',
      '-Fc',
      '-O',
      '-x',
      '-U',
      container.getUsername(),
      container.getDatabase(),
    ],
    WEB_ALLOW_LOOPBACK: true,
    APPROVAL_PRACTICE: 'off',
    // No secret: computers are off, unless a test gives its own computer service.
    COMPUTERS_URL: 'http://computers.invalid',
    COMPUTERS_SECRET: '',
    COMPUTERS_NETWORK: 'open',
    COMPUTERS_NETWORK_REASON: null,
    ...options,
  };
  // The tests' AI servers answer every request but the model list as a chat, so they are not asked for a model's window.
  const start = async () => {
    const made = await createApp(config, db.db);
    if (!asksWindow) made.get(AiService).askWindow = async () => {};
    return made;
  };
  let app: NestFastifyApplication = await start();
  await app.listen({ port: 0, host: '127.0.0.1' });
  let { port } = app.getHttpServer().address() as AddressInfo;

  // A browser: keeps cookies and sends the Origin header that Better Auth checks.
  function browser() {
    const cookies = new Map<string, string>();
    const cookie = () => [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const request = async (method: Method, url: string, body?: unknown, headers: Record<string, string> = {}) => {
      const response = await app
        .getHttpAdapter()
        .getInstance()
        .inject({
          method,
          url,
          headers: {
            origin: PUBLIC_URL,
            cookie: cookie(),
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            ...headers,
          },
          payload: body === undefined ? undefined : JSON.stringify(body),
        });
      for (const item of [response.headers['set-cookie'] ?? []].flat()) {
        const [pair] = item.split(';');
        const [name, value] = (pair ?? '').split('=');
        if (name) cookies.set(name, value ?? '');
      }
      return { status: response.statusCode, json: response.body ? JSON.parse(response.body) : undefined };
    };
    // A request whose body or answer is not JSON, as a file's upload and download.
    const raw = async (method: Method, url: string, body?: Buffer, headers: Record<string, string> = {}) => {
      const response = await app
        .getHttpAdapter()
        .getInstance()
        .inject({ method, url, headers: { origin: PUBLIC_URL, cookie: cookie(), ...headers }, payload: body });
      return { status: response.statusCode, headers: response.headers, body: response.rawPayload };
    };
    return {
      cookie,
      get: (url: string, headers?: Record<string, string>) => request('GET', url, undefined, headers),
      post: (url: string, body?: unknown, headers?: Record<string, string>) =>
        request('POST', url, body ?? {}, headers),
      put: (url: string, body: unknown) => request('PUT', url, body),
      patch: (url: string, body: unknown) => request('PATCH', url, body),
      request: (method: 'DELETE', url: string) => request(method, url),
      raw,
      // Uploads one file, as the web app does.
      upload: async (url: string, name: string, bytes: Buffer) => {
        const answer = await raw('POST', url, bytes, {
          'content-type': 'application/octet-stream',
          'x-file-name': encodeURIComponent(name),
        });
        return { status: answer.status, json: JSON.parse(answer.body.toString() || 'null') };
      },
    };
  }

  const yana = {
    app,
    db,
    container,
    // The server's settings, which a test may change while it runs.
    config,
    url: `http://127.0.0.1:${port}`,
    browser,
    // Stops the server as an update does (replies in progress are left to DBOS), and starts it again on the same
    // database: `between` runs while it is down.
    async restart(between?: () => Promise<void>) {
      await app.close();
      await between?.();
      app = await start();
      await app.listen({ port: 0, host: '127.0.0.1' });
      ({ port } = app.getHttpServer().address() as AddressInfo);
      yana.app = app;
      yana.url = `http://127.0.0.1:${port}`;
    },
    async close() {
      await app.close();
      await db.pool.end();
      await container.stop();
    },
  };
  return yana;
}

export type Yana = Awaited<ReturnType<typeof startYana>>;
