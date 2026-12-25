import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Computers, computers } from './computers';
import { type Docker, DockerError } from './docker';
import { handler, parseProgram } from './main';
import { computerName, homeVolume, LABEL } from './names';
import type { Proof } from './restricted';

const GIB = 1024 ** 3;
const ME = 'yana-aaaaaaaaaaaa';
const A = '0f8e4a52-1b8c-4c55-9a7e-2f1d3c4b5a69';
const B = '1f8e4a52-1b8c-4c55-9a7e-2f1d3c4b5a69';
const SPACE = '2f8e4a52-1b8c-4c55-9a7e-2f1d3c4b5a69';
const spec = { spaceId: SPACE, cpus: 2, memoryGb: 4, timeZone: 'UTC' };

type Box = { Id: string; Image: string; running: boolean; Labels: Record<string, string>; Memory: number };

// Docker in memory: containers, networks, volumes and an image, with the calls the service makes.
function fakeDocker(options: { memGb?: number; image?: string | null } = {}) {
  const boxes = new Map<string, Box>();
  const named = new Map<string, Record<string, string>>(); // networks and volumes: name -> labels
  const calls: string[] = [];
  const state = {
    image: options.image === undefined ? 'sha256:one' : options.image,
    busy: false,
    runEnv: undefined as string[] | undefined,
  };
  const fail = (status: number) => {
    throw new DockerError(status, `status ${status}`);
  };
  const docker: Docker = {
    async call<T>(method: string, path: string, body?: unknown): Promise<T> {
      calls.push(`${method} ${path.split('?')[0]}`);
      const parts = path.split('?')[0]?.split('/') ?? [];
      const [, kind, name, action] = parts;
      const value = body as Record<string, unknown> | undefined;
      if (path === '/info') return { NCPU: 8, MemTotal: (options.memGb ?? 16) * GIB } as T;
      if (kind === 'images') return (state.image ? { Id: state.image } : fail(404)) as T;
      if (kind === 'containers' && name === 'json') {
        return [...boxes.values()].map((box) => ({
          Id: box.Id,
          State: box.running ? 'running' : 'exited',
          Labels: box.Labels,
        })) as T;
      }
      if (kind === 'containers' && name === 'create') {
        const id = new URL(path, 'http://x').searchParams.get('name') ?? '';
        const host = value?.HostConfig as { Memory: number };
        boxes.set(id, {
          Id: id,
          Image: String(value?.Image),
          running: false,
          Labels: value?.Labels as Record<string, string>,
          Memory: host.Memory,
        });
        return null as T;
      }
      if (kind === 'containers' && name) {
        const box = boxes.get(name);
        if (!box) fail(404);
        if (method === 'GET')
          return {
            Id: box?.Id,
            Image: box?.Image,
            State: { Running: box?.running },
            Config: { Labels: box?.Labels },
            HostConfig: { Memory: box?.Memory },
          } as T;
        if (action === 'start') {
          if (box?.running) fail(304);
          if (box) box.running = true;
        }
        if (action === 'stop' && box) box.running = false;
        if (action === 'update' && box) box.Memory = Number(value?.Memory);
        if (method === 'DELETE') boxes.delete(name);
        return null as T;
      }
      if (kind === 'networks' && !name && method === 'GET') return [] as T;
      if ((kind === 'networks' || kind === 'volumes') && name === 'create') {
        named.set(String(value?.Name), value?.Labels as Record<string, string>);
        return null as T;
      }
      if ((kind === 'networks' || kind === 'volumes') && name) {
        if (!named.has(name)) fail(404);
        if (method === 'DELETE') {
          if (state.busy) fail(409);
          named.delete(name);
          return null as T;
        }
        return { Labels: named.get(name) } as T;
      }
      throw new Error(`unexpected ${method} ${path}`);
    },
    // The ready mark exists once a container runs.
    async raw() {
      throw new Error('not used');
    },
    async pull() {
      throw new Error('not used');
    },
    async pipe() {
      throw new Error('not used');
    },
    async command() {
      throw new Error('no command in this test');
    },
    async tunnel() {
      throw new Error('no tunnel in this test');
    },
    async exec(container, cmd, options) {
      calls.push(`exec ${cmd.slice(0, 2).join(' ')}`);
      if (cmd[0] === 'yana-run') state.runEnv = options?.env;
      if (cmd[0] === 'yana-run') return { code: 0, output: '2\ndone\n3\n/tmp\nhi\n' };
      return { code: boxes.get(container)?.running ? 0 : 1, output: '' };
    },
  };
  return { docker, boxes, named, calls, state };
}

const make = (fake: ReturnType<typeof fakeDocker>) => computers(fake.docker, ME, async () => {});

describe('ensure', () => {
  it('makes a computer, then starts it again with a new size in place', async () => {
    const fake = fakeDocker();
    const service = make(fake);
    expect(await service.ensure(A, spec)).toBe('made');
    expect(await service.ensure(A, spec)).toBe('running');
    await service.stop(A);
    expect(await service.ensure(A, { ...spec, memoryGb: 2, timeZone: 'Asia/Riyadh' })).toBe('started');
    expect(fake.boxes.get(computerName(A))?.Memory).toBe(2 * GIB);
    expect(fake.calls).toContain(`POST /containers/${computerName(A)}/update`);
  });

  it('starts no computer on a restricted server until the rule is proven, once', async () => {
    const fake = fakeDocker();
    const proofs: Proof[] = ['reached', 'no-internet', 'restricted'];
    let asked = 0;
    const service = computers(fake.docker, ME, async () => {}, {
      restricted: true,
      prove: async () => proofs[asked++] ?? 'reached',
    });
    await expect(service.ensure(A, spec)).rejects.toMatchObject({ code: 'network' });
    await expect(service.ensure(A, spec)).rejects.toThrow('does not reach the internet');
    expect(fake.boxes.size).toBe(0);
    expect(await service.ensure(A, spec)).toBe('made');
    await service.stop(A);
    expect(await service.ensure(A, spec)).toBe('started');
    expect(asked).toBe(3);
  });

  it('makes a stopped computer again from a newer image, keeping its home', async () => {
    const fake = fakeDocker();
    const service = make(fake);
    await service.ensure(A, spec);
    await service.stop(A);
    fake.state.image = 'sha256:two';
    expect(await service.ensure(A, spec)).toBe('replaced');
    expect(fake.boxes.get(computerName(A))?.Image).toBe('sha256:two');
    expect(fake.named.has(homeVolume(A))).toBe(true);
  });

  it('counts the memory of the other awake computers and keeps 2 GB back', async () => {
    const fake = fakeDocker({ memGb: 10 });
    const service = make(fake);
    await service.ensure(A, spec);
    // 4 awake + 4 new > 10 - 2
    await expect(service.ensure(B, { ...spec, memoryGb: 4.5 })).rejects.toMatchObject({ code: 'no-room' });
    expect(fake.boxes.has(computerName(B))).toBe(false);
    expect(await service.ensure(B, spec)).toBe('made');
    // A stopped computer holds nothing.
    await service.stop(A);
    await service.stop(B);
    expect(await service.ensure(B, { ...spec, memoryGb: 8 })).toBe('started');
  });

  it('says when the image is missing', async () => {
    const service = make(fakeDocker({ image: null }));
    await expect(service.ensure(A, spec)).rejects.toMatchObject({ code: 'image' });
  });
});

describe('what another installation made', () => {
  it('is never stopped or removed', async () => {
    const fake = fakeDocker();
    await make(fake).ensure(A, spec);
    const other = computers(fake.docker, 'yana-bbbbbbbbbbbb', async () => {});
    await expect(other.stop(A)).rejects.toMatchObject({ code: 'not-ours' });
    await expect(other.remove(A)).rejects.toMatchObject({ code: 'not-ours' });
    await expect(other.removeSpace(SPACE)).rejects.toMatchObject({ code: 'not-ours' });
    expect(fake.boxes.get(computerName(A))?.Labels[LABEL.installation]).toBe(ME);
  });
});

describe('remove', () => {
  it('keeps the home when asked, and says busy for a folder in use', async () => {
    const fake = fakeDocker();
    const service = make(fake);
    await service.ensure(A, spec);
    await service.remove(A, true);
    expect(fake.boxes.size).toBe(0);
    expect(fake.named.has(homeVolume(A))).toBe(true);
    fake.state.busy = true;
    await expect(service.removeSpace(SPACE)).rejects.toMatchObject({ code: 'busy' });
  });
});

describe('the HTTP handler', () => {
  let server: http.Server | null = null;
  afterEach(() => server?.close());

  async function serve(service: Computers) {
    server = http.createServer(handler(service, 's'.repeat(40)));
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return (method: string, path: string, body?: unknown, secret = 's'.repeat(40)) =>
      fetch(base + path, {
        method,
        headers: { authorization: `Bearer ${secret}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
  }

  it('checks the secret, the ids and the size, and maps failures to statuses', async () => {
    const request = await serve(make(fakeDocker({ memGb: 4 })));
    expect((await request('GET', '/status', undefined, 'wrong')).status).toBe(401);
    expect((await request('POST', '/computers/../etc/ensure', spec)).status).toBe(404);
    expect((await request('POST', `/computers/${A}/ensure`, { ...spec, cpus: 'many' })).status).toBe(400);
    expect((await request('POST', `/computers/${A}/ensure`, { ...spec, timeZone: '$(reboot)' })).status).toBe(400);
    const full = await request('POST', `/computers/${A}/ensure`, spec);
    expect(full.status).toBe(409);
    expect(await full.json()).toMatchObject({ error: 'no-room' });
    const made = await request('POST', `/computers/${A}/ensure`, { ...spec, memoryGb: 1 });
    expect(await made.json()).toEqual({ result: 'made' });
    expect(await (await request('GET', `/computers/${A}`)).json()).toEqual({ exists: true, running: true });

    const run = { runId: B, command: 'echo hi', cwd: '/tmp', timeoutSeconds: 120, timeZone: 'UTC' };
    expect(await (await request('POST', `/computers/${A}/run`, run)).json()).toEqual({
      code: 2,
      output: 'hi\n',
      outputBytes: 3,
      cwd: '/tmp',
      ended: 'done',
    });
    for (const bad of [
      { runId: 'x' },
      { cwd: 'tmp' },
      { timeoutSeconds: 601 },
      { timeoutSeconds: 1.5 },
      { command: '' },
    ])
      expect((await request('POST', `/computers/${A}/run`, { ...run, ...bad })).status).toBe(400);
    expect((await request('POST', `/computers/${B}/run`, run)).status).toBe(409);
  });

  it('gives a command the variables sent with it, and logs none of them', async () => {
    const fake = fakeDocker();
    const request = await serve(make(fake));
    await request('POST', `/computers/${A}/ensure`, spec);
    const logged: unknown[] = [];
    const spies = (['log', 'error', 'warn', 'info'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation((...parts) => void logged.push(...parts)),
    );
    const run = { runId: B, command: 'deploy', cwd: '/tmp', timeoutSeconds: 120, timeZone: 'UTC' };
    const env = { DEPLOY_TOKEN: 'tok_valueForThisCommand', MANY_LINES: 'one\ntwo', PATH: '/evil' };
    expect((await request('POST', `/computers/${A}/run`, { ...run, env })).status).toBe(200);
    expect(fake.state.runEnv).toEqual(
      expect.arrayContaining(['DEPLOY_TOKEN=tok_valueForThisCommand', 'MANY_LINES=one\ntwo']),
    );
    // The computer's own names come after, so they hold.
    expect(fake.state.runEnv?.findLast((one) => one.startsWith('PATH='))).not.toBe('PATH=/evil');
    for (const bad of [{ 'lower-case': 'x' }, { 'A=B': 'x' }, { NUMBER: 1 }, { NUL: 'a\0b' }, ['A=b']])
      expect((await request('POST', `/computers/${A}/run`, { ...run, env: bad })).status).toBe(400);
    // A failure is logged without the request's body.
    fake.docker.exec = async () => {
      throw new Error('socket hang up');
    };
    expect((await request('POST', `/computers/${A}/run`, { ...run, env })).status).toBeGreaterThanOrEqual(400);
    for (const spy of spies) spy.mockRestore();
    expect(JSON.stringify(logged)).not.toContain('tok_valueForThisCommand');
  });
});

describe('the request of a program', () => {
  const sent = (value: unknown) => parseProgram(Buffer.from(JSON.stringify(value)).toString('base64'));
  const good = { runner: 'npx', package: '@a/b@1.2.3', args: ['--local'], env: { KEY: 'x' }, timeZone: 'UTC' };

  it('takes a package at an exact version, and nothing else', () => {
    expect(sent(good)).toEqual(good);
    expect(sent({ ...good, runner: 'uvx', package: 'notes[all]@0.14.1', bin: 'notes-mcp' })?.bin).toBe('notes-mcp');
    for (const bad of [
      { runner: 'bash' },
      { package: '@a/b' },
      { package: '@a/b@latest' },
      { package: '@a/b@1' },
      { package: '@a/b@1.2' },
      { package: '@a/b@1.x' },
      { package: 'git+https://a.example/b@1.0.0' },
      { package: '--yes@1.0.0' },
      { package: '../b@1.0.0' },
      { bin: '-c' },
      { bin: 'a b' },
      { args: 'x' },
      { args: ['a\0b'] },
      { env: { 'A=B': 'x' } },
      { env: { A: 1 } },
      { timeZone: 'a b' },
    ])
      expect(sent({ ...good, ...bad }), JSON.stringify(bad)).toBeNull();
    expect(parseProgram(undefined)).toBeNull();
    expect(parseProgram('no')).toBeNull();
  });
});
