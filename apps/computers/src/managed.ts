import {
  catalogBlocks,
  type ManagedCommand,
  type ManagedRoute,
  managedCatalog,
  managedImageBlocked,
  managedPolicy,
  sameManagedPolicy,
} from '@app/contracts';
import { ComputerError } from './computers';
import { type Docker, DockerError } from './docker';
import { bridgeName, freeSubnet, LABEL } from './names';
import { type Proof, proveRestricted } from './restricted';

type Options = {
  restricted: boolean;
  proof?: () => Promise<Proof>;
  download?: typeof fetch;
};
type Labels = Record<string, string>;
type Box = { Id: string; Config: { Labels: Labels }; State: { Running: boolean; Health?: { Status: string } } };
type Network = { Labels: Labels; Driver: string; Options: Record<string, string> };
const bridge = 'com.docker.network.bridge.name';
const release = 'yana.managed.image';
const catalogUrl = new URL('/plugins/catalog.json', 'https://cloud.yana-assistants.com');
const refused = () => new ComputerError('image', 'Managed package verification failed');

async function readCatalog(download: typeof fetch) {
  try {
    const response = await download(catalogUrl, {
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      cache: 'no-store',
    });
    if (response.status !== 200 || !response.body) throw refused();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > 5 * 1024 * 1024) throw refused();
      chunks.push(chunk);
    }
    const data = JSON.parse(Buffer.concat(chunks).toString()) as { format?: unknown; plugins?: unknown } | null;
    const blocked = data?.format === 1 && Array.isArray(data.plugins) ? catalogBlocks(data) : [];
    return { data, blocked };
  } catch {
    throw new ComputerError('catalog', 'Managed plugin catalog unavailable');
  }
}

// A running service may outlive the application server. Check it independently,
// even if its listing has disappeared. Stop by immutable ID in case it was replaced.
export async function stopBlocked(docker: Docker, installation: string, download: typeof fetch = fetch) {
  const filters = encodeURIComponent(
    JSON.stringify({ label: [`${LABEL.installation}=${installation}`, 'yana.managed'] }),
  );
  const rows = await docker.call<{ Id: string; Labels: Labels }[]>('GET', `/containers/json?filters=${filters}`);
  const ours = rows.filter(
    ({ Labels: labels }) => labels?.[LABEL.installation] === installation && labels['yana.managed'] && labels[release],
  );
  if (!ours.length) return;
  const { blocked } = await readCatalog(download);
  await Promise.all(
    ours.map(async ({ Id, Labels: labels }) => {
      const image = labels[release];
      if (image && managedImageBlocked(image, blocked)) await docker.call('POST', `/containers/${Id}/stop`);
    }),
  );
}

function ownership(installation: string, id: string, command: ManagedRoute | ManagedCommand): Labels {
  return {
    [LABEL.installation]: installation,
    'yana.managed': id,
    'yana.owner': command.owner,
    'yana.plugin': command.plugin,
  };
}
function check(expected: Labels, actual: Labels) {
  if (Object.entries(expected).some(([key, value]) => actual?.[key] !== value))
    throw new ComputerError('not-ours', 'Managed resource ownership mismatch');
}

export function managedStream(docker: Docker, installation: string) {
  return async (id: string, route: ManagedRoute) => {
    const box = await docker.call<Box>('GET', `/containers/yana-plugin-${id}/json`);
    const labels = box.Config.Labels;
    check({ ...ownership(installation, id, route), [release]: route.image }, labels);
    const port = labels['yana.managed.port'];
    if (
      !box.State.Running ||
      box.State.Health?.Status === 'unhealthy' ||
      !port ||
      !/^\d{4,5}$/.test(port) ||
      Number(port) < 1024 ||
      Number(port) > 65535
    )
      throw new ComputerError('asleep', 'Managed listener unavailable');
    // A cancelled SSE request closes exec's stdin. Quit even if the listener keeps sending.
    return docker.tunnel(box.Id, ['nc', '-q', '0', '127.0.0.1', port], { user: '10001:10001' });
  };
}

export function managed(docker: Docker, installation: string, options: Options) {
  async function inspect<T>(path: string) {
    try {
      return await docker.call<T>('GET', path);
    } catch (error) {
      if (error instanceof DockerError && error.status === 404) return null;
      throw error;
    }
  }
  async function run(id: string, command: ManagedCommand) {
    const name = `yana-plugin-${id}`;
    const volume = `${name}-data`;
    const network = `${name}-net`;
    const labels = ownership(installation, id, command);
    const box = await inspect<Box>(`/containers/${name}/json`);
    if (box) check(labels, box.Config.Labels);
    let running = box?.State.Running;
    const current = box?.Config.Labels[release];
    const stop = async () => {
      if (!running) return;
      await docker.call('POST', `/containers/${name}/stop`);
      running = false;
    };
    const unchanged = command.action === 'ensure' && running && current === command.image;
    const catalog =
      running && command.action === 'ensure'
        ? await readCatalog(options.download ?? fetch).catch((error) => {
            if (!unchanged) throw error;
            return null;
          })
        : null;
    if (catalog && current && managedImageBlocked(current, catalog.blocked)) {
      await stop();
      if (unchanged) throw new ComputerError('blocked', 'Managed release blocked');
    }
    if (command.action === 'status' || unchanged) {
      return {
        state: running ? 'running' : box ? 'stopped' : 'absent',
        image: current,
        port: box?.Config.Labels['yana.managed.port'],
        health: box?.State.Health?.Status,
      };
    }
    if (command.action === 'stop') {
      await stop();
      return { state: box ? 'stopped' : 'absent' };
    }
    const data = await inspect<{ Labels: Labels }>(`/volumes/${volume}`);
    const net = await inspect<Network>(`/networks/${network}`);
    if (data) check(labels, data.Labels);
    if (net) check(labels, net.Labels);
    const discard = async () => {
      if (!box) return;
      await stop();
      await docker.call('DELETE', `/containers/${name}`);
    };
    if (command.action === 'remove') {
      await discard();
      if (net) await docker.call('DELETE', `/networks/${network}`);
      if (data && command.deleteData) await docker.call('DELETE', `/volumes/${volume}`);
      return { state: 'absent' };
    }
    const { image, plugin } = command;
    const unsafe = () => new ComputerError('network', 'Managed plugins require proven network isolation');
    if (!options.restricted || (net && (net.Driver !== 'bridge' || net.Options?.[bridge] !== bridgeName(id))))
      throw unsafe();
    const info = await docker.call<{ SecurityOptions: string[] }>('GET', '/info');
    if (!Array.isArray(info.SecurityOptions) || info.SecurityOptions.some((s) => s.startsWith('name=rootless')))
      throw unsafe();
    const { data: file, blocked } = catalog ?? (await readCatalog(options.download ?? fetch));
    if (managedImageBlocked(image, blocked)) throw new ComputerError('blocked', 'Managed release blocked');
    const entry = managedCatalog(file)?.find((entry) => entry.id === plugin);
    if (
      !entry ||
      entry.hostServices?.required?.length ||
      !sameManagedPolicy(managedPolicy(entry), command.policy ?? { access: 'linked' })
    )
      throw refused();
    const pkg = entry.managed.packages[0];
    if (pkg.identifier !== image) throw refused();
    const port = new URL(pkg.transport.url).port;
    // Assistant computer proofs use their own names and bridge, and may run concurrently.
    const prove = options.proof ?? (() => proveRestricted(docker, `${installation}-m`));
    if ((await prove()) !== 'restricted') throw unsafe();
    await docker.pull(image);
    const pulled = await docker.call<{
      Id: string;
      RepoDigests: string[];
      Config: { Volumes?: object; Labels?: Labels };
    }>('GET', `/images/${image}/json`);
    if (
      !pulled.RepoDigests?.includes(image) ||
      !/^sha256:[a-f0-9]{64}$/.test(pulled.Id) ||
      Object.keys(pulled.Config.Volumes ?? {}).length ||
      Object.keys(pulled.Config.Labels ?? {}).some((key) => key.startsWith('yana.'))
    )
      throw refused();
    if (!data) await docker.call('POST', '/volumes/create', { Name: volume, Labels: labels });
    if (!net) {
      const all = await docker.call<{ IPAM: { Config: { Subnet?: string }[] | null } }[]>('GET', '/networks');
      const subnet = freeSubnet(all.flatMap((each) => (each.IPAM.Config ?? []).map((config) => config.Subnet ?? '')));
      if (!subnet) throw new ComputerError('no-room', 'No free managed network');
      await docker.call('POST', '/networks/create', {
        Name: network,
        Driver: 'bridge',
        CheckDuplicate: true,
        IPAM: { Config: [{ Subnet: subnet }] },
        Options: { [bridge]: bridgeName(id) },
        Labels: labels,
      });
    }
    await discard();
    // Reviewed images prepare /data for UID 10001. Docker initializes the new volume from that directory.
    await docker.call('POST', `/containers/create?name=${name}`, {
      Image: pulled.Id,
      User: '10001:10001',
      Labels: { ...labels, [release]: image, 'yana.managed.port': port },
      HostConfig: {
        NetworkMode: network,
        ReadonlyRootfs: true,
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges'],
        Memory: 512 * 1024 * 1024,
        MemorySwap: 512 * 1024 * 1024,
        NanoCpus: 1e9,
        PidsLimit: 128,
        Mounts: [{ Type: 'volume', Source: volume, Target: '/data' }],
        Tmpfs: { '/tmp': 'rw,nosuid,nodev,noexec,size=32m' },
        LogConfig: { Type: 'none' },
        RestartPolicy: { Name: 'no' },
      },
    });
    await docker.call('POST', `/containers/${name}/start`);
    return { state: 'running', image };
  }
  // Keep ownership checks and mutations together, including subnet selection.
  let queue = Promise.resolve();
  return (id: string, command: ManagedCommand) => {
    if (command.action === 'status') return run(id, command);
    const result = queue.then(() => run(id, command));
    queue = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}
