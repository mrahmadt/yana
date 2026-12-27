import { expect, it } from 'vitest';
import { computers } from './computers';
import { type Docker, DockerError } from './docker';
import { handler } from './main';
import { homeVolume, LABEL, sharedVolume } from './names';
import { type Stats, usages, usedOf } from './usage';

const GIB = 1024 ** 3;
const ME = 'yana-aaaaaaaaaaaa';
const A = '0f8e4a52-1b8c-4c55-9a7e-2f1d3c4b5a69';
const B = '1f8e4a52-1b8c-4c55-9a7e-2f1d3c4b5a69';
const SPACE = '2f8e4a52-1b8c-4c55-9a7e-2f1d3c4b5a69';

// A quarter of 8 CPUs' time: 2 CPUs. Memory: 3 GB, of which the kernel only keeps 1 GB at hand.
const stats: Stats = {
  cpu_stats: { cpu_usage: { total_usage: 350 }, system_cpu_usage: 2000, online_cpus: 8 },
  precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
  memory_stats: { usage: 3 * GIB, stats: { inactive_file: GIB } },
};

const compose = (service: string, project = 'yana') => ({
  'com.docker.compose.project': project,
  'com.docker.compose.service': service,
  'com.docker.compose.oneoff': 'False',
});
const containers = [
  // A computer has its image's Compose labels too.
  {
    Id: 'a',
    State: 'running',
    Labels: { ...compose('computer-image'), [LABEL.installation]: ME, [LABEL.assistant]: A },
    SizeRw: 5,
  },
  { Id: 'b', State: 'exited', Labels: { [LABEL.installation]: ME, [LABEL.assistant]: B }, SizeRw: 0 },
  { Id: 'x', State: 'running', Labels: { [LABEL.installation]: 'yana-other', [LABEL.assistant]: A }, SizeRw: 1000 },
  { Id: 's', State: 'running', Labels: compose('server'), SizeRw: 1 },
  { Id: 'p', State: 'running', Labels: compose('postgres'), SizeRw: 2 },
  { Id: 'once', State: 'running', Labels: { ...compose('server'), 'com.docker.compose.oneoff': 'True' }, SizeRw: 1000 },
  { Id: 'o', State: 'running', Labels: compose('server', 'other'), SizeRw: 1000 },
  { Id: 'i', State: 'exited', Labels: compose('computer-image'), SizeRw: 1000 },
];
const volume = (Name: string, Labels: Record<string, string>, Size: number) => ({ Name, Labels, UsageData: { Size } });
const own = (name: string, project = 'yana') => ({
  'com.docker.compose.project': project,
  'com.docker.compose.volume': name,
});

function fake(gone: string[] = []) {
  const calls: string[] = [];
  const call = async (method: string, path: string) => {
    calls.push(`${method} ${path}`);
    if (path.startsWith('/system/df'))
      return {
        Containers: containers,
        Volumes: [
          volume(homeVolume(A), { [LABEL.installation]: ME, [LABEL.assistant]: A }, 100),
          volume(sharedVolume(SPACE), { [LABEL.installation]: ME, [LABEL.space]: SPACE }, 1000),
          volume('yana_files', own('files'), 40),
          volume('yana_postgres', own('postgres'), 30),
          volume('other_files', own('files', 'other'), 1000),
        ],
      };
    if (path === '/containers/json?all=1') return containers;
    const [, , id = '', action = ''] = path.split('/');
    if (action === 'json') return { HostConfig: { NanoCpus: 4e9, Memory: 8 * GIB } };
    if (gone.includes(id)) throw new DockerError(404, 'No such container');
    return stats;
  };
  return { docker: { call } as unknown as Docker, calls };
}

it('counts the CPUs that are busy, and memory without what the kernel only keeps at hand', () => {
  expect(usedOf(stats)).toEqual({ cpus: 2, memory: 2 * GIB });
  // A server whose kernel does not measure memory, and a container that just started.
  expect(usedOf({ ...stats, precpu_stats: {}, memory_stats: {} })).toEqual({ cpus: null, memory: null });
});

it('gives the computers of this installation and the parts of this Yana, and no other container', async () => {
  const { docker, calls } = fake();
  expect(await usages(docker, ME, 'yana').now()).toEqual({
    computers: [
      { assistantId: A, running: true, cpus: 2, memory: 2 * GIB, cpuLimit: 4, memoryLimit: 8 * GIB },
      { assistantId: B, running: false, cpus: null, memory: null, cpuLimit: 4, memoryLimit: 8 * GIB },
    ],
    parts: [
      { part: 'server', cpus: 2, memory: 2 * GIB },
      { part: 'database', cpus: 2, memory: 2 * GIB },
    ],
  });
  expect(calls.every((each) => each.startsWith('GET '))).toBe(true);
});

it('never gives a computer more CPUs than its limit', async () => {
  const { docker } = fake();
  const small = {
    call: async (method: string, path: string) =>
      path.endsWith('/json') ? { HostConfig: { NanoCpus: 1e9 } } : docker.call(method, path),
  };
  const { computers: found } = await usages(small as unknown as Docker, ME, 'yana').now();
  expect(found[0]).toMatchObject({ cpus: 1, cpuLimit: 1, memoryLimit: null });
});

it('goes on when a computer stops while it is measured', async () => {
  const { computers: found, parts } = await usages(fake(['a']).docker, ME, 'yana').now();
  expect(found[0]).toMatchObject({ assistantId: A, cpus: null, memory: null });
  expect(parts).toHaveLength(2);
});

it('adds the volume and the container of each, and measures once for two that ask', async () => {
  const { docker, calls } = fake();
  const usage = usages(docker, ME, 'yana');
  const [first, second] = await Promise.all([usage.storage(), usage.storage()]);
  expect(first).toEqual({ computers: { [A]: 105, [B]: 0 }, parts: { server: 41, database: 32 } });
  expect(second).toBe(first);
  expect(calls).toHaveLength(1);
  await usage.storage();
  expect(calls).toHaveLength(2);
});

it('reads the newer form of the sizes, which will be the only one', async () => {
  const { docker } = fake();
  const newer = {
    call: async (method: string, path: string) => {
      const { Containers, Volumes } = (await docker.call(method, path)) as { Containers: unknown; Volumes: unknown };
      return { ContainerUsage: { Items: Containers }, VolumeUsage: { Items: Volumes } };
    },
  };
  expect(await usages(newer as unknown as Docker, ME, 'yana').storage()).toEqual({
    computers: { [A]: 105, [B]: 0 },
    parts: { server: 41, database: 32 },
  });
});

it('answers only with the secret', async () => {
  const { docker, calls } = fake();
  const listen = handler(
    computers(docker, ME),
    's'.repeat(32),
    undefined,
    undefined,
    undefined,
    usages(docker, ME, 'yana'),
  );
  const { createServer } = await import('node:http');
  const server = createServer(listen).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    for (const path of ['/usage', '/storage']) expect((await fetch(url + path)).status).toBe(401);
    expect(calls).toHaveLength(0);
    const headers = { authorization: `Bearer ${'s'.repeat(32)}` };
    const parts = async (path: string) =>
      ((await (await fetch(url + path, { headers })).json()) as { parts: unknown }).parts;
    expect(await parts('/usage')).toHaveLength(2);
    expect(await parts('/storage')).toEqual({ server: 41, database: 32 });
  } finally {
    server.close();
  }
});
