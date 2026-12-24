import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Duplex, Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Computers } from './computers';
import { type Docker, DockerError } from './docker';
import { handler } from './main';
import { LABEL } from './names';
import { office } from './office';

const ME = 'yana-aaaaaaaaaaaa';
const READ = JSON.stringify({ kind: 'word', text: 'Rent: 450' });
const never = () => new Promise<never>(() => {});

// Docker with one reader: what it writes, how it ends, and when.
function fakeDocker(
  options: {
    code?: number;
    output?: string | Buffer;
    problem?: string;
    // Does not take the file: it ends before.
    deaf?: boolean;
    hangs?: 'create' | 'read' | 'remove';
    image?: boolean;
  } = {},
) {
  const calls: { call: string; body?: unknown }[] = [];
  const got: Buffer[] = [];
  let removed = false;
  const docker = {
    async call(method: string, path: string, body?: unknown) {
      calls.push({ call: `${method} ${path.replace(/yana-office-[0-9a-f-]{36}/, 'IT')}`, body });
      if (path.includes('/create')) {
        if (options.image === false) throw new DockerError(404, 'No such image');
        if (options.hangs === 'create') await never();
      }
      if (method === 'DELETE') {
        if (options.hangs === 'remove') await never();
        await new Promise((resolve) => setTimeout(resolve, 20));
        removed = true;
      }
      return null;
    },
    async command() {
      const stream = new Duplex({
        read() {},
        write(chunk, _encoding, done) {
          if (options.deaf) return done(new Error('write EPIPE'));
          got.push(chunk);
          done();
        },
        final(done) {
          done();
          if (options.hangs === 'read') return;
          stream.push(options.output ?? READ);
          stream.push(null);
        },
      });
      stream.on('error', () => {});
      return { stream, ended: async () => ({ code: options.code ?? 0, problem: options.problem ?? '' }) };
    },
  } as unknown as Docker;
  return { docker, calls, got, removed: () => removed };
}
const alive = () => new AbortController().signal;
const read = (fake: ReturnType<typeof fakeDocker>, limitMs?: number, signal = alive()) =>
  office(fake.docker, ME, limitMs).read(Readable.from([Buffer.from('PK the file')]), signal);

describe('reading an Office file', () => {
  afterEach(() => void vi.restoreAllMocks());

  it('makes a container without network, volumes, capabilities or a writable disk', async () => {
    const fake = fakeDocker();
    expect(await read(fake)).toEqual({ kind: 'word', text: 'Rent: 450' });
    expect(Buffer.concat(fake.got).toString()).toBe('PK the file');
    expect(fake.calls.map(({ call }) => call)).toEqual([
      'POST /containers/create?name=IT',
      'POST /containers/IT/start',
      'DELETE /containers/IT?force=1',
    ]);
    expect(fake.calls[0]?.body).toEqual({
      Image: 'yana-computer:local',
      Entrypoint: ['sleep', '120'],
      Cmd: [],
      User: 'yana',
      Labels: { [LABEL.installation]: ME },
      HostConfig: {
        AutoRemove: true,
        NetworkMode: 'none',
        Memory: 1024 ** 3,
        MemorySwap: 1024 ** 3,
        NanoCpus: 1e9,
        PidsLimit: 64,
        ReadonlyRootfs: true,
        Tmpfs: { '/tmp': 'size=64m' },
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges'],
      },
    });
  });

  it('answers before the container is gone', async () => {
    const fake = fakeDocker({ hangs: 'remove' });
    expect(await read(fake)).toEqual({ kind: 'word', text: 'Rent: 450' });
  });

  it('after a time-out or when the caller leaves, answers only once the container is gone', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const slow = fakeDocker({ hangs: 'read' });
    await expect(read(slow, 50)).rejects.toMatchObject({ code: 'office-broken' });
    expect(slow.removed()).toBe(true);
    const left = fakeDocker({ hangs: 'read' });
    const caller = new AbortController();
    setTimeout(() => caller.abort(), 50);
    await expect(read(left, 60_000, caller.signal)).rejects.toThrow();
    expect(left.removed()).toBe(true);
  });

  it('says that Docker, not the file, is at fault when Docker does not answer or has no image', async () => {
    await expect(read(fakeDocker({ hangs: 'create' }), 50)).rejects.toMatchObject({ code: 'docker' });
    await expect(read(fakeDocker({ image: false }))).rejects.toMatchObject({ code: 'image' });
  });

  it('goes by the exit code first, then by the output, and logs no text', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const code = (options: Parameters<typeof fakeDocker>[0]) =>
      read(fakeDocker(options)).then(
        () => 'read',
        (error) => error.code,
      );
    expect(await code({ code: 3 })).toBe('office-kind');
    expect(await code({ code: 1, problem: 'Traceback\nBadZipFile: no' })).toBe('office-broken');
    expect(log).toHaveBeenLastCalledWith('An Office file was not read: exit 1, BadZipFile: no');
    expect(await code({ code: 137 })).toBe('office-broken');
    expect(await code({ code: 127, output: 'OCI runtime exec failed' })).toBe('image');
    expect(await code({ code: 127, deaf: true })).toBe('image');
    expect(await code({ output: 'not JSON, secret' })).toBe('office-broken');
    expect(await code({ output: '{"kind":"zip","text":"secret"}' })).toBe('office-broken');
    expect(await code({ output: Buffer.alloc(16 * 1024 * 1024 + 1, 'a') })).toBe('office-broken');
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
  });
});

describe('POST /office', () => {
  const secret = 's'.repeat(32);
  let server: http.Server;
  afterEach(() => {
    vi.restoreAllMocks();
    server.close();
  });
  const post = async (fake: ReturnType<typeof fakeDocker>, headers: http.OutgoingHttpHeaders, body = 'PK') => {
    server = http.createServer(handler({} as Computers, secret, undefined, office(fake.docker, ME)));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return new Promise<{ status?: number; body: string }>((resolve, reject) => {
      const { port } = server.address() as AddressInfo;
      const req = http.request({ port, method: 'POST', path: '/office', headers }, async (res) => {
        let text = '';
        for await (const part of res) text += part;
        resolve({ status: res.statusCode, body: text });
      });
      req.on('error', reject);
      req.write(body);
      if (Number(headers['content-length'] ?? 0) <= body.length) req.end();
    });
  };
  const authorization = `Bearer ${secret}`;

  it('answers with the kind and the text', async () => {
    expect(await post(fakeDocker(), { authorization, 'content-length': 2 })).toEqual({ status: 200, body: READ });
  });

  it('answers 422 for a file that it cannot read, with which', async () => {
    const answer = await post(fakeDocker({ code: 3 }), { authorization, 'content-length': 2 });
    expect(answer.status).toBe(422);
    expect(JSON.parse(answer.body).error).toBe('office-kind');
  });

  it.each([
    ['without the secret', { 'content-length': 2 }, 401],
    ['without a length', { authorization }, 411],
    ['above 10 MB', { authorization, 'content-length': 10 * 1024 * 1024 + 1 }, 413],
  ])('makes no container %s', async (_when, headers, status) => {
    const fake = fakeDocker();
    expect((await post(fake, headers)).status).toBe(status);
    expect(fake.calls).toEqual([]);
  });
});
