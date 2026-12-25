import { ComputerError } from './computers';
import { type Docker, DockerError, demux } from './docker';

// Starts the updater of a newer version of Yana, as scripts/update.sh does, and tells how it went. The updater replaces
// this service too, so everything is read from its container.

// `result`: the word after RESULT (scripts/updater/update.sh); null when the updater was stopped before it ended.
export type UpdateState = { version: string; running: boolean; result: string | null };

const VERSION = /^\d+\.\d+\.\d+$/;
export const isVersion = (value: unknown): value is string => typeof value === 'string' && VERSION.test(value);
// These left nothing behind. After any other word, also one that only a later updater knows, the state of the update is
// still there, and only its own container can go on with it.
const FINISHED = [
  'updated',
  'back',
  'source',
  'version',
  'busy',
  'restore',
  'space',
  'database',
  'download',
  'unfinished',
  'start',
];
const isHeld = (state: UpdateState) => state.running || !FINISHED.includes(state.result ?? '');

type Inspected = {
  State: { Status: string };
  Config: { Image: string; Labels: Record<string, string> | null };
  Mounts: { Source: string; Destination: string }[];
};

// `self`: this service's own container. `socket`: where Docker's socket is in it.
export function updates(docker: Docker, self: string, socket: string) {
  const inspect = (name: string) =>
    docker.call<Inspected>('GET', `/containers/${name}/json`).catch((error) => {
      if (error instanceof DockerError && error.status === 404) return null;
      throw error;
    });

  // Everything comes from how this service was started, and nothing from the caller: the folder of Yana on the machine,
  // the machine's own path of the socket, and from where the images come.
  async function installation() {
    const me = await inspect(self);
    const labels = me?.Config.Labels ?? {};
    const folder = labels['com.docker.compose.project.working_dir'];
    const project = labels['com.docker.compose.project'];
    const from = /^(.+)\/yana-computers@sha256:[0-9a-f]+$/.exec(me?.Config.Image ?? '')?.[1];
    const mounted = me?.Mounts.find((mount) => mount.Destination === socket)?.Source;
    if (!folder || !project || !mounted) throw new Error('This service was not started by Docker Compose');
    return { folder, from, mounted, name: `${project}-updater` };
  }

  async function read(name: string): Promise<UpdateState | null> {
    const updater = await inspect(name);
    if (!updater) return null;
    const version = updater.Config.Image.split(':').at(-1) ?? '';
    // It never ran.
    if (updater.State.Status === 'created') return { version, running: false, result: 'start' };
    if (updater.State.Status !== 'exited') return { version, running: true, result: null };
    const log = demux(await docker.raw('GET', `/containers/${name}/logs?stdout=1&stderr=1&tail=100`));
    return { version, running: false, result: [...log.matchAll(/^RESULT (\w+)$/gm)].at(-1)?.[1] ?? null };
  }

  // While its updater is downloaded, there is no container to read.
  let starting: { version: string; result: string | null } | null = null;

  async function state(): Promise<UpdateState | null> {
    if (starting && starting.result === null) return { ...starting, running: true };
    const last = await read((await installation()).name);
    // It did not start here, but ./install.sh may have started one since.
    return starting && !(last && isHeld(last)) ? { ...starting, running: false } : last;
  }

  const updaterImage = (from: string | undefined, version: string) => `${from}/yana-updater:${version}`;

  async function begin(version: string, { folder, from, mounted, name }: Awaited<ReturnType<typeof installation>>) {
    const image = updaterImage(from, version);
    const old = await inspect(name);
    if (old) {
      // ./install.sh may have started one during the download.
      const last = await read(name);
      if (last && isHeld(last)) throw new Error('Another update was started');
      await docker.call('DELETE', `/containers/${name}`);
      if (old.Config.Image !== image) await docker.call('DELETE', `/images/${old.Config.Image}`).catch(() => undefined);
    }
    await docker.call('POST', `/containers/create?name=${name}`, {
      Image: image,
      Env: [`DIR=${folder}`],
      HostConfig: {
        Binds: [`${mounted}:/var/run/docker.sock`, `${folder}:${folder}`],
        RestartPolicy: { Name: 'unless-stopped' },
      },
    });
    await docker.call('POST', `/containers/${name}/start`);
  }

  // Returns at once. Whether the version is newer is checked by its updater.
  async function start(version: string): Promise<void> {
    if (starting && starting.result === null) throw new ComputerError('busy', 'An update runs already');
    const mine = { version, result: null as string | null };
    const before = starting;
    starting = mine;
    try {
      const here = await installation();
      if (!here.from) throw new ComputerError('not-ours', 'This Yana is built from its source');
      const last = await read(here.name);
      if (last && isHeld(last))
        throw new ComputerError('busy', last.running ? 'An update runs already' : 'An update did not finish');
      const fail = (result: string) => (error: unknown) => {
        console.error(`The updater did not start: ${error instanceof Error ? error.message : error}`);
        mine.result = result;
      };
      void docker.pull(updaterImage(here.from, version)).then(
        () =>
          begin(version, here).then(() => {
            starting = null;
          }, fail('start')),
        fail('download'),
      );
    } catch (error) {
      starting = before;
      throw error;
    }
  }

  // Forgets an update that ended.
  async function close(): Promise<void> {
    if (starting && starting.result === null) throw new ComputerError('busy', 'An update runs');
    starting = null;
    const { name } = await installation();
    const last = await read(name);
    if (!last) return;
    if (isHeld(last)) throw new ComputerError('busy', 'The update did not finish');
    await docker.call('DELETE', `/containers/${name}`);
  }

  return { state, start, close };
}

export type Updates = ReturnType<typeof updates>;
