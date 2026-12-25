import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type Docker, DockerError } from './docker';
import { isVersion, updates } from './update';

const SOCKET = '/var/run/docker.sock';
const frame = (text: string) => {
  const head = Buffer.alloc(8);
  head[0] = 1;
  head.writeUInt32BE(Buffer.byteLength(text), 4);
  return Buffer.concat([head, Buffer.from(text)]);
};

// Docker with this service's own container and, once there is one, the updater.
function fakeDocker() {
  const state = {
    self: 'r.test/me/yana-computers@sha256:ab',
    updater: null as { image: string; status: string; log: string } | null,
    calls: [] as string[],
    created: null as unknown,
    pull: async () => {},
  };
  const docker = {
    async call(method: string, path: string, body?: unknown) {
      state.calls.push(`${method} ${path}`);
      if (path === '/containers/self/json')
        return {
          State: { Status: 'running' },
          Config: {
            Image: state.self,
            Labels: {
              'com.docker.compose.project': 'yana',
              'com.docker.compose.project.working_dir': '/home/sam/yana',
            },
          },
          Mounts: [{ Source: '/run/user/1000/docker.sock', Destination: SOCKET }],
        };
      if (path === '/containers/yana-updater/json') {
        if (!state.updater) throw new DockerError(404, 'No such container');
        return {
          State: { Status: state.updater.status },
          Config: { Image: state.updater.image, Labels: {} },
          Mounts: [],
        };
      }
      if (method === 'DELETE' && path === '/containers/yana-updater') state.updater = null;
      if (path === '/containers/create?name=yana-updater') {
        state.created = body;
        state.updater = { image: (body as { Image: string }).Image, status: 'created', log: '' };
      }
      if (path === '/containers/yana-updater/start' && state.updater) state.updater.status = 'running';
      return null;
    },
    raw: async () => frame(state.updater?.log ?? ''),
    pull: async (image: string) => {
      state.calls.push(`pull ${image}`);
      await state.pull();
    },
  };
  return { state, docker: docker as unknown as Docker };
}

let fake: ReturnType<typeof fakeDocker>;
let service: ReturnType<typeof updates>;
const ended = (result: string) => {
  fake.state.updater = { image: 'r.test/me/yana-updater:1.1.0', status: 'exited', log: `Downloading.\n${result}` };
};
beforeEach(() => {
  fake = fakeDocker();
  service = updates(fake.docker, 'self', SOCKET);
});

describe('updates', () => {
  it('starts the updater with the folder, the socket and the registry of this installation', async () => {
    await service.start('1.1.0');
    await vi.waitFor(() => expect(fake.state.updater?.status).toBe('running'));
    expect(fake.state.calls).toContain('pull r.test/me/yana-updater:1.1.0');
    expect(fake.state.created).toEqual({
      Image: 'r.test/me/yana-updater:1.1.0',
      Env: ['DIR=/home/sam/yana'],
      HostConfig: {
        Binds: ['/run/user/1000/docker.sock:/var/run/docker.sock', '/home/sam/yana:/home/sam/yana'],
        RestartPolicy: { Name: 'unless-stopped' },
      },
    });
    expect(await service.state()).toEqual({ version: '1.1.0', running: true, result: null });
    await expect(service.start('1.1.0')).rejects.toMatchObject({ code: 'busy' });
  });

  it('runs while its updater is downloaded, and says when that fails', async () => {
    let fail = (_: Error) => {};
    fake.state.pull = () => new Promise((_, reject) => (fail = reject));
    await service.start('1.1.0');
    expect(await service.state()).toEqual({ version: '1.1.0', running: true, result: null });
    await expect(service.start('1.1.0')).rejects.toMatchObject({ code: 'busy' });
    await vi.waitFor(() => expect(fake.state.calls).toContain('pull r.test/me/yana-updater:1.1.0'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fail(new Error('no network'));
    await vi.waitFor(async () => expect((await service.state())?.result).toBe('download'));
    fake.state.pull = async () => {};
    await service.start('1.1.0');
    await vi.waitFor(() => expect(fake.state.updater?.status).toBe('running'));
  });

  it('reads the last result, and forgets it when it is closed', async () => {
    expect(await service.state()).toBeNull();
    ended('RESULT failed\nStarting.\nRESULT back\n');
    expect(await service.state()).toEqual({ version: '1.1.0', running: false, result: 'back' });
    await service.close();
    expect(await service.state()).toBeNull();
  });

  it('never replaces or forgets an updater that holds an unfinished update', async () => {
    for (const log of ['', 'RESULT failed\n']) {
      ended(log);
      await expect(service.start('1.2.0')).rejects.toMatchObject({ code: 'busy' });
      await expect(service.close()).rejects.toMatchObject({ code: 'busy' });
      expect(fake.state.updater).not.toBeNull();
    }
  });

  it('refuses when Yana is built from its source', async () => {
    fake.state.self = 'yana-computers:local';
    await expect(service.start('1.1.0')).rejects.toMatchObject({ code: 'not-ours' });
    expect(await service.state()).toBeNull();
  });

  it('takes nothing but the number of a version', () => {
    expect(isVersion('1.10.0')).toBe(true);
    for (const bad of ['1.1', '1.1.0-beta', 'latest', '1.1.0@sha256:ab', '../x:1.1.0', '1.1.0\n', 110, null])
      expect(isVersion(bad)).toBe(false);
  });
});
