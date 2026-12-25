import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { UpdatesView } from '@app/contracts';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { BackupsService } from '../src/backups/backups.service';
import { createSetupLink } from '../src/setup/links';
import { UpdatesService } from '../src/updates/updates.service';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const API = '/api/settings/updates';
let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let person: ReturnType<Yana['browser']>;

type Release = { tag: string; draft?: boolean; prerelease?: boolean; computers?: string; rules?: string };
// Stands in for GitHub: its list of releases, and the file of each. Null: it does not answer.
let releases: Release[] | null = [];
let asked: string[] = [];
const github = async (input: string | URL | Request) => {
  const address = String(input);
  asked.push(address);
  if (!releases) return new Response('no', { status: 503 });
  const file = /\/files\/(.+)$/.exec(address)?.[1];
  if (!file)
    return Response.json(
      releases.map(({ tag, draft = false, prerelease = false }) => ({
        tag_name: tag,
        draft,
        prerelease,
        published_at: '2026-12-20T10:00:00Z',
        body: `Notes of ${tag}`,
        assets: [{ name: 'yana-release.json', browser_download_url: `https://github.test/files/${tag}` }],
      })),
    );
  const release = releases.find((each) => each.tag === file);
  return Response.json({
    format: 1,
    version: file.replace('server-v', ''),
    computers: { since: release?.computers ?? '1.0.0' },
    rules: { since: release?.rules ?? '1.0.0' },
  });
};

const inner = () =>
  yana.app.get(UpdatesService) as unknown as { fetchImpl: unknown; triedAt: number; installed: string };
async function check(): Promise<UpdatesView> {
  Object.assign(inner(), { fetchImpl: github, triedAt: 0, installed: '1.0.0' });
  const answer = await admin.post(`${API}/check`);
  expect(answer.status).toBe(200);
  return answer.json as UpdatesView;
}
const attention = async () => ((await admin.get(`${API}/attention`)).json as { attention: boolean }).attention;

beforeAll(async () => {
  yana = await startYana();
  yana.config.UPDATE_CHECK = 'on';
  admin = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Sam', email: 'sam@example.com', password: 'correct horse 1' },
    { 'x-setup-token': new URL(link ?? '').searchParams.get('token') ?? '' },
  );
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  await admin.post('/api/people', { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' });
  person = yana.browser();
  await person.post('/api/auth/sign-in/email', { email: 'mira@example.com', password: 'correct horse 2' });
});
afterAll(() => yana.close());
afterEach(() => {
  vi.useRealTimers();
  Object.assign(yana.config, { COMPUTERS_SECRET: '', COMPUTERS_NETWORK: 'open' });
  asked = [];
});

it('finds the newest release of the server, not of Desktop, a draft or a test version', async () => {
  releases = [
    { tag: 'v9.0.0' },
    { tag: 'server-v3.0.0', draft: true },
    { tag: 'server-v2.0.0', prerelease: true },
    { tag: 'server-v2.0.0-beta.1' },
    { tag: 'server-v1.9.0' },
    { tag: 'server-v1.10.0' },
  ];
  const view = await check();
  expect(view).toMatchObject({ version: '1.0.0', failed: false, off: false, install: 'computers', run: null });
  expect(view.newer).toMatchObject({ version: '1.10.0', notes: 'Notes of server-v1.10.0' });
  expect(await attention()).toBe(true);
});

it('says nothing about a version that is installed already', async () => {
  releases = [{ tag: 'server-v1.0.0' }];
  expect((await check()).newer).toBeNull();
  expect(await attention()).toBe(false);
  releases = [];
  expect(await check()).toMatchObject({ newer: null, failed: false });
});

it('says when the computers are made again and when the update needs sudo', async () => {
  releases = [{ tag: 'server-v1.2.0', computers: '1.1.0', rules: '1.1.0' }];
  expect((await check()).newer).toMatchObject({ computers: false, rules: false });
  Object.assign(yana.config, { COMPUTERS_SECRET: 'x'.repeat(32), COMPUTERS_NETWORK: 'restricted' });
  expect((await check()).newer).toMatchObject({ computers: true, rules: true });
  releases = [{ tag: 'server-v1.2.0' }];
  expect((await check()).newer).toMatchObject({ computers: false, rules: false });
});

it('keeps what it knows when GitHub does not answer', async () => {
  releases = [{ tag: 'server-v1.1.0' }];
  const { checkedAt } = await check();
  releases = null;
  expect(await check()).toMatchObject({ failed: true, checkedAt, newer: { version: '1.1.0' } });
});

it('checks at most once a minute', async () => {
  releases = [];
  await check();
  const before = asked.length;
  await admin.post(`${API}/check`);
  expect(asked.length).toBe(before);
});

it('hides the mark for a week, also from a newer version', async () => {
  releases = [{ tag: 'server-v1.1.0' }];
  await check();
  expect((await admin.post(`${API}/later`)).status).toBe(204);
  expect(await attention()).toBe(false);
  releases = [{ tag: 'server-v1.2.0' }];
  expect((await check()).newer?.version).toBe('1.2.0');
  expect(await attention()).toBe(false);
  const service = yana.app.get(UpdatesService);
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 8 * 24 * 60 * 60 * 1000 });
  expect(await service.attention()).toBe(true);
});

it('is off with UPDATE_CHECK=off', async () => {
  releases = [{ tag: 'server-v1.1.0' }];
  await check();
  asked = [];
  yana.config.UPDATE_CHECK = 'off';
  expect(await check()).toMatchObject({ off: true, newer: null });
  expect(asked).toEqual([]);
  yana.config.UPDATE_CHECK = 'on';
});

it('is for admins only', async () => {
  expect((await person.get(API)).status).toBe(403);
  expect((await person.get(`${API}/attention`)).status).toBe(403);
  expect((await person.post(`${API}/check`)).status).toBe(403);
  expect((await person.post(`${API}/later`)).status).toBe(403);
});

// Stands in for the computer service: the state of its updater, and what it was asked.
async function withService(
  work: (service: { update: unknown; status: number; calls: string[] }) => Promise<void>,
): Promise<void> {
  const service = { update: null as unknown, status: 200, calls: [] as string[] };
  const server = createServer((request, response) => {
    let text = '';
    request.on('data', (part) => {
      text += part;
    });
    request.on('end', () => {
      if (request.url !== '/update') return void response.writeHead(404).end();
      if (request.method === 'GET') return void response.end(JSON.stringify({ update: service.update }));
      service.calls.push(`${request.method} ${text}`);
      response
        .writeHead(service.status)
        .end(
          service.status < 300
            ? ''
            : JSON.stringify({ error: service.status === 409 ? 'busy' : 'internal', message: 'x' }),
        );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  Object.assign(yana.config, {
    COMPUTERS_SECRET: 'x'.repeat(32),
    COMPUTERS_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  });
  try {
    await work(service);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
const install = (version: string) => admin.post(`${API}/install`, { version });

it('installs the version that the page showed', async () => {
  releases = [{ tag: 'server-v1.1.0' }];
  await withService(async (service) => {
    expect(await check()).toMatchObject({ install: 'button', run: null });
    expect(await install('1.2.0')).toMatchObject({ status: 409, json: { textKey: 'updates.changed' } });
    expect(service.calls).toEqual([]);
    expect((await install('1.1.0')).status).toBe(204);
    expect(service.calls).toEqual(['POST {"version":"1.1.0"}']);
    service.update = { version: '1.1.0', running: true, result: null };
    expect((await admin.get(API)).json).toMatchObject({ run: { state: 'running', version: '1.1.0' } });
    expect(await install('1.1.0')).toMatchObject({ status: 409, json: { textKey: 'updates.runs' } });
    service.update = null;
    service.status = 409;
    expect(await install('1.1.0')).toMatchObject({ status: 409, json: { textKey: 'updates.unfinished' } });
  });
});

it('tells how the last update ended, and closes its message', async () => {
  await withService(async (service) => {
    service.update = { version: '1.1.0', running: false, result: 'back' };
    expect((await admin.get(API)).json).toMatchObject({ run: { state: 'ended', version: '1.1.0', result: 'back' } });
    service.update = { version: '1.1.0', running: false, result: null };
    expect((await admin.get(API)).json).toMatchObject({ run: { state: 'stopped', version: '1.1.0' } });
    expect((await admin.request('DELETE', `${API}/run`)).status).toBe(204);
    expect(service.calls).toEqual(['DELETE ']);
    service.status = 409;
    expect(await admin.request('DELETE', `${API}/run`)).toMatchObject({
      status: 409,
      json: { textKey: 'updates.unfinished' },
    });
    service.status = 500;
    expect(await admin.request('DELETE', `${API}/run`)).toMatchObject({
      status: 503,
      json: { textKey: 'updates.noAnswer' },
    });
  });
});

it('gives the command when the button cannot do it', async () => {
  releases = [{ tag: 'server-v1.1.0', rules: '1.1.0' }];
  await withService(async (service) => {
    yana.config.COMPUTERS_NETWORK = 'restricted';
    expect((await check()).install).toBe('rules');
    expect(await install('1.1.0')).toMatchObject({ status: 409, json: { textKey: 'updates.command' } });
    yana.config.YANA_INSTALL = 'source';
    expect(await check()).toMatchObject({ install: 'source', run: null });
    yana.config.YANA_INSTALL = 'release';
    expect(service.calls).toEqual([]);
  });
  // The service is gone now.
  yana.config.COMPUTERS_NETWORK = 'open';
  yana.config.COMPUTERS_SECRET = 'x'.repeat(32);
  expect(await check()).toMatchObject({ install: 'computers', run: { state: 'unknown' } });
});

it('does not start during a backup', async () => {
  releases = [{ tag: 'server-v1.1.0' }];
  await withService(async (service) => {
    await check();
    const backups = vi.spyOn(yana.app.get(BackupsService), 'isBusy').mockReturnValue(true);
    expect(await install('1.1.0')).toMatchObject({ status: 409, json: { textKey: 'updates.backup' } });
    expect(service.calls).toEqual([]);
    backups.mockRestore();
  });
});

it('lets only admins install', async () => {
  expect((await person.post(`${API}/install`, { version: '1.1.0' })).status).toBe(403);
  expect((await person.request('DELETE', `${API}/run`)).status).toBe(403);
});
