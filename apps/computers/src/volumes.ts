import type http from 'node:http';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ComputerError } from './computers';
import { type Docker, DockerError } from './docker';
import { homeVolume, IMAGE, LABEL, sharedVolume } from './names';

// The files of computers for a backup and a restore: an assistant's home or a space's shared folder, as a tar.gz. GNU
// tar does it in a helper container that has only that volume, and no network. It copies while a computer writes: a
// file that changes meanwhile may be half-changed, but the archive stays whole.

export type VolumeKind = 'home' | 'shared';
export type VolumeListed = { kind: VolumeKind; id: string };
export const isKind = (value: unknown): value is VolumeKind => value === 'home' || value === 'shared';

// Files that wait in a volume for the swap.
const LOADED = '.yana-restore-new';
// The same once the present files are gone: they are being moved into place.
const MOVING = '.yana-restore-moving';
const TAR = ['tar', '--acls', '--numeric-owner', '-C'];

const missing = (error: unknown) => error instanceof DockerError && error.status === 404;

export function volumes(docker: Docker, installation: string) {
  const nameOf = (kind: VolumeKind, id: string) => (kind === 'home' ? homeVolume(id) : sharedVolume(id));
  const ours = (labels: Record<string, string> | null | undefined) => labels?.[LABEL.installation] === installation;
  const labelled = (...labels: string[]) => encodeURIComponent(JSON.stringify({ label: labels }));

  async function list(): Promise<VolumeListed[]> {
    const { Volumes } = await docker.call<{ Volumes: { Labels: Record<string, string> | null }[] | null }>(
      'GET',
      `/volumes?filters=${labelled(`${LABEL.installation}=${installation}`)}`,
    );
    return (Volumes ?? []).flatMap(({ Labels }): VolumeListed[] => {
      const [assistant, space] = [Labels?.[LABEL.assistant], Labels?.[LABEL.space]];
      return assistant ? [{ kind: 'home', id: assistant }] : space ? [{ kind: 'shared', id: space }] : [];
    });
  }

  // Whether the volume is there; one of another installation is refused.
  async function found(kind: VolumeKind, id: string): Promise<boolean> {
    const name = nameOf(kind, id);
    try {
      const { Labels } = await docker.call<{ Labels: Record<string, string> | null }>('GET', `/volumes/${name}`);
      if (!ours(Labels)) throw new ComputerError('not-ours', `The folder ${name} belongs to another installation`);
      return true;
    } catch (error) {
      if (missing(error)) return false;
      throw error;
    }
  }

  // Waits until it is gone. Docker may be slow under load: it then answers late, or that the removal is in progress.
  const removeContainer = async (name: string) => {
    const until = Date.now() + 180_000;
    for (;;)
      try {
        await docker.call('DELETE', `/containers/${name}?force=1&v=1`);
      } catch (error) {
        if (missing(error)) return;
        if (Date.now() > until) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
  };

  // Removes helpers that an earlier end of this service left: they would hold their volumes.
  async function tidy(): Promise<void> {
    const left = await docker.call<{ Id: string }[]>(
      'GET',
      `/containers/json?all=1&filters=${labelled(`${LABEL.installation}=${installation}`, LABEL.helper)}`,
    );
    for (const { Id } of left) await removeContainer(Id);
  }

  // One helper at a time for a volume, and the newest call wins: it ends a copy that still runs. That copy's caller may
  // have gone without a sign, as when its container was removed, and it would wait for the rest for ever.
  const last = new Map<string, { stop: AbortController; ended: Promise<unknown> }>();
  function withHelper<T>(
    kind: VolumeKind,
    id: string,
    readOnly: boolean,
    work: (container: string, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const before = last.get(id);
    before?.stop.abort();
    const stop = new AbortController();
    const next = (before?.ended ?? Promise.resolve()).then(() => {
      stop.signal.throwIfAborted();
      return helper(kind, id, readOnly, (container) => work(container, stop.signal));
    });
    const mine = { stop, ended: next.catch(() => undefined) };
    last.set(id, mine);
    void mine.ended.then(() => {
      if (last.get(id) === mine) last.delete(id);
    });
    return next;
  }

  // Runs `work` with a helper that has the volume at /v. The helper goes in every case, and what runs in it too.
  async function helper<T>(
    kind: VolumeKind,
    id: string,
    readOnly: boolean,
    work: (container: string) => Promise<T>,
  ): Promise<T> {
    // Named after the volume: one that an earlier copy left goes first, also when Docker was slow to make or remove it.
    const name = `yana-copy-${kind}-${id}`;
    const create = () =>
      docker.call('POST', `/containers/create?name=${name}`, {
        Image: IMAGE,
        Entrypoint: ['sleep', 'infinity'],
        Cmd: [],
        User: 'root',
        Labels: { [LABEL.installation]: installation, [LABEL.helper]: kind },
        HostConfig: {
          NetworkMode: 'none',
          Memory: 512 * 1024 ** 2,
          PidsLimit: 64,
          Mounts: [{ Type: 'volume', Source: nameOf(kind, id), Target: '/v', ReadOnly: readOnly }],
        },
      });
    await removeContainer(name);
    await create()
      .catch(async (error) => {
        // Docker frees a name a moment after its container is gone.
        if (!(error instanceof DockerError && error.status === 409)) throw error;
        await removeContainer(name);
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        return create();
      })
      .catch((error) => {
        if (missing(error))
          throw new ComputerError('image', 'The computer image is missing. Run ./install.sh on the server.');
        throw error;
      });
    try {
      await docker.call('POST', `/containers/${name}/start`);
      return await work(name);
    } finally {
      // What was copied is good all the same. The next copy, or the next start of this service, removes it.
      await removeContainer(name).catch((error) =>
        console.error(`${name} was not removed: ${error instanceof Error ? error.message : error}`),
      );
    }
  }

  const run = async (container: string, script: string) => {
    const { code, output } = await docker.exec(container, ['sh', '-ec', script], { timeoutMs: 1_800_000 });
    if (code !== 0) throw new Error(`The files could not be put in place: ${output.trim().slice(-300)}`);
  };

  // Sends the volume's files. Ends the answer only when all of them are in it.
  async function content(kind: VolumeKind, id: string, to: http.ServerResponse): Promise<void> {
    if (!(await found(kind, id))) throw new ComputerError('gone', 'It has no files');
    await withHelper(kind, id, true, async (container, signal) => {
      const { stream, ended } = await docker.command(
        container,
        [...TAR, '/v', `--exclude=./${LOADED}`, `--exclude=./${MOVING}`, '-czf', '-', '.'],
        { user: 'root' },
      );
      to.writeHead(200, { 'content-type': 'application/gzip' });
      await pipeline(stream, to, { end: false, signal });
      const { code, problem } = await ended();
      // 1: a file changed while it was read.
      if (code !== 0 && code !== 1) throw new Error(`tar ended with ${code}: ${problem}`);
      to.end();
    });
  }

  // While a computer runs, its programs would keep the files that are about to go.
  async function needAsleep(kind: VolumeKind, id: string): Promise<void> {
    const label = kind === 'home' ? LABEL.assistant : LABEL.space;
    const awake = await docker.call<{ Id: string }[]>(
      'GET',
      `/containers/json?filters=${labelled(`${LABEL.installation}=${installation}`, `${label}=${id}`)}`,
    );
    if (awake.length > 0) throw new ComputerError('busy', 'A computer that uses these files is running');
  }

  // Unpacks files beside the present ones, in the volume itself. Makes the volume when there is none.
  async function load(kind: VolumeKind, id: string, from: Readable): Promise<void> {
    if (!(await found(kind, id)))
      await docker.call('POST', '/volumes/create', {
        Name: nameOf(kind, id),
        Labels: { [LABEL.installation]: installation, [kind === 'home' ? LABEL.assistant : LABEL.space]: id },
      });
    await needAsleep(kind, id);
    await withHelper(kind, id, false, async (container, signal) => {
      await run(container, `rm -rf /v/${LOADED}; mkdir /v/${LOADED}`);
      try {
        const { stream, ended } = await docker.command(container, [...TAR, `/v/${LOADED}`, '-xpzf', '-'], {
          user: 'root',
        });
        stream.resume();
        // When tar ends early, its own message says more than the broken stream.
        const broken = await pipeline(from, stream, { signal }).then(
          () => null,
          (error: Error) => error,
        );
        if (broken && from.errored) throw broken;
        const { code, problem } = await ended();
        if (code !== 0) throw new Error(`tar ended with ${code}: ${problem}`);
        if (broken) throw broken;
      } catch (error) {
        await run(container, `rm -rf /v/${LOADED}`).catch(() => {});
        throw error;
      }
    });
  }

  // Puts the loaded files in the place of the present ones, which are deleted. After a break in the middle, a second call
  // goes on where the first ended.
  async function swap(kind: VolumeKind, id: string): Promise<void> {
    if (!(await found(kind, id))) return;
    await needAsleep(kind, id);
    await withHelper(kind, id, false, (container) =>
      run(
        container,
        `cd /v
        if [ -d ${LOADED} ]; then
          find . -mindepth 1 -maxdepth 1 ! -name ${LOADED} -exec rm -rf {} +
          mv ${LOADED} ${MOVING}
        fi
        [ -d ${MOVING} ] || exit 0
        find ${MOVING} -mindepth 1 -maxdepth 1 -exec mv -t . {} +
        chown --reference=${MOVING} . ; chmod --reference=${MOVING} . ; rmdir ${MOVING}`,
      ),
    );
  }

  async function discard(kind: VolumeKind, id: string): Promise<void> {
    if (!(await found(kind, id))) return;
    await withHelper(kind, id, false, (container) => run(container, `rm -rf /v/${LOADED}`));
  }

  return { list, tidy, content, load, swap, discard };
}

export type Volumes = ReturnType<typeof volumes>;
