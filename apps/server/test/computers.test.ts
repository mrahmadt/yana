import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { ComputersService } from '../src/computers/computers.service';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const SECRET = 'a-computers-secret-that-is-long-enough';

// A computer service that keeps its computers in memory and records the calls it gets.
function startFakeComputers() {
  const computers = new Map<string, { spaceId: string; running: boolean; memoryGb: number }>();
  const calls: string[] = [];
  const state = {
    up: true,
    noRoom: false,
    noImage: false,
    failRemove: false,
    newImage: false,
    downloading: false,
    lastSpec: null as unknown,
    opened: null as unknown,
    // The files of every computer, by their path: their bytes, or how many zeros.
    files: new Map<string, string | number>(),
    breakOff: false,
  };
  const server: Server = createServer((request, response) => {
    let text = '';
    request.on('data', (part) => {
      text += part;
    });
    request.on('end', () => {
      const send = (status: number, body?: unknown) => {
        response.writeHead(status, body === undefined ? {} : { 'content-type': 'application/json' });
        response.end(body === undefined ? undefined : JSON.stringify(body));
      };
      if (request.headers.authorization !== `Bearer ${SECRET}`) return send(401);
      if (!state.up) return send(502, { error: 'docker', message: 'Docker is not running' });
      const body = text ? JSON.parse(text) : null;
      const [, kind, id, action] = (request.url ?? '').split('/');
      calls.push(`${request.method} ${request.url}${body?.keepHome ? ' keepHome' : ''}`);
      if (request.url === '/status')
        return send(200, { docker: true, image: true, machine: { cpus: 8, memoryGb: 16 } });
      if (request.url === '/computers')
        return send(
          200,
          [...computers].map(([assistantId, each]) => ({ assistantId, ...each })),
        );
      if (kind === 'computers' && id) {
        const found = computers.get(id);
        if (action === 'recent')
          return found?.running
            ? send(200, {
                files: [...state.files].map(([path, of]) => ({
                  path,
                  size: typeof of === 'number' ? of : Buffer.byteLength(of),
                  changed: 1,
                })),
                partial: false,
              })
            : send(409, { error: 'asleep', message: 'The computer is not running' });
        if (action?.startsWith('content?')) {
          const asked = new URL(request.url ?? '', 'http://x').searchParams;
          const of = state.files.get(asked.get('path') ?? '');
          if (of === undefined || (Number(of) > 100 * 1024 * 1024 && !asked.has('whole')))
            return send(422, { error: 'file', message: 'It does not exist.' });
          const size = typeof of === 'number' ? of : Buffer.byteLength(of);
          response.writeHead(200, { 'content-length': size });
          if (state.breakOff) {
            response.write('x');
            return void setTimeout(() => response.destroy(), 50);
          }
          const zeros = async function* () {
            for (let left = size; left > 0; left -= 1 << 20) yield Buffer.alloc(Math.min(left, 1 << 20));
          };
          return void Readable.from(typeof of === 'number' ? zeros() : [Buffer.from(of)]).pipe(response);
        }
        if (action === 'screen-passwords') return send(200, { control: 'control1', watch: 'watch123' });
        if (request.method === 'GET') return send(200, { exists: Boolean(found), running: Boolean(found?.running) });
        if (action === 'ensure') {
          if (state.noRoom)
            return send(409, { error: 'no-room', message: 'There is no room on the server for another computer now' });
          if (state.noImage) return send(503, { error: 'image', message: 'The computer image is missing.' });
          state.lastSpec = body;
          computers.set(id, { spaceId: body.spaceId, running: true, memoryGb: body.memoryGb });
          return send(200, { result: !found ? 'made' : state.newImage ? 'replaced' : 'started' });
        }
        if (action === 'file') return send(200, { ok: true, path: '/home/yana', entries: [], more: false });
        if (action === 'browser-close')
          return send(200, { closed: !state.downloading, downloading: Boolean(state.downloading) });
        if (action === 'app') {
          state.opened = body.app;
          return send(204);
        }
        if (action === 'stop') {
          if (found) found.running = false;
          return send(204);
        }
        if (request.method === 'DELETE') {
          if (state.failRemove) return send(409, { error: 'busy', message: 'In use' });
          computers.delete(id);
          return send(204);
        }
      }
      if (kind === 'spaces' && request.method === 'DELETE') return send(204);
      send(404);
    });
  });
  // The screen: a byte stream that greets as a VNC server does.
  server.on('upgrade', (request, socket) => {
    if (request.headers.authorization !== `Bearer ${SECRET}` || request.headers.upgrade !== 'yana-screen') {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: yana-screen\r\n\r\n');
    socket.write('RFB 003.008\n');
    socket.on('data', (part: Buffer) => socket.write(part));
  });
  return new Promise<{ computers: typeof computers; calls: string[]; state: typeof state; url: string; close(): void }>(
    (resolve) =>
      server.listen(0, '127.0.0.1', () =>
        resolve({
          computers,
          calls,
          state,
          url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
          close: () => {
            server.closeAllConnections();
            server.close();
          },
        }),
      ),
  );
}

let yana: Yana;
let fake: Awaited<ReturnType<typeof startFakeComputers>>;
let owner: ReturnType<Yana['browser']>;
let other: ReturnType<Yana['browser']>;

beforeAll(async () => {
  fake = await startFakeComputers();
  yana = await startYana({
    COMPUTERS_URL: fake.url,
    COMPUTERS_SECRET: SECRET,
    COMPUTERS_NETWORK: 'open',
    COMPUTERS_NETWORK_REASON: 'rootless',
  });
  owner = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
  await owner.post(
    '/api/auth/sign-up/email',
    { name: 'Sam', email: 'sam@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token },
  );
  await owner.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  const second = { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' };
  await owner.post('/api/people', second);
  other = yana.browser();
  await other.post('/api/auth/sign-in/email', { email: second.email, password: second.password });
});

afterAll(async () => {
  await yana?.close();
  fake?.close();
});

const tick = () => yana.app.get(ComputersService).tick();

async function space(name: string) {
  const { json } = await owner.post('/api/spaces', { name, assistantName: 'Nora' });
  const helper = (
    await owner.post(`/api/spaces/${json.id}/assistants`, {
      name: 'Omar',
      personality: null,
      kite: null,
      instructions: '',
      about: '',
    })
  ).json;
  return { id: json.id as string, main: json.mainAssistantId as string, helper: helper.id as string };
}

describe('computers', () => {
  it('starts, shows its state, stops, and keeps others out', async () => {
    const { main } = await space('Home');
    const path = `/api/assistants/${main}/computer`;
    expect((await owner.get('/api/settings/computers')).json.network).toEqual({ mode: 'open', reason: 'rootless' });
    expect((await owner.get(`/api/assistants/${main}`)).json.computer).toBe(true);
    expect((await owner.get(path)).json).toMatchObject({ enabled: true, state: 'none', problem: null, off: null });
    expect((await owner.get(path)).json.sizes).toEqual({
      default: 'standard',
      defaultSpec: { cpus: 2, memoryGb: 4 },
      sizes: [
        { size: 'small', cpus: 1, memoryGb: 2, fits: expect.any(Boolean) },
        { size: 'standard', cpus: 2, memoryGb: 4, fits: expect.any(Boolean) },
        { size: 'large', cpus: 4, memoryGb: 8, fits: expect.any(Boolean) },
      ],
    });
    expect((await owner.post(`${path}/start`)).status).toBe(204);
    expect(fake.state.lastSpec).toEqual({ spaceId: expect.any(String), cpus: 2, memoryGb: 4, timeZone: 'Asia/Riyadh' });
    expect((await owner.get(path)).json.state).toBe('ready');
    expect((await owner.post(`${path}/stop`)).status).toBe(204);
    expect((await owner.get(path)).json.state).toBe('asleep');
    expect((await other.get(path)).status).toBe(404);
    expect((await other.post(`${path}/start`)).status).toBe(404);
  });

  it('says there is no room without keeping it as a problem', async () => {
    const { main } = await space('Busy');
    const path = `/api/assistants/${main}/computer`;
    fake.state.noRoom = true;
    const refused = await owner.post(`${path}/start`);
    expect(refused.status).toBe(409);
    expect(refused.json.message).toBe('There is no room on the server for another computer now');
    expect((await owner.get(path)).json).toMatchObject({ state: 'none', problem: null });
    fake.state.noRoom = false;
    expect((await owner.post(`${path}/start`)).status).toBe(204);
    expect((await owner.get(path)).json).toMatchObject({ state: 'ready', problem: null });
  });

  it('keeps a lasting failure as the problem until a start works', async () => {
    const { main } = await space('Broken');
    const path = `/api/assistants/${main}/computer`;
    fake.state.noImage = true;
    expect((await owner.post(`${path}/start`)).status).toBe(503);
    expect((await owner.get(path)).json).toMatchObject({ state: 'problem', problem: 'The computer image is missing.' });
    const stored = await yana.db.pool.query('select problem_code from computers where assistant_id = $1', [main]);
    expect(stored.rows[0].problem_code).toBe('image');
    fake.state.noImage = false;
    expect((await owner.post(`${path}/start`)).status).toBe(204);
    expect((await owner.get(path)).json).toMatchObject({ state: 'ready', problem: null });
  });

  it('turned off: refuses a start and stops the computer', async () => {
    const { main } = await space('Off');
    const path = `/api/assistants/${main}/computer`;
    await owner.post(`${path}/start`);
    expect((await owner.patch(`/api/assistants/${main}`, { computer: false })).status).toBe(200);
    expect(fake.computers.get(main)?.running).toBe(false);
    expect((await owner.get(path)).json).toMatchObject({ enabled: false });
    expect((await owner.post(`${path}/start`)).status).toBe(400);
    await owner.patch(`/api/assistants/${main}`, { computer: true });
  });

  it('puts an idle computer to sleep, and keeps a recent one awake', async () => {
    const { main, helper } = await space('Idle');
    await owner.post(`/api/assistants/${main}/computer/start`);
    await owner.post(`/api/assistants/${helper}/computer/start`);
    await yana.db.pool.query(
      `update computers set last_used_at = now() - interval '11 minutes' where assistant_id = $1`,
      [main],
    );
    await tick();
    expect(fake.computers.get(main)?.running).toBe(false);
    expect(fake.computers.get(helper)?.running).toBe(true);
    expect((await owner.get(`/api/assistants/${main}/computer`)).json.state).toBe('asleep');
  });

  it('removes the computer of a deleted assistant, and retries until the service confirms', async () => {
    const { helper } = await space('Leaving');
    await owner.post(`/api/assistants/${helper}/computer/start`);
    fake.state.failRemove = true;
    expect((await owner.request('DELETE', `/api/assistants/${helper}`)).status).toBe(204);
    await tick();
    const waiting = await yana.db.pool.query('select tries, last_error from computer_removals where target_id = $1', [
      helper,
    ]);
    expect(waiting.rows[0]).toMatchObject({ tries: expect.any(Number), last_error: 'In use' });
    fake.state.failRemove = false;
    await tick();
    expect(fake.computers.has(helper)).toBe(false);
    expect(fake.calls).toContain(`DELETE /computers/${helper}`);
    expect((await yana.db.pool.query('select 1 from computer_removals where target_id = $1', [helper])).rowCount).toBe(
      0,
    );
  });

  it('removes a deleted space: its computers first, then its shared folder', async () => {
    const work = await space('Work');
    await owner.post(`/api/assistants/${work.helper}/computer/start`);
    fake.calls.length = 0;
    expect((await owner.request('DELETE', `/api/spaces/${work.id}`)).status).toBe(204);
    await tick();
    const order = fake.calls.filter((call) => call.startsWith('DELETE'));
    expect(order).toEqual([
      expect.stringMatching(/^DELETE \/computers\//),
      expect.stringMatching(/^DELETE \/computers\//),
      `DELETE /spaces/${work.id}`,
    ]);
  });

  it('removes the computers and folders of a deleted person', async () => {
    const mira = (await owner.get('/api/people')).json.find(
      (each: { email: string }) => each.email === 'mira@example.com',
    );
    const { json } = await other.post('/api/spaces', { name: 'Mine', assistantName: 'Zed' });
    await other.post(`/api/assistants/${json.mainAssistantId}/computer/start`);
    fake.calls.length = 0;
    expect((await owner.request('DELETE', `/api/people/${mira.id}`)).status).toBe(204);
    await tick();
    expect(fake.computers.has(json.mainAssistantId)).toBe(false);
    expect(fake.calls).toContain(`DELETE /spaces/${json.id}`);
    expect((await yana.db.pool.query('select 1 from computer_removals')).rowCount).toBe(0);
  });

  it('drops a recorded removal whose assistant still exists', async () => {
    const { main } = await space('Kept');
    await owner.post(`/api/assistants/${main}/computer/start`);
    await yana.db.pool.query(`insert into computer_removals (kind, target_id) values ('assistant', $1)`, [main]);
    await tick();
    // Within its first minute it waits: the deletion may still be under way.
    expect((await yana.db.pool.query('select 1 from computer_removals')).rowCount).toBe(1);
    await yana.db.pool.query(`update computer_removals set created_at = now() - interval '2 minutes'`);
    await tick();
    expect(fake.computers.has(main)).toBe(true);
    expect((await yana.db.pool.query('select 1 from computer_removals')).rowCount).toBe(0);
  });

  it('after a restart, a start that was under way no longer shows as starting', async () => {
    const { main } = await space('Restart');
    await owner.post(`/api/assistants/${main}/computer/start`);
    await yana.db.pool.query(`update computers set state = 'starting' where assistant_id = $1`, [main]);
    await yana.restart();
    expect((await owner.get(`/api/assistants/${main}/computer`)).json.state).toBe('ready');
  });

  it('removes the container of an assistant it does not know, and keeps its home', async () => {
    const stranger = '0f8e4a52-1b8c-4c55-9a7e-2f1d3c4b5a69';
    fake.computers.set(stranger, { spaceId: stranger, running: true, memoryGb: 4 });
    await tick();
    expect(fake.calls).toContain(`DELETE /computers/${stranger} keepHome`);
  });

  it('starts with the assistant’s own size, and refuses a size that is not offered', async () => {
    const { main } = await space('Sizes');
    expect((await owner.patch(`/api/assistants/${main}`, { computerSize: 'small' })).status).toBe(200);
    expect((await owner.get(`/api/assistants/${main}`)).json).toMatchObject({ computerSize: 'small', alwaysOn: false });
    await owner.post(`/api/assistants/${main}/computer/start`);
    expect(fake.state.lastSpec).toMatchObject({ cpus: 1, memoryGb: 2 });
    expect((await owner.patch(`/api/assistants/${main}`, { computerSize: 'custom' })).status).toBe(400);
    await owner.patch(`/api/assistants/${main}`, { computerSize: null });
    await owner.post(`/api/assistants/${main}/computer/restart`);
    expect(fake.state.lastSpec).toMatchObject({ cpus: 2, memoryGb: 4 });
  });

  it('keeps an Always on computer awake, and starts it when it is not running', async () => {
    const { main } = await space('Always');
    await owner.patch(`/api/assistants/${main}`, { alwaysOn: true });
    await owner.post(`/api/assistants/${main}/computer/start`);
    await yana.db.pool.query(
      `update computers set last_used_at = now() - interval '30 minutes' where assistant_id = $1`,
      [main],
    );
    await tick();
    expect(fake.computers.get(main)?.running).toBe(true);
    await owner.post(`/api/assistants/${main}/computer/stop`);
    await tick();
    expect(fake.computers.get(main)?.running).toBe(true);
    await owner.patch(`/api/assistants/${main}`, { alwaysOn: false });
  });

  it('closes a Chrome that nothing has used for the idle time, on a computer that stays awake', async () => {
    const { main } = await space('Chrome');
    await owner.patch(`/api/assistants/${main}`, { alwaysOn: true });
    await owner.post(`/api/assistants/${main}/computer/start`);
    const used = Reflect.get(yana.app.get(ComputersService), 'browserUsed') as Map<string, number>;
    const closes = () => fake.calls.filter((call) => call === `POST /computers/${main}/browser-close`).length;
    const idle = (minutes: number) =>
      yana.db.pool.query(
        `update computers set last_used_at = now() - make_interval(mins => $2) where assistant_id = $1`,
        [main, minutes],
      );
    // Never used through Yana: nothing to close.
    await idle(30);
    await tick();
    expect(closes()).toBe(0);
    // Used a moment ago: it stays. So does one whose computer was used in the last two minutes.
    used.set(main, Date.now() - 60_000);
    await tick();
    used.set(main, Date.now() - 11 * 60_000);
    await idle(1);
    await tick();
    expect(closes()).toBe(0);
    // Not used for the idle time: closed once, and the computer stays awake.
    await idle(30);
    await tick();
    await tick();
    expect(closes()).toBe(1);
    expect(fake.computers.get(main)?.running).toBe(true);
    // A download is waited for: asked again at the next check.
    fake.state.downloading = true;
    used.set(main, Date.now() - 11 * 60_000);
    await tick();
    await tick();
    expect(closes()).toBe(3);
    fake.state.downloading = false;
    await tick();
    await tick();
    expect(closes()).toBe(4);
    await owner.patch(`/api/assistants/${main}`, { alwaysOn: false });
  });

  it('starts again a computer that stopped on its own; a start that fails twice is a Problem, shown in the list', async () => {
    const work = await space('Crash');
    await owner.post(`/api/assistants/${work.helper}/computer/start`);
    const crash = () => {
      const found = fake.computers.get(work.helper);
      if (found) found.running = false;
    };
    crash();
    await tick();
    expect(fake.computers.get(work.helper)?.running).toBe(true);
    crash();
    fake.state.noImage = true;
    fake.calls.length = 0;
    await tick();
    fake.state.noImage = false;
    expect(fake.calls.filter((call) => call === `POST /computers/${work.helper}/ensure`)).toHaveLength(2);
    expect((await owner.get(`/api/assistants/${work.helper}/computer`)).json.state).toBe('problem');
    const listed = (await owner.get(`/api/spaces/${work.id}/assistants`)).json as {
      id: string;
      computerProblem?: true;
    }[];
    expect(listed.find((each) => each.id === work.helper)?.computerProblem).toBe(true);
    expect(listed.find((each) => each.id === work.main)?.computerProblem).toBeUndefined();
    // In Problem it is not started again by itself; Rebuild clears it.
    await tick();
    expect(fake.computers.get(work.helper)?.running).toBe(false);
    expect((await owner.post(`/api/assistants/${work.helper}/computer/rebuild`)).status).toBe(204);
    expect(
      (await owner.get(`/api/spaces/${work.id}/assistants`)).json.some(
        (each: { computerProblem?: true }) => each.computerProblem,
      ),
    ).toBe(false);
  });

  it('rebuilds: the container goes, the home stays, a new one starts, and the next call is told once', async () => {
    const { main } = await space('Rebuild');
    await owner.post(`/api/assistants/${main}/computer/start`);
    fake.calls.length = 0;
    expect((await owner.post(`/api/assistants/${main}/computer/rebuild`)).status).toBe(204);
    expect(fake.calls).toEqual(
      expect.arrayContaining([`DELETE /computers/${main} keepHome`, `POST /computers/${main}/ensure`]),
    );
    expect((await owner.get(`/api/assistants/${main}/computer`)).json.state).toBe('ready');
    const service = yana.app.get(ComputersService);
    expect(await service.takeNotice(main)).toBe('rebuilt');
    // A computer that was never made: no notice.
    const { helper } = await space('Fresh');
    await owner.post(`/api/assistants/${helper}/computer/rebuild`);
    expect(await service.takeNotice(helper)).toBeNull();
    expect(await service.takeNotice(main)).toBeNull();
    // A start on a newer image: updated.
    await owner.post(`/api/assistants/${main}/computer/stop`);
    fake.state.newImage = true;
    await owner.post(`/api/assistants/${main}/computer/start`);
    fake.state.newImage = false;
    expect(await service.takeNotice(main)).toBe('updated');
  });

  it('opens the screen once per link, for the same session, with the password of its mode', async () => {
    const { main } = await space('Screen');
    const path = `/api/assistants/${main}/computer/screen`;
    expect((await owner.post(path, { mode: 'sideways' })).status).toBe(400);
    // Another person (signed out by now: deleted in an earlier test) gets no link.
    expect((await other.post(path, { mode: 'watch' })).status).not.toBe(201);
    const watch = await owner.post(path, { mode: 'watch' });
    expect(watch.status).toBe(201);
    expect(watch.json.password).toBe('watch123');
    expect((await owner.post(path, { mode: 'control' })).json.password).toBe('control1');
    const open = (link: string, cookie: string) =>
      new Promise<string>((resolve) => {
        const ws = new WebSocket(`${yana.url.replace('http', 'ws')}/api/screen?link=${link}`, { headers: { cookie } });
        ws.on('message', (data) => {
          ws.close();
          resolve(String(data));
        });
        ws.on('unexpected-response', (_request, response) => resolve(`refused ${response.statusCode}`));
        ws.on('error', (error) => resolve(`error ${error.message}`));
      });
    expect(await open(watch.json.link, other.cookie())).toBe('refused 403');
    // Refused once means used: the link is gone.
    expect(await open(watch.json.link, owner.cookie())).toBe('refused 403');
    const fresh = await owner.post(path, { mode: 'watch' });
    expect(await open(fresh.json.link, owner.cookie())).toBe('RFB 003.008\n');
    expect(await open(fresh.json.link, owner.cookie())).toBe('refused 403');
  });

  it('holds the assistant’s computer work while the person has control, until the view closes', async () => {
    const { main } = await space('Control');
    const { json } = await owner.post(`/api/assistants/${main}/computer/screen`, { mode: 'control' });
    const ws = new WebSocket(`${yana.url.replace('http', 'ws')}/api/screen?link=${json.link}`, {
      headers: { cookie: owner.cookie() },
    });
    await new Promise((resolve) => ws.once('message', resolve));
    const states: unknown[] = [];
    let done = false;
    const work = yana.app
      .get(ComputersService)
      .file(main, { op: 'list', cwd: '/home/yana', path: '~' }, new AbortController().signal, (now) => states.push(now))
      .then(() => {
        done = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(done).toBe(false);
    expect(states).toEqual(['waiting']);
    // The person opens an app while in control, and only then.
    const app = `/api/assistants/${main}/computer/app`;
    expect((await owner.post(app, { app: 'browser' })).status).toBe(204);
    expect(fake.state.opened).toBe('browser');
    expect((await owner.post(app, { app: 'rm -rf' })).status).toBe(400);
    ws.close();
    await work;
    expect((await owner.post(app, { app: 'files' })).status).toBe(409);
    expect(fake.state.opened).toBe('browser');
    expect(states).toEqual(['waiting', 'running']);
  });

  it('gives the person the computer’s files: a list, a download of any size, a copy in Files', async () => {
    const { main, helper } = await space('Recover');
    const path = `/api/assistants/${main}/computer/files`;
    const at = (file: string) => `${path}/content?path=${encodeURIComponent(file)}`;
    const save = (file: string) => owner.post(`${path}/save`, { path: file });
    const report = '/home/yana/Downloads/تقرير.txt';
    fake.state.files = new Map<string, string | number>([
      [report, 'first'],
      ['/shared/big.bin', 300 * 1024 * 1024],
      ['/home/yana/pack.zip', 'PK not really a zip\0'],
    ]);
    // Asleep: it is started.
    expect((await owner.get(path)).json).toMatchObject({ partial: false, files: [{ path: report, size: 5 }, {}, {}] });
    expect((await owner.get(`/api/assistants/${main}/computer`)).json.state).toBe('ready');

    const headers = { cookie: owner.cookie() };
    const got = await fetch(yana.url + at(report), { headers });
    expect(await got.text()).toBe('first');
    expect(got.headers.get('content-type')).toBe('application/octet-stream');
    expect(got.headers.get('content-disposition')).toContain(
      `attachment; filename="_____.txt"; filename*=UTF-8''${encodeURIComponent('تقرير.txt')}`,
    );
    let size = 0;
    for await (const part of (await fetch(yana.url + at('/shared/big.bin'), { headers }))
      .body as never as AsyncIterable<Uint8Array>)
      size += part.length;
    expect(size).toBe(300 * 1024 * 1024);
    fake.state.breakOff = true;
    await expect(fetch(yana.url + at(report), { headers }).then((answer) => answer.text())).rejects.toThrow();
    fake.state.breakOff = false;

    // The phone app's own request has no sign-in: a link for one download, once.
    const link = (await owner.post('/api/downloads', { address: at(report) })).json.link;
    const phone = await fetch(`${yana.url}/api/downloads/${link}`);
    expect([phone.status, await phone.text()]).toEqual([200, 'first']);
    expect((await fetch(`${yana.url}/api/downloads/${link}`)).status).not.toBe(200);
    expect((await owner.post('/api/downloads', { address: '/api/me' })).status).toBe(400);
    expect((await yana.browser().post('/api/downloads', { address: at(report) })).status).toBe(401);

    expect((await save(report)).json).toEqual({ name: 'تقرير.txt', result: 'saved' });
    expect((await save(report)).json).toEqual({ name: 'تقرير.txt', result: 'same' });
    fake.state.files.set(report, 'second');
    expect((await save(report)).json).toEqual({ name: 'تقرير (2).txt', result: 'saved' });
    expect((await save(report)).json).toEqual({ name: 'تقرير (2).txt', result: 'same' });
    expect((await save('/home/yana/pack.zip')).json).toEqual({ name: 'pack.zip', result: 'saved' });
    expect((await save('/shared/big.bin')).status).toBe(404);
    const kept = (await owner.get(`/api/assistants/${main}/files`)).json as { name: string; kind: string }[];
    expect(kept.map(({ name, kind }) => `${name} ${kind}`).sort()).toEqual([
      'pack.zip other',
      'تقرير (2).txt text',
      'تقرير.txt text',
    ]);

    // Nobody else, no other path, not without a computer.
    const lina = { name: 'Lina', email: 'lina@example.com', password: 'correct horse 3' };
    await owner.post('/api/people', lina);
    const stranger = yana.browser();
    await stranger.post('/api/auth/sign-in/email', { email: lina.email, password: lina.password });
    for (const answer of [
      await stranger.get(path),
      await stranger.get(at(report)),
      await stranger.post(`${path}/save`, { path: report }),
    ])
      expect(answer.status).toBe(404);
    // A link asks as the person who made it, and only while they are signed in.
    const linked = async (by: typeof owner, address: string, before?: () => Promise<unknown>) => {
      const made = await by.post('/api/downloads', { address });
      await before?.();
      return (await fetch(`${yana.url}/api/downloads/${made.json.link}`)).status;
    };
    expect(await linked(stranger, at(report))).toBe(404);
    expect(await linked(stranger, at(report), () => stranger.post('/api/auth/sign-out'))).toBe(401);
    const file = (await owner.get(`/api/assistants/${main}/files`)).json[0].id;
    expect(await linked(owner, `/api/files/${file}/content?download=1`)).toBe(200);
    expect((await owner.get(at('/etc/passwd'))).status).toBe(404);
    expect((await owner.get(`${path}/content?path=relative`)).status).toBe(400);
    expect((await owner.get(`${path}/content`)).status).toBe(400);
    await owner.patch(`/api/assistants/${helper}`, { computer: false });
    expect((await owner.get(`/api/assistants/${helper}/computer/files`)).status).toBe(400);

    // Also while the person has control, when the assistant's own work waits.
    const { json } = await owner.post(`/api/assistants/${main}/computer/screen`, { mode: 'control' });
    const ws = new WebSocket(`${yana.url.replace('http', 'ws')}/api/screen?link=${json.link}`, { headers });
    await new Promise((resolve) => ws.once('message', resolve));
    expect((await owner.get(path)).status).toBe(200);
    expect((await save(report)).json.result).toBe('same');
    ws.close();
  });

  it('says why computers are off when the service is away', async () => {
    const { main } = await space('Away');
    fake.state.up = false;
    expect((await owner.get(`/api/assistants/${main}/computer`)).json).toMatchObject({
      state: 'off',
      off: 'unreachable',
    });
    expect((await owner.post(`/api/assistants/${main}/computer/start`)).status).toBe(503);
    fake.state.up = true;
  });
});

describe('a server without the computer service', () => {
  it('says to run the installer, and the rest works', { timeout: 180_000 }, async () => {
    const plain = await startYana();
    try {
      const browser = plain.browser();
      const link = await createSetupLink(plain.db.db, PUBLIC_URL);
      const token = new URL(link ?? '').searchParams.get('token') ?? '';
      await browser.post(
        '/api/auth/sign-up/email',
        { name: 'Sam', email: 'sam@example.com', password: 'correct horse 1' },
        { 'x-setup-token': token },
      );
      const { json } = await browser.post('/api/spaces', { name: 'Home', assistantName: 'Nora' });
      const path = `/api/assistants/${json.mainAssistantId}/computer`;
      expect((await browser.get(path)).json).toMatchObject({
        enabled: true,
        state: 'off',
        problem: null,
        off: 'not-set-up',
      });
      expect((await browser.post(`${path}/start`)).status).toBe(503);
      const second = (await browser.post('/api/spaces', { name: 'Work', assistantName: 'Omar' })).json;
      expect((await browser.request('DELETE', `/api/spaces/${second.id}`)).status).toBe(204);
      expect((await plain.db.pool.query('select count(*)::int as n from computer_removals')).rows[0].n).toBe(0);
    } finally {
      await plain.close();
    }
  });
});
