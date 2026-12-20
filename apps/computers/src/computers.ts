import { createHash } from 'node:crypto';
import { type Docker, DockerError } from './docker';
import { bridgeName, computerName, freeSubnet, homeVolume, IMAGE, LABEL, networkName, sharedVolume } from './names';

// A failure the main server shows to people: `code` says which.
export class ComputerError extends Error {
  constructor(
    readonly code: 'no-room' | 'image' | 'docker' | 'not-ready' | 'not-ours' | 'busy',
    message: string,
  ) {
    super(message);
  }
}

export type Spec = { spaceId: string; cpus: number; memoryGb: number; timeZone: string };
export type ComputerState = { assistantId: string; spaceId: string; running: boolean; memoryGb: number };

const GIB = 1024 ** 3;
// Memory kept back for Yana itself and the system.
const RESERVED_GB = 2;
const READY_WAIT_MS = 60_000;

type Inspect = {
  Id: string;
  Image: string;
  State: { Running: boolean };
  Config: { Labels: Record<string, string> | null };
};
type Summary = { Id: string; State: string; Labels: Record<string, string> };

const missing = (error: unknown) => error instanceof DockerError && error.status === 404;
const ignoreMissing = (error: unknown) => {
  if (!missing(error)) throw error;
};

export function computers(docker: Docker, installation: string, wait = (ms: number) => sleep(ms)) {
  const ours = (labels: Record<string, string> | null | undefined) => labels?.[LABEL.installation] === installation;

  async function inspect(assistantId: string): Promise<Inspect | null> {
    const found = await docker.call<Inspect>('GET', `/containers/${computerName(assistantId)}/json`).catch((error) => {
      if (missing(error)) return null;
      throw error;
    });
    if (found && !ours(found.Config.Labels))
      throw new ComputerError('not-ours', 'A container with this name belongs to another installation');
    return found;
  }

  async function list(): Promise<ComputerState[]> {
    const filters = encodeURIComponent(JSON.stringify({ label: [`${LABEL.installation}=${installation}`] }));
    const rows = await docker.call<Summary[]>('GET', `/containers/json?all=1&filters=${filters}`);
    return rows
      .filter((row) => row.Labels[LABEL.assistant])
      .map((row) => ({
        assistantId: row.Labels[LABEL.assistant] ?? '',
        spaceId: row.Labels[LABEL.space] ?? '',
        running: row.State === 'running',
        memoryGb: Number(row.Labels[LABEL.memory]) || 0,
      }));
  }

  async function machine() {
    const info = await docker.call<{ NCPU: number; MemTotal: number }>('GET', '/info');
    return { cpus: info.NCPU, memoryGb: Math.floor((info.MemTotal / GIB) * 10) / 10 };
  }

  async function imageId(): Promise<string> {
    const image = await docker.call<{ Id: string }>('GET', `/images/${IMAGE}/json`).catch((error) => {
      if (missing(error))
        throw new ComputerError('image', 'The computer image is missing. Run ./install.sh on the server.');
      throw error;
    });
    return image.Id;
  }

  async function status() {
    try {
      const [about, image] = await Promise.all([
        machine(),
        imageId().then(
          () => true,
          () => false,
        ),
      ]);
      return { docker: true, image, machine: about };
    } catch {
      return { docker: false, image: false, machine: null };
    }
  }

  async function ensureVolume(name: string, labels: Record<string, string>) {
    const found = await docker
      .call<{ Labels: Record<string, string> | null }>('GET', `/volumes/${name}`)
      .catch((error) => {
        if (missing(error)) return null;
        throw error;
      });
    if (!found) await docker.call('POST', '/volumes/create', { Name: name, Labels: labels });
    else if (!ours(found.Labels))
      throw new ComputerError('not-ours', `The folder ${name} belongs to another installation`);
  }

  async function ensureNetwork(assistantId: string, labels: Record<string, string>) {
    const name = networkName(assistantId);
    const found = await docker
      .call<{ Labels: Record<string, string> | null }>('GET', `/networks/${name}`)
      .catch((error) => {
        if (missing(error)) return null;
        throw error;
      });
    if (found) {
      if (!ours(found.Labels))
        throw new ComputerError('not-ours', `The network ${name} belongs to another installation`);
      return;
    }
    const networks = await docker.call<{ IPAM: { Config: { Subnet?: string }[] | null } }[]>('GET', '/networks');
    const used = networks.flatMap((each) => (each.IPAM.Config ?? []).map((config) => config.Subnet ?? ''));
    const subnet = freeSubnet(used);
    if (!subnet) throw new ComputerError('no-room', 'No network address is free for another computer');
    await docker.call('POST', '/networks/create', {
      Name: name,
      Driver: 'bridge',
      CheckDuplicate: true,
      IPAM: { Config: [{ Subnet: subnet }] },
      Options: { 'com.docker.network.bridge.name': bridgeName(assistantId) },
      Labels: labels,
    });
  }

  async function waitReady(assistantId: string) {
    const until = Date.now() + READY_WAIT_MS;
    while (Date.now() < until) {
      const answer = await docker
        .exec(computerName(assistantId), ['test', '-e', '/tmp/.yana-ready'])
        .catch(() => ({ code: 1 }));
      if (answer.code === 0) return;
      await wait(250);
    }
    throw new ComputerError('not-ready', 'The computer did not finish starting within a minute');
  }

  // Starts are made one at a time, so that two cannot take the same last room on the server.
  let queue: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };

  async function ensure(assistantId: string, spec: Spec): Promise<void> {
    return oneAtATime(async () => {
      const image = await imageId();
      const specHash = createHash('sha256')
        .update(JSON.stringify([image, spec.spaceId, spec.cpus, spec.memoryGb, spec.timeZone]))
        .digest('hex')
        .slice(0, 16);
      let found = await inspect(assistantId);
      if (found?.State.Running) return waitReady(assistantId);
      // A stopped computer made from an older image, size or time zone is made again; its folders stay.
      if (found && found.Config.Labels?.[LABEL.spec] !== specHash) {
        await docker.call('DELETE', `/containers/${computerName(assistantId)}?force=1`).catch(ignoreMissing);
        found = null;
      }
      const [{ memoryGb: total }, awake] = await Promise.all([machine(), list()]);
      const used = awake
        .filter((each) => each.running && each.assistantId !== assistantId)
        .reduce((sum, each) => sum + each.memoryGb, 0);
      if (used + spec.memoryGb > total - RESERVED_GB)
        throw new ComputerError('no-room', 'There is no room on the server for another computer now');
      if (!found) {
        const owner = { [LABEL.installation]: installation, [LABEL.assistant]: assistantId };
        await ensureNetwork(assistantId, owner);
        await ensureVolume(homeVolume(assistantId), owner);
        await ensureVolume(sharedVolume(spec.spaceId), {
          [LABEL.installation]: installation,
          [LABEL.space]: spec.spaceId,
        });
        await docker.call('POST', `/containers/create?name=${computerName(assistantId)}`, {
          Image: image,
          Hostname: 'computer',
          Env: [`TZ=${spec.timeZone}`],
          Labels: {
            ...owner,
            [LABEL.space]: spec.spaceId,
            [LABEL.memory]: String(spec.memoryGb),
            [LABEL.spec]: specHash,
          },
          HostConfig: {
            NetworkMode: networkName(assistantId),
            Memory: Math.round(spec.memoryGb * GIB),
            // The same as the memory: no swap on top of it.
            MemorySwap: Math.round(spec.memoryGb * GIB),
            NanoCpus: Math.round(spec.cpus * 1e9),
            PidsLimit: 2048,
            ShmSize: GIB,
            CapDrop: ['NET_RAW'],
            // ping without NET_RAW; rootless Docker refuses a wider range.
            Sysctls: { 'net.ipv4.ping_group_range': '0 65535' },
            Mounts: [
              { Type: 'volume', Source: homeVolume(assistantId), Target: '/home/yana' },
              { Type: 'volume', Source: sharedVolume(spec.spaceId), Target: '/shared' },
            ],
            RestartPolicy: { Name: 'no' },
          },
        });
      }
      await docker.call('POST', `/containers/${computerName(assistantId)}/start`).catch((error) => {
        // 304: already running.
        if (!(error instanceof DockerError && error.status === 304)) throw error;
      });
      await waitReady(assistantId);
    });
  }

  async function stop(assistantId: string) {
    if (!(await inspect(assistantId))) return;
    await docker.call('POST', `/containers/${computerName(assistantId)}/stop?t=10`).catch((error) => {
      if (!(error instanceof DockerError && (error.status === 304 || error.status === 404))) throw error;
    });
  }

  // The container and its network; the home too unless `keepHome`.
  async function remove(assistantId: string, keepHome = false) {
    if (await inspect(assistantId))
      await docker.call('DELETE', `/containers/${computerName(assistantId)}?force=1`).catch(ignoreMissing);
    await removeIfOurs('networks', networkName(assistantId));
    if (!keepHome) await removeIfOurs('volumes', homeVolume(assistantId));
  }

  async function removeSpace(spaceId: string) {
    await removeIfOurs('volumes', sharedVolume(spaceId));
  }

  async function removeIfOurs(kind: 'networks' | 'volumes', name: string) {
    const found = await docker
      .call<{ Labels: Record<string, string> | null }>('GET', `/${kind}/${name}`)
      .catch((error) => {
        if (missing(error)) return null;
        throw error;
      });
    if (!found) return;
    if (!ours(found.Labels)) throw new ComputerError('not-ours', `${name} belongs to another installation`);
    await docker.call('DELETE', `/${kind}/${name}`).catch((error) => {
      if (missing(error)) return;
      if (error instanceof DockerError && error.status === 409)
        throw new ComputerError('busy', `${name} is still in use; it is removed on the next try`);
      throw error;
    });
  }

  async function one(assistantId: string): Promise<{ exists: boolean; running: boolean }> {
    const found = await inspect(assistantId);
    return { exists: Boolean(found), running: Boolean(found?.State.Running) };
  }

  return { status, list, one, ensure, stop, remove, removeSpace };
}

export type Computers = ReturnType<typeof computers>;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
