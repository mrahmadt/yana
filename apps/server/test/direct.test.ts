import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import type { IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { type AddressInfo, connect, createServer } from 'node:net';
import { type TLSSocket, connect as tlsConnect } from 'node:tls';
import type { DirectAccess } from '@app/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Auth } from '../src/auth';
import { DirectService } from '../src/remote/direct.service';
import { RemoteAccessService } from '../src/remote/remote.service';
import { SettingsStore } from '../src/settings/settings-store';
import { createSetupLink } from '../src/setup/links';
import { AUTH } from '../src/tokens';
import { PUBLIC_URL, startYana, type Yana } from './harness';

let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let port = 0;

const ID = crypto.randomUUID();
const CLOUD_URL = `http://connect-${ID}.localhost:1`;
const CLOUD = { installationId: ID, publicUrl: CLOUD_URL, tunnelUrl: 'http://connect.localhost:1' };
const ADMIN = { name: 'Admin', email: 'admin@example.com', password: 'correct horse 1' };

type Answer = { status: number; headers: IncomingHttpHeaders; body: string; key: string };

// One request over TLS to the direct port, with the fingerprint of the key that answered. `until` ends an answer that
// has no end of its own.
function direct(
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string | Buffer; until?: string } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const { method = 'GET', headers = {}, body, until } = options;
    const request = httpsRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        agent: false,
        rejectUnauthorized: false,
        headers: { origin: CLOUD_URL, ...(body && { 'content-type': 'application/json' }), ...headers },
      },
      (response) => {
        const certificate = (response.socket as TLSSocket).getPeerX509Certificate();
        const spki = certificate?.publicKey.export({ type: 'spki', format: 'der' }) ?? '';
        const key = createHash('sha256').update(spki).digest('hex');
        let text = '';
        const done = () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text, key });
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          text += chunk;
          if (until && text.includes(until)) {
            done();
            request.destroy();
          }
        });
        response.on('end', done);
        response.on('error', reject);
      },
    );
    request.on('error', reject);
    request.end(body);
  });
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function access(browser = admin) {
  const { json } = await browser.get('/api/direct');
  if (!json.url) throw new Error('Expected the direct way to be on');
  return json as Extract<DirectAccess, { url: string }>;
}

const isOpen = () =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = server.address() as AddressInfo;
      server.close(() => resolve(free));
    });
  });

const settings = () => yana.app.get(SettingsStore);
const remote = () => yana.app.get(RemoteAccessService);

// The harness listens on a port of the system's choice, and the direct way leads to the server's own.
const follow = () => {
  yana.config.PORT = Number(new URL(yana.url).port);
};

beforeAll(async () => {
  port = await freePort();
  yana = await startYana({ DIRECT_PORT: port, DIRECT_PUBLIC_PORT: 4443 });
  follow();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
  admin = yana.browser();
  expect((await admin.post('/api/auth/sign-up/email', ADMIN, { 'x-setup-token': token })).status).toBe(200);
});

afterAll(async () => {
  await yana?.close();
});

// Yana Cloud mode, with nothing stored for the switch.
beforeEach(async () => {
  await settings().update({ remote: { mode: 'cloud', cloud: CLOUD } });
  await settings().setSecret('cloud.credential', 'linked-server');
  await remote().useCloud();
});

describe('the direct way at home', () => {
  it('is on by default with Yana Cloud, and answers over TLS with the key that the server named', async () => {
    const given = await access();
    expect(given).toMatchObject({ url: 'https://yana.test:4443', key: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const hours = (Date.parse(given.expiresAt) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(11.9);
    expect(hours).toBeLessThanOrEqual(12);

    const ping = await direct('/api/direct/ping', { headers: bearer(given.token) });
    expect(ping).toMatchObject({ status: 200, key: given.key, body: '{"ok":true}' });
    expect(ping.headers).toMatchObject({
      'access-control-allow-origin': CLOUD_URL,
      'access-control-expose-headers': 'chat-revision, retry-after',
      vary: 'origin',
    });
    expect(ping.headers['access-control-allow-credentials']).toBeUndefined();

    // A request that came the direct way gets no new token.
    const again = await direct('/api/direct', { headers: bearer(given.token) });
    expect(again).toMatchObject({ status: 200, body: '{"url":null}' });
    expect((await yana.browser().get('/api/direct')).status).toBe(401);
  });

  it('refuses a request without a known token, and takes no cookie', async () => {
    const none = await direct('/api/direct/ping');
    expect(none.status).toBe(401);
    // The page can read why.
    expect(none.headers['access-control-allow-origin']).toBe(CLOUD_URL);
    expect((await direct('/api/direct/ping', { headers: bearer('wrong') })).status).toBe(401);
    expect((await direct('/api/direct/ping', { headers: { cookie: admin.cookie() } })).status).toBe(401);
    // The cookie does work on the normal port.
    const normal = await fetch(`${yana.url}/api/direct/ping`, { headers: { cookie: admin.cookie() } });
    expect(normal.status).toBe(200);
  });

  it('refuses other origins, sign-in and everything outside the API', async () => {
    const { token } = await access();
    const headers = bearer(token);
    const other = await direct('/api/direct/ping', { headers: { ...headers, origin: 'https://other.example.com' } });
    expect(other.status).toBe(403);
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
    for (const path of ['/api/auth/get-session', '/api/%61uth/get-session', '/api/auth/sign-out', '/', '/index.html'])
      expect((await direct(path, { headers })).status, path).toBe(404);
    expect((await direct('/api/auth/sign-out', { method: 'OPTIONS' })).status).toBe(404);
  });

  it('answers what a browser asks before a request', async () => {
    const asked = 'authorization,chat-revision,content-type';
    const answer = await direct('/api/chats/1/messages', {
      method: 'OPTIONS',
      headers: { 'access-control-request-method': 'POST', 'access-control-request-headers': asked },
    });
    expect(answer.status).toBe(204);
    expect(answer.headers).toMatchObject({
      'access-control-allow-origin': CLOUD_URL,
      'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE',
      'access-control-allow-headers': asked,
      'access-control-allow-private-network': 'true',
      'access-control-max-age': '600',
    });
  });

  it('carries the live events, and leaves no connection behind', async () => {
    const { token } = await access();
    const events = await direct('/api/events', {
      headers: { ...bearer(token), 'chat-revision': '1' },
      until: '"type":"ping"',
    });
    expect(events.status).toBe(200);
    expect(events.headers).toMatchObject({
      'content-type': 'text/event-stream',
      'access-control-allow-origin': CLOUD_URL,
      'chat-revision': 'ping',
    });
    const { connections } = yana.app.get(DirectService) as unknown as { connections: Map<number, unknown> };
    await vi.waitFor(() => expect(connections.size).toBe(0), { timeout: 10_000 });
  });

  it('carries a large file whole', async () => {
    const photo = `data:image/png;base64,${Buffer.from('a photo').toString('base64')}`;
    const assistant = { name: 'Sam', personality: 'warm', kite: 'delta-sky', instructions: '', about: 'Plans', photo };
    expect((await admin.put('/api/setup/assistant', assistant)).status).toBe(204);
    const { id } = (await admin.get('/api/setup/assistant')).json.assistant;
    const { token } = await access();
    const bytes = Buffer.from(randomBytes(4 * 1024 * 1024).toString('hex'));
    const sent = await direct(`/api/assistants/${id}/files`, {
      method: 'POST',
      headers: { ...bearer(token), 'content-type': 'application/octet-stream', 'x-file-name': 'data.txt' },
      body: bytes,
    });
    expect(sent.status, sent.body).toBe(201);
    const kept = await admin.raw('GET', `/api/files/${JSON.parse(sent.body).id}/content`);
    expect(kept.status).toBe(200);
    expect(kept.body.equals(bytes)).toBe(true);
  });

  it('refuses an upgrade, which would pass its rules by', async () => {
    const { token } = await access();
    const headers = { ...bearer(token), connection: 'Upgrade', upgrade: 'websocket' };
    await expect(direct('/api/screen?link=x', { headers })).rejects.toThrow();
  });

  it('counts as encrypted, for what is taken only over https', async () => {
    const { token } = await access();
    const id = crypto.randomUUID();
    const answer = await direct(`/api/plugins/sign-in/${id}/paste`, {
      method: 'POST',
      headers: { ...bearer(token), host: 'yana.test:4443' },
      body: JSON.stringify({ address: 'https://yana.test/?state=other' }),
    });
    expect(answer.status).toBe(400);
    expect(JSON.parse(answer.body).textKey).toBe('plugins.pasteWhole');
  });

  it('keeps its rules for requests that are still unread when the connection closes', async () => {
    const handler = vi.spyOn(yana.app.get<Auth>(AUTH), 'handler');
    const service = yana.app.get(DirectService);
    const owns = vi.spyOn(service, 'owns');
    const { connections } = service as unknown as { connections: Map<number, unknown> };
    try {
      const client = tlsConnect({ host: '127.0.0.1', port, rejectUnauthorized: false });
      client.on('error', () => {});
      await once(client, 'secureConnect');
      const lines = ['GET /api/auth/get-session HTTP/1.1', 'host: yana.test', `cookie: ${admin.cookie()}`, '', ''];
      client.end(lines.join('\r\n').repeat(2000));
      await vi.waitFor(() => expect(owns).toHaveBeenCalled());
      // The connection closes, and the server reads on.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(connections.size).toBe(0);
      expect(handler).not.toHaveBeenCalled();
    } finally {
      handler.mockRestore();
      owns.mockRestore();
    }
  });

  it('ignores a token on the normal port', async () => {
    const { token } = await access();
    const answer = await fetch(`${yana.url}/api/direct/ping`, { headers: { ...bearer(token), origin: PUBLIC_URL } });
    expect(answer.status).toBe(401);
    expect(answer.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('ends a token with its session', async () => {
    const person = yana.browser();
    await person.post('/api/auth/sign-in/email', { email: ADMIN.email, password: ADMIN.password });
    const { token } = await access(person);
    expect((await direct('/api/direct/ping', { headers: bearer(token) })).status).toBe(200);
    expect((await person.post('/api/auth/sign-out')).status).toBe(200);
    expect((await direct('/api/direct/ping', { headers: bearer(token) })).status).toBe(401);
  });

  it('gives a session the token that it has, and another session another one', async () => {
    const given = await access();
    expect(await access()).toEqual(given);
    const person = yana.browser();
    await person.post('/api/auth/sign-in/email', { email: ADMIN.email, password: ADMIN.password });
    expect((await access(person)).token).not.toBe(given.token);

    // Past half its life, the next one, while the first still works.
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 3_600_000 + 1000);
    try {
      const next = yana.app.get(DirectService).access(admin.cookie());
      expect(next).toMatchObject({ token: expect.any(String) });
      expect(next).not.toMatchObject({ token: given.token });
    } finally {
      now.mockRestore();
    }
    expect((await direct('/api/direct/ping', { headers: bearer(given.token) })).status).toBe(200);
  });

  it('keeps the newest 200 tokens', async () => {
    const person = yana.browser();
    await person.post('/api/auth/sign-in/email', { email: ADMIN.email, password: ADMIN.password });
    const { token: first } = await access(person);
    const service = yana.app.get(DirectService);
    for (let count = 0; count < 199; count++) service.access(`session=${count}`);
    expect((await direct('/api/direct/ping', { headers: bearer(first) })).status).toBe(200);
    service.access('session=199');
    expect((await direct('/api/direct/ping', { headers: bearer(first) })).status).toBe(401);
  });

  it('closes the port when an admin turns it off, also the direct way, and opens it with the same key', async () => {
    const { token, key } = await access();
    expect((await yana.browser().put('/api/remote/direct', { direct: false })).status).toBe(401);
    expect((await admin.put('/api/remote/direct', { direct: 'no' })).status).toBe(400);

    // The request that turns it off still gets its answer.
    const off = await direct('/api/remote/direct', {
      method: 'PUT',
      headers: bearer(token),
      body: JSON.stringify({ direct: false }),
    });
    expect(off.status).toBe(200);
    expect(JSON.parse(off.body)).toMatchObject({ mode: 'cloud', direct: false });
    expect(await isOpen()).toBe(false);
    expect((await admin.get('/api/direct')).json).toEqual({ url: null });

    expect((await admin.put('/api/remote/direct', { direct: true })).json).toMatchObject({ direct: true });
    expect(await isOpen()).toBe(true);
    expect((await access()).key).toBe(key);
    expect((await direct('/api/direct/ping', { headers: bearer(token) })).status).toBe(401);
  });

  it('is off without Yana Cloud, and on again with it', async () => {
    expect((await admin.put('/api/remote', { mode: 'local' })).json).toMatchObject({ mode: 'local', direct: true });
    expect(await isOpen()).toBe(false);
    expect((await admin.get('/api/direct')).json).toEqual({ url: null });
    await admin.post('/api/remote/cloud');
    expect(await isOpen()).toBe(true);
  });

  it('stays off through a change of mode, a removal from Yana Cloud and a new link', async () => {
    const stored = async () => (await settings().get()).remote;
    await admin.put('/api/remote/direct', { direct: false });
    await admin.put('/api/remote', { mode: 'local' });
    await admin.put('/api/remote', { mode: 'custom', customUrl: 'https://yana.example.com' });
    expect((await admin.post('/api/remote/cloud')).json).toMatchObject({ mode: 'cloud', direct: false });

    const real = globalThis.fetch;
    const api = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const { hostname, pathname } = new URL(String(input));
      if (hostname !== 'cloud.invalid') return real(input, init);
      if (pathname === '/api/installation-links')
        return Response.json({
          deviceCode: 'device',
          userCode: 'user',
          verificationUrl: 'http://cloud.invalid/connect',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          pollAfterMs: 5000,
        });
      if (pathname === '/api/installation-links/poll')
        return Response.json({
          status: 'approved',
          installation: {
            id: ID,
            publicUrl: CLOUD_URL,
            name: 'Home',
            enabled: true,
            createdAt: '2026-12-01T00:00:00Z',
          },
          credential: 'test-installation',
          tunnelUrl: CLOUD.tunnelUrl,
        });
      return Response.json({});
    });
    try {
      expect((await admin.post('/api/remote/cloud/disconnect')).json).toMatchObject({ mode: 'local', cloud: null });
      expect(await stored()).toMatchObject({ mode: 'local', cloud: null, direct: false });
      await admin.post('/api/remote/cloud/link');
      await admin.post('/api/remote/cloud/poll');
      expect(await stored()).toMatchObject({ mode: 'cloud', cloud: CLOUD, direct: false });
      expect(await isOpen()).toBe(false);
    } finally {
      api.mockRestore();
    }
  });

  // Last: they start the server again.
  it('opens at the start of the server and closes at its end', async () => {
    const { key } = await access();
    await yana.restart(async () => expect(await isOpen()).toBe(false));
    follow();
    expect(await isOpen()).toBe(true);
    expect((await access()).key).toBe(key);
  });

  it('leaves the server running when another program has the port', async () => {
    const other = createServer();
    try {
      await yana.restart(() => new Promise((resolve) => other.listen(port, '0.0.0.0', resolve)));
      follow();
      expect((await admin.get('/api/direct')).json).toEqual({ url: null });
      expect((await admin.get('/api/direct/ping')).json).toEqual({ ok: true });
      expect((await remote().publicAddress()).reach).toBe('cloud');
    } finally {
      other.close();
    }
  });
});
