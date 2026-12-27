import { type Docker, DockerError } from './docker';
import { homeVolume, LABEL } from './names';

// What computers and the parts of Yana use now, for Server status: only read, nothing is kept.

// A part of Yana, by its service in compose.yaml.
const PARTS = { server: 'server', postgres: 'database', computers: 'computers' } as const;
const COMPOSE = {
  project: 'com.docker.compose.project',
  service: 'com.docker.compose.service',
  volume: 'com.docker.compose.volume',
  oneOff: 'com.docker.compose.oneoff',
} as const;
// The volume of each part that has one.
const VOLUMES: Partial<Record<string, Part>> = { files: 'server', postgres: 'database' };

export type Part = (typeof PARTS)[keyof typeof PARTS];
// `cpus`: how many are busy for it. Null: Docker does not measure it on this server, or the container just stopped.
export type Used = { cpus: number | null; memory: number | null };
export type Usage = {
  computers: ({ assistantId: string; running: boolean; cpuLimit: number | null; memoryLimit: number | null } & Used)[];
  parts: ({ part: Part } & Used)[];
};
// In bytes: a computer's home and what was installed on it; a part's volume and its container.
export type Storage = { computers: Record<string, number>; parts: Partial<Record<Part, number>> };

type Labels = Record<string, string> | null;
type Container = { Id: string; State: string; Labels: Labels; SizeRw?: number };
type Cpu = { cpu_usage?: { total_usage?: number }; system_cpu_usage?: number; online_cpus?: number };
export type Stats = {
  cpu_stats?: Cpu;
  precpu_stats?: Cpu;
  memory_stats?: { usage?: number; stats?: { inactive_file?: number; total_inactive_file?: number } };
};

// Docker measures twice, a second apart. Memory is without the files the kernel only keeps at hand, as `docker stats`.
export function usedOf({ cpu_stats: now, precpu_stats: before, memory_stats: memory }: Stats): Used {
  const own = (now?.cpu_usage?.total_usage ?? 0) - (before?.cpu_usage?.total_usage ?? 0);
  const all = (now?.system_cpu_usage ?? 0) - (before?.system_cpu_usage ?? 0);
  const cached = memory?.stats?.inactive_file ?? memory?.stats?.total_inactive_file ?? 0;
  return {
    cpus: before?.system_cpu_usage && all > 0 ? (Math.max(0, own) / all) * (now?.online_cpus ?? 1) : null,
    memory: memory?.usage === undefined ? null : Math.max(0, memory.usage - cached),
  };
}

export function usages(docker: Docker, installation: string, project: string) {
  const computerOf = (labels: Labels) =>
    labels?.[LABEL.installation] === installation ? labels[LABEL.assistant] : undefined;
  // A computer has its image's Compose labels too, with a service that is no part.
  const partOf = (labels: Labels): Part | undefined =>
    labels?.[COMPOSE.project] === project && labels[COMPOSE.oneOff] !== 'True'
      ? PARTS[labels[COMPOSE.service] as keyof typeof PARTS]
      : undefined;

  const used = (id: string) =>
    docker.call<Stats>('GET', `/containers/${id}/stats?stream=false`).then(usedOf, (error): Used => {
      // It went away meanwhile.
      if (error instanceof DockerError && (error.status === 404 || error.status === 409))
        return { cpus: null, memory: null };
      throw error;
    });
  const limits = async (id: string) => {
    const found = await docker
      .call<{ HostConfig?: { NanoCpus?: number; Memory?: number } }>('GET', `/containers/${id}/json`)
      .catch(() => null);
    return {
      cpuLimit: found?.HostConfig?.NanoCpus ? found.HostConfig.NanoCpus / 1e9 : null,
      memoryLimit: found?.HostConfig?.Memory || null,
    };
  };

  async function now(): Promise<Usage> {
    const containers = await docker.call<Container[]>('GET', '/containers/json?all=1');
    const [computers, parts] = await Promise.all([
      Promise.all(
        containers.flatMap(({ Id, State, Labels }) => {
          const assistantId = computerOf(Labels);
          if (!assistantId) return [];
          const running = State === 'running';
          return [
            Promise.all([limits(Id), running ? used(Id) : { cpus: null, memory: null }]).then(([limit, use]) => ({
              assistantId,
              running,
              ...limit,
              memory: use.memory,
              // A busy computer may be measured a little over its limit.
              cpus: use.cpus !== null && limit.cpuLimit ? Math.min(use.cpus, limit.cpuLimit) : use.cpus,
            })),
          ];
        }),
      ),
      Promise.all(
        containers.flatMap(({ Id, State, Labels }) => {
          const part = partOf(Labels);
          return part && State === 'running' ? [used(Id).then((use) => ({ part, ...use }))] : [];
        }),
      ),
    ]);
    return { computers, parts };
  }

  async function measure(): Promise<Storage> {
    type Volume = { Name: string; Labels: Labels; UsageData?: { Size: number } };
    // Docker 29 has both forms and will drop the older one, `Containers` and `Volumes`.
    const sizes = await docker.call<{
      Containers?: Container[] | null;
      Volumes?: Volume[] | null;
      ContainerUsage?: { Items?: Container[] | null };
      VolumeUsage?: { Items?: Volume[] | null };
    }>('GET', '/system/df?type=container&type=volume');
    const storage: Storage = { computers: {}, parts: {} };
    const add = <K extends string>(to: Partial<Record<K, number>>, key: K, bytes = 0) => {
      to[key] = (to[key] ?? 0) + Math.max(0, bytes);
    };
    for (const { Labels, SizeRw } of sizes.ContainerUsage?.Items ?? sizes.Containers ?? []) {
      const [assistantId, part] = [computerOf(Labels), partOf(Labels)];
      if (assistantId) add(storage.computers, assistantId, SizeRw);
      else if (part) add(storage.parts, part, SizeRw);
    }
    for (const { Name, Labels, UsageData } of sizes.VolumeUsage?.Items ?? sizes.Volumes ?? []) {
      const assistantId = computerOf(Labels);
      const part = Labels?.[COMPOSE.project] === project ? VOLUMES[Labels[COMPOSE.volume] ?? ''] : undefined;
      if (assistantId && Name === homeVolume(assistantId)) add(storage.computers, assistantId, UsageData?.Size);
      else if (part) add(storage.parts, part, UsageData?.Size);
    }
    return storage;
  }

  // Docker reads every file for it, so two pages share one measurement.
  let measuring: Promise<Storage> | null = null;
  const storage = () => {
    measuring ??= measure().finally(() => {
      measuring = null;
    });
    return measuring;
  };

  return { now, storage };
}
export type Usages = ReturnType<typeof usages>;
