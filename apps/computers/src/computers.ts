import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import type { ComputerApp } from '@app/contracts';
import { type BrowserAnswer, type BrowserStep, pageBrowser, type SavedPdf } from './browser';
import { type Docker, DockerError } from './docker';
import { bridgeName, computerName, freeSubnet, homeVolume, IMAGE, LABEL, networkName, sharedVolume } from './names';
import { pressFacts } from './pay';
import { type Proof, proveRestricted } from './restricted';
import { fillFocused, stopLoading } from './secret';

// A failure the main server shows to people: `code` says which.
export class ComputerError extends Error {
  constructor(
    readonly code:
      | 'no-room'
      | 'image'
      | 'blocked'
      | 'catalog'
      | 'docker'
      | 'not-ready'
      | 'not-ours'
      | 'busy'
      | 'asleep'
      | 'lost'
      | 'network'
      | 'gone'
      | 'office-kind'
      | 'office-broken'
      | 'file',
    message: string,
  ) {
    super(message);
  }
}

export type Spec = { spaceId: string; cpus: number; memoryGb: number; timeZone: string };
export type ComputerState = { assistantId: string; spaceId: string; running: boolean };
// What a start did: already running, started, made new, or made again from a newer image (sudo installs gone).
export type EnsureResult = 'running' | 'started' | 'made' | 'replaced';
// One of the assistant's commands. `runId` names it, so that Stop can end it. `env` is the vault's variables for this
// command, by name: they go into its environment only, never to a file, a command line or a log.
export type RunSpec = {
  runId: string;
  command: string;
  cwd: string;
  timeoutSeconds: number;
  // Goes on as a background job when it is not done after `timeoutSeconds`, for at most JOB_SECONDS.
  job?: boolean;
  timeZone: string;
  env?: Record<string, string>;
};
// A plugin's program: an npm (`npx`) or PyPI (`uvx`) package at an exact version, the command of it to run when that is
// not its main one, and its arguments. `env` (its keys) goes into its environment only.
export type ProgramSpec = {
  runner: 'npx' | 'uvx';
  package: string;
  bin?: string;
  args: string[];
  env: Record<string, string>;
  timeZone: string;
};
// What it did: its exit code, its output (stdout and stderr together; the middle of a long one left out, with
// `outputBytes` saying how long it was), the folder it ended in (null when it left with `exit`), and what ended it: itself,
// its time limit, Stop, or more than 50 MB of output.
// A request of the file tools: `op` and its fields, with the folder that relative paths start from.
export type FileRequest = { op: string; cwd: string; timeZone: string } & Record<string, unknown>;

// The environment of what runs as yana: its home, and programs installed for it (pip --user, uv tool, pipx) found.
const userEnv = (timeZone: string) => [
  'HOME=/home/yana',
  'USER=yana',
  'LANG=C.UTF-8',
  'TERM=dumb',
  'DISPLAY=:1',
  'PATH=/home/yana/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/games',
  `TZ=${timeZone}`,
];

// The class of each app's windows, and the command that starts it.
const APPS: Record<ComputerApp, [string, string]> = {
  browser: ['^(google-chrome|chromium)', 'yana-page front'],
  files: ['^pcmanfm$', 'pcmanfm'],
  editor: ['^mousepad$', 'mousepad'],
  terminal: ['^xterm$', 'xterm'],
};
// Only a window on a desktop is one that a person sees or has minimized; the others belong to the app's inside. One that
// is just closing is gone a moment later, and its app is started again.
const OPEN_APP = `
there() { [ "$(xdotool get_desktop_for_window "$1" 2>/dev/null || echo -1)" -ge 0 ]; }
front() {
  for window in $(xdotool search --class "$1" 2>/dev/null); do
    there "$window" && xdotool windowactivate "$window" 2>/dev/null && sleep 0.3 && there "$window" && return
  done
  return 1
}
front "$1" && exit
for start in 1 2 3; do
  setsid $2 >/dev/null 2>&1 </dev/null &
  for wait in $(seq 24); do sleep 0.25; front "$1" && exit; done
done
exit 1`;

// `running`: it was not done in its time and goes on as a job, named by its `runId`.
export type RunEnd = 'done' | 'timedout' | 'stopped' | 'toolarge' | 'running';
export type RunResult = { code: number; output: string; outputBytes: number; cwd: string | null; ended: RunEnd };
const ENDS = new Set<string>(['done', 'timedout', 'stopped', 'toolarge', 'running']);
// How long a background job may run in all.
const JOB_SECONDS = 24 * 3600;
// How a background job is. `lost`: the computer restarted under it.
export type JobState = { id: string; state: RunEnd | 'lost'; code: number; outputBytes: number };
export type JobRequest = { op: 'state' | 'read' | 'stop' | 'remove'; ids: string[] };
// The end of a job's output that a read gives.
const JOB_READ_BYTES = 100_000;

// The largest file that a computer gives.
export const MAX_TAKEN_BYTES = 100 * 1024 * 1024;
const TAKE_MS = 300_000;
// A file that the person downloads has no such limits: it ends when nothing moved for this long.
const TAKE_IDLE_MS = 60_000;
const RECENT_FILES = 30;
const RECENT_SECONDS = 10;
const recentScript = readFileSync(new URL('../reader/recent.py', import.meta.url), 'utf8');
const takeScript = readFileSync(new URL('../reader/take.py', import.meta.url), 'utf8');
const giveScript = readFileSync(new URL('../reader/give.py', import.meta.url), 'utf8');

const GIB = 1024 ** 3;
// Memory kept back for Yana itself and the system.
const RESERVED_GB = 2;
const READY_WAIT_MS = 60_000;

type Inspect = {
  Id: string;
  Image: string;
  State: { Running: boolean; ExitCode?: number };
  Config: { Labels: Record<string, string> | null };
  HostConfig?: { Memory?: number };
};
type Summary = { Id: string; State: string; Labels: Record<string, string> };

const PROOF_FAILED: Record<Exclude<Proof, 'restricted'>, string> = {
  reached:
    'Computers do not start: the rule that keeps them off this server’s private network does not work. On the server, in Yana’s folder, run: sudo ./scripts/restrict-computers.sh on',
  'no-internet':
    'Computers do not start: their network does not reach the internet, so the rule that keeps them off the private network could not be checked.',
  'no-listener':
    'Computers do not start: the rule that keeps them off this server’s private network could not be checked.',
};

const missing = (error: unknown) => error instanceof DockerError && error.status === 404;
const ignoreMissing = (error: unknown) => {
  if (!missing(error)) throw error;
};

export function computers(
  docker: Docker,
  installation: string,
  wait = (ms: number) => sleep(ms),
  // `httpSecrets`: for tests, a page on the computer itself (127.0.0.1) may take a vault value without HTTPS.
  // `restricted`: no computer starts until it is proven that the server's rules keep computers off its private network;
  // `prove`: the proof, for tests.
  options: { httpSecrets?: boolean; restricted?: boolean; prove?: () => Promise<Proof> } = {},
) {
  const prove = options.prove ?? (() => proveRestricted(docker, installation));
  // Only a success is remembered, for an hour: the rules may be taken away later, as by a reload of the firewall.
  let provenUntil = options.restricted ? 0 : Number.POSITIVE_INFINITY;
  async function needProof() {
    if (Date.now() < provenUntil) return;
    const proof = await prove();
    if (proof !== 'restricted') throw new ComputerError('network', PROOF_FAILED[proof]);
    provenUntil = Date.now() + 3_600_000;
  }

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
    for (let poll = 0; Date.now() < until; poll++) {
      const answer = await docker
        .exec(computerName(assistantId), ['test', '-e', '/tmp/.yana-ready'])
        .catch(() => ({ code: 1 }));
      if (answer.code === 0) return;
      // A computer that ended while starting fails at once, not after a minute.
      if (poll % 4 === 3 && !(await inspect(assistantId))?.State.Running)
        throw new ComputerError('not-ready', 'The computer stopped while it was starting');
      await wait(250);
    }
    await stop(assistantId).catch(() => {});
    throw new ComputerError('not-ready', 'The computer did not finish starting within a minute');
  }

  // The memory that awake computers other than this one hold, in GB.
  async function memoryInUse(assistantId: string) {
    const awake = (await list()).filter((each) => each.running && each.assistantId !== assistantId);
    const sizes = await Promise.all(awake.map((each) => inspect(each.assistantId).catch(() => null)));
    return sizes.reduce((sum, found) => sum + (found?.HostConfig?.Memory ?? 0) / GIB, 0);
  }

  // Starts are made one at a time, so that two cannot take the same last room on the server.
  let queue: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };

  async function ensure(assistantId: string, spec: Spec): Promise<EnsureResult> {
    return oneAtATime(async () => {
      const image = await imageId();
      // Only a newer image (a Yana update) or another space makes a stopped computer again. A new size is applied to
      // the same container, so programs installed with sudo stay. The time zone is set when the computer is made.
      const specHash = createHash('sha256')
        .update(JSON.stringify([image, spec.spaceId]))
        .digest('hex')
        .slice(0, 16);
      const found = await inspect(assistantId);
      if (found?.State.Running) {
        await waitReady(assistantId);
        return 'running';
      }
      const [{ memoryGb: total }, used] = await Promise.all([machine(), memoryInUse(assistantId)]);
      if (used + spec.memoryGb > total - RESERVED_GB)
        throw new ComputerError('no-room', 'There is no room on the server for another computer now');
      await needProof();
      const limits = {
        Memory: Math.round(spec.memoryGb * GIB),
        // The same as the memory: no swap on top of it.
        MemorySwap: Math.round(spec.memoryGb * GIB),
        NanoCpus: Math.round(spec.cpus * 1e9),
      };
      let result: EnsureResult = 'started';
      if (found && found.Config.Labels?.[LABEL.spec] !== specHash) {
        await docker.call('DELETE', `/containers/${computerName(assistantId)}?force=1`).catch(ignoreMissing);
        result = 'replaced';
      } else if (found) {
        await docker.call('POST', `/containers/${computerName(assistantId)}/update`, limits);
      } else result = 'made';
      if (result !== 'started') {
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
          Labels: { ...owner, [LABEL.space]: spec.spaceId, [LABEL.spec]: specHash },
          HostConfig: {
            NetworkMode: networkName(assistantId),
            ...limits,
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
      return result;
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

  // Runs a command on a running computer and waits for it. When `signal` aborts (Stop in the chat), the command and
  // everything it started are ended, and what it printed so far comes back.
  async function run(assistantId: string, spec: RunSpec, signal?: AbortSignal): Promise<RunResult> {
    const name = computerName(assistantId);
    const stop = () => void docker.exec(name, ['yana-run-stop', spec.runId]).catch(() => {});
    signal?.addEventListener('abort', stop, { once: true });
    try {
      if (!(await inspect(assistantId))?.State.Running)
        throw new ComputerError('asleep', 'The computer is not running');
      // Stopped before it began: the runner ends it as it starts.
      if (signal?.aborted) stop();
      // From here the command may have run: a failure says that its result is unknown, not that it did not run.
      let answer: { code: number; output: string };
      try {
        answer = await docker.exec(
          name,
          [
            'yana-run',
            spec.runId,
            spec.cwd,
            String(spec.timeoutSeconds),
            spec.command,
            ...(spec.job ? [String(JOB_SECONDS)] : []),
          ],
          {
            user: 'yana',
            // The computer's own names come last, so that no vault variable takes their place.
            env: [
              ...Object.entries(spec.env ?? {}).map(([key, value]) => `${key}=${value}`),
              ...userEnv(spec.timeZone),
            ],
            // The runner is silent until the command ends; a minute more for the end of a stopped one.
            timeoutMs: (spec.timeoutSeconds + 60) * 1000,
          },
        );
        return parseRun(answer.output);
      } catch (error) {
        throw new ComputerError(
          'lost',
          `Its result did not come back: ${error instanceof Error ? error.message : error}`,
        );
      }
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }

  // The background jobs of a computer: how they are, the end of one's output, stop, and removal of what is kept of ended
  // ones. A computer that is not running has none: `asleep`.
  async function jobs(assistantId: string, request: JobRequest): Promise<{ jobs: JobState[]; output?: string }> {
    const name = computerName(assistantId);
    if (!(await inspect(assistantId))?.State.Running) throw new ComputerError('asleep', 'The computer is not running');
    const asYana = async (args: string[]) =>
      (await docker.exec(name, ['yana-job', ...args], { user: 'yana', timeoutMs: 30_000 })).output;
    if (request.op === 'stop') for (const id of request.ids) await docker.exec(name, ['yana-run-stop', id]);
    if (request.op === 'remove') {
      await asYana(['remove', ...request.ids]);
      return { jobs: [] };
    }
    const text = await asYana(
      request.op === 'read' ? ['read', request.ids[0] ?? '', String(JOB_READ_BYTES)] : ['state', ...request.ids],
    );
    const lines = request.op === 'read' ? [text.slice(0, text.indexOf('\n'))] : text.trim().split('\n');
    const found = lines.map((line): JobState => {
      const [id = '', state = '', code, size] = line.split(' ');
      if (!request.ids.includes(id) || !(ENDS.has(state) || state === 'lost'))
        throw new ComputerError('docker', `The computer gave no answer: ${line.slice(0, 200)}`);
      return { id, state: state as JobState['state'], code: Number(code), outputBytes: Number(size) };
    });
    return { jobs: found, ...(request.op === 'read' && { output: text.slice(text.indexOf('\n') + 1) }) };
  }

  // One of the file tools (yana-file in the image), as yana. Its answer is the program's JSON: `ok` with the result, or
  // `ok: false` with `error` and `message`.
  async function file(assistantId: string, request: FileRequest): Promise<Record<string, unknown>> {
    if (!(await inspect(assistantId))?.State.Running) throw new ComputerError('asleep', 'The computer is not running');
    const { timeZone, ...rest } = request;
    const answer = await docker.exec(computerName(assistantId), ['yana-file', JSON.stringify(rest)], {
      user: 'yana',
      env: userEnv(timeZone),
      // An Office file is first made a PDF.
      timeoutMs: request.op === 'look' ? 120_000 : 60_000,
    });
    try {
      return JSON.parse(answer.output) as Record<string, unknown>;
    } catch {
      throw new ComputerError('docker', `The computer gave no answer: ${answer.output.slice(0, 300)}`);
    }
  }

  // One ordinary file of the assistant's home or the shared folder: its size, and its bytes as they are read. Destroying
  // the stream ends the read. The size is what the file had when it was opened: the caller counts the bytes.
  // `whole`: of any size, for the person's download.
  async function take(assistantId: string, path: string, whole = false): Promise<{ size: number; content: Readable }> {
    const most = whole ? Number.MAX_SAFE_INTEGER : MAX_TAKEN_BYTES;
    if (!(await inspect(assistantId))?.State.Running) throw new ComputerError('asleep', 'The computer is not running');
    const { stream, ended } = await docker.command(computerName(assistantId), [
      'python3',
      '-I',
      '-c',
      takeScript,
      path,
      String(most),
    ]);
    const timer = setTimeout(() => stream.destroy(), whole ? TAKE_IDLE_MS : TAKE_MS);
    stream.once('close', () => clearTimeout(timer));
    let head: Buffer = Buffer.alloc(0);
    while (!head.includes(10)) {
      const part = await nextPart(stream);
      if (!part || head.length > 100_000) {
        stream.destroy();
        const problem = part ? 'no first line' : (await ended()).problem;
        throw new ComputerError('docker', `The computer did not give the file: ${problem.slice(-300)}`);
      }
      head = Buffer.concat([head, part]);
    }
    const line = head.indexOf(10);
    // The computer is the assistant's: what it says about the file is checked here again.
    let said: { size?: unknown; error?: unknown } | null = null;
    try {
      said = JSON.parse(head.subarray(0, line).toString());
    } catch {}
    const size = Number(said?.size);
    if (typeof said?.size !== 'number' || !Number.isInteger(size) || size < 0 || size > most) {
      stream.destroy();
      if (typeof said?.error === 'string') throw new ComputerError('file', said.error.slice(0, 5_000));
      throw new ComputerError('docker', 'The computer did not give the file');
    }
    if (line + 1 < head.length) stream.unshift(head.subarray(line + 1));
    if (!whole) return { size, content: stream };
    const content = Readable.from(
      (async function* () {
        for await (const part of stream) {
          timer.refresh();
          yield part;
        }
      })(),
      { objectMode: false },
    );
    content.once('close', () => stream.destroy());
    return { size, content };
  }

  // The newest files of the assistant's home and the shared folder, for the person. `partial`: not every folder was
  // looked at in time.
  async function recent(assistantId: string): Promise<{ files: RecentFile[]; partial: boolean }> {
    if (!(await inspect(assistantId))?.State.Running) throw new ComputerError('asleep', 'The computer is not running');
    const { output } = await docker.exec(
      computerName(assistantId),
      ['python3', '-I', '-c', recentScript, String(RECENT_FILES), String(RECENT_SECONDS)],
      { user: 'yana', timeoutMs: (RECENT_SECONDS + 20) * 1000 },
    );
    let said: { files?: unknown; partial?: unknown } | null = null;
    try {
      said = JSON.parse(output);
    } catch {}
    // The computer is the assistant's: what it says is checked here again.
    if (!Array.isArray(said?.files))
      throw new ComputerError('docker', `The computer did not list its files: ${output.slice(-300)}`);
    const ok = (each: Partial<RecentFile> | null): each is RecentFile =>
      typeof each?.path === 'string' &&
      /^\/(home\/yana|shared)\/./.test(each.path) &&
      Number.isSafeInteger(each.size) &&
      Number.isSafeInteger(each.changed);
    return { files: said.files.filter(ok).slice(0, RECENT_FILES), partial: said.partial === true };
  }

  // Puts a copy of one of the person's files in ~/Files, read-only, in the place of the copy named `old`; gives the name
  // it has there. The content ends early when the caller leaves: nothing of it stays then.
  async function give(
    assistantId: string,
    { name, old, size }: { name: string; old: string; size: number },
    content: AsyncIterable<Uint8Array>,
  ): Promise<{ name: string }> {
    if (!(await inspect(assistantId))?.State.Running) throw new ComputerError('asleep', 'The computer is not running');
    const { stream, ended } = await docker.command(computerName(assistantId), [
      ...['python3', '-I', '-c', giveScript],
      ...['put', name, old, String(size)],
    ]);
    const timer = setTimeout(() => stream.destroy(), TAKE_MS);
    let said = '';
    let over = false;
    stream.on('data', (part: Buffer) => {
      said = (said + part.toString()).slice(0, 10_000);
    });
    const done = new Promise<void>((resolve) => {
      for (const event of ['end', 'close'])
        stream.once(event, () => {
          over = true;
          resolve();
        });
    });
    try {
      for await (const part of content) {
        // It ended before all came, as on a full disk: its line says why.
        if (over) break;
        if (!stream.write(part))
          await Promise.race([new Promise<void>((resolve) => stream.once('drain', resolve)), done]);
      }
      await done;
    } finally {
      clearTimeout(timer);
      stream.destroy();
    }
    let answer: { name?: unknown; error?: unknown } | null = null;
    try {
      answer = JSON.parse(said);
    } catch {}
    if (typeof answer?.error === 'string') throw new ComputerError('file', answer.error.slice(0, 5_000));
    if (typeof answer?.name !== 'string')
      throw new ComputerError('docker', `The computer did not take the file: ${(await ended()).problem.slice(-300)}`);
    return { name: answer.name };
  }

  // Removes such copies, by their names in ~/Files.
  async function drop(assistantId: string, names: string[]): Promise<void> {
    if (!(await inspect(assistantId))?.State.Running) throw new ComputerError('asleep', 'The computer is not running');
    const { code, output } = await docker.exec(
      computerName(assistantId),
      ['python3', '-I', '-c', giveScript, 'drop', ...names],
      { user: 'yana' },
    );
    if (code !== 0) throw new ComputerError('docker', `The copies were not removed: ${output.slice(-300)}`);
  }

  // Chrome is not started with the computer: whoever looks at a screen with no window in front finds Chrome there,
  // started now (and given a moment to draw). With a window in front (a program the assistant opened, or Chrome
  // itself) nothing is started, so that Chrome does not cover it. A failure is left to the call that follows.
  async function browserUp(assistantId: string): Promise<void> {
    try {
      const answer = await docker.exec(
        computerName(assistantId),
        ['sh', '-c', 'xdotool getactivewindow getwindowname >/dev/null 2>&1 || exec yana-page front'],
        { user: 'yana', env: ['DISPLAY=:1'], timeoutMs: 30_000 },
      );
      if (JSON.parse(answer.output).started) await wait(1500);
    } catch {}
  }

  // Opens an app on the screen for the person, or brings its window to the front, also a minimized one.
  async function openApp(assistantId: string, app: ComputerApp): Promise<void> {
    if (!(await inspect(assistantId))?.State.Running) throw new ComputerError('asleep', 'The computer is not running');
    const { code } = await docker.exec(computerName(assistantId), ['sh', '-c', OPEN_APP, 'sh', ...APPS[app]], {
      user: 'yana',
      // The computer has the person's time zone already.
      env: userEnv('').filter((each) => !each.startsWith('TZ=')),
      timeoutMs: 60_000,
    });
    if (code !== 0) throw new ComputerError('docker', 'The app did not open');
  }

  // Closes a Chrome that nothing has used for a while (yana-page close): it saves its profile and opens its tabs again
  // at its next start. Not while it downloads. An image without the command closes nothing.
  async function closeBrowser(assistantId: string): Promise<{ closed: boolean; downloading: boolean }> {
    if (!(await inspect(assistantId))?.State.Running) throw new ComputerError('asleep', 'The computer is not running');
    const answer = await docker.exec(computerName(assistantId), ['yana-page', 'close'], {
      user: 'yana',
      timeoutMs: 30_000,
    });
    try {
      const said = JSON.parse(answer.output) as { closed?: unknown; downloading?: unknown };
      return { closed: said.closed === true, downloading: said.downloading === true };
    } catch {
      return { closed: false, downloading: false };
    }
  }

  // The assistant's mouse and keyboard (yana-screen in the image), as yana: its actions done in order, then a picture of
  // the screen. The program's answer: `ok` with `picture` (PNG, base64), `width`, `height` and `title`, or `ok: false`.
  async function screenAct(assistantId: string, request: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!(await inspect(assistantId))?.State.Running) throw new ComputerError('asleep', 'The computer is not running');
    await browserUp(assistantId);
    const answer = await docker.exec(computerName(assistantId), ['yana-screen', JSON.stringify(request)], {
      user: 'yana',
      env: userEnv('UTC'),
      timeoutMs: 90_000,
    });
    try {
      return JSON.parse(answer.output) as Record<string, unknown>;
    } catch {
      throw new ComputerError('docker', `The screen gave no answer: ${answer.output.slice(0, 300)}`);
    }
  }

  // PDFs each computer's browser saved, by address, so that reading one again names its copy.
  const savedPdfs = new Map<string, Map<string, SavedPdf>>();
  // ~/Downloads of each computer as its last browser call left it.
  const seenDownloads = new Map<string, { files?: Map<string, number> }>();
  const typedValues = new Map<string, Map<string, number>>();

  // The assistant's browser tools on the computer's Chrome (yana-page in the image, as yana): open an address, read the
  // page, act on it, or work with its tabs. agent-browser's commands go on standard input.
  async function browser(
    assistantId: string,
    request:
      | { tool: 'open'; url: string; trust?: string }
      | { tool: 'read'; query?: string }
      | { tool: 'act'; steps: BrowserStep[] }
      | { tool: 'tabs'; action: 'list' | 'switch' | 'close'; tab?: string },
  ): Promise<BrowserAnswer> {
    if (!(await inspect(assistantId))?.State.Running) throw new ComputerError('asleep', 'The computer is not running');
    const container = computerName(assistantId);
    const json = async (command: string, timeoutMs: number, input?: string) => {
      const output =
        input === undefined
          ? (await docker.exec(container, ['yana-page', command], { user: 'yana', timeoutMs })).output
          : await docker.pipe(container, ['yana-page', command], input, { timeoutMs });
      try {
        return JSON.parse(output);
      } catch {
        throw new ComputerError('docker', `The browser gave no answer: ${output.slice(0, 300)}`);
      }
    };
    const saved = savedPdfs.get(assistantId) ?? new Map<string, SavedPdf>();
    savedPdfs.set(assistantId, saved);
    const downloadsSeen = seenDownloads.get(assistantId) ?? {};
    seenDownloads.set(assistantId, downloadsSeen);
    const typed = typedValues.get(assistantId) ?? new Map<string, number>();
    typedValues.set(assistantId, typed);
    const page = pageBrowser({
      secret: (targetId, fill) =>
        fillFocused(() => docker.tunnel(container, ['node', '/usr/local/lib/yana/pipe.js', '9222']), targetId, fill, {
          http: options.httpSecrets,
        }),
      press: (targetId, by) =>
        pressFacts(() => docker.tunnel(container, ['node', '/usr/local/lib/yana/pipe.js', '9222']), targetId, by),
      saved,
      typed,
      downloadsSeen,
      front: () => json('front', 45_000),
      restart: () => json('restart', 45_000),
      stop: (targetId) =>
        stopLoading(() => docker.tunnel(container, ['node', '/usr/local/lib/yana/pipe.js', '9222']), targetId),
      certificate: async (host, port) =>
        JSON.parse((await docker.exec(container, ['yana-page', 'certificate', host, port], { user: 'yana' })).output),
      trust: async (host, port, key) =>
        JSON.parse(
          (await docker.exec(container, ['yana-page', 'trust', host, port, key], { user: 'yana', timeoutMs: 45_000 }))
            .output,
        ),
      files: (paths) => json('files', 15_000, JSON.stringify(paths ?? [])),
      batch: async (commands, options) => {
        const output = await docker.pipe(
          container,
          ['yana-page', 'batch', ...(options?.bail ? ['--bail'] : [])],
          JSON.stringify(commands),
          { timeoutMs: 90_000 },
        );
        let answer: unknown;
        try {
          answer = JSON.parse(output);
        } catch {
          throw new Error(`The browser gave no answer: ${output.slice(0, 300)}`);
        }
        if (!Array.isArray(answer))
          throw new Error(String((answer as { error?: string })?.error ?? 'The browser gave no answer'));
        return answer;
      },
    });
    if (request.tool === 'open') return page.open(request.url, request.trust);
    if (request.tool === 'read') return page.read(request.query);
    if (request.tool === 'tabs') return page.tabs(request.action, request.tab);
    return page.act(request.steps);
  }

  // The person's view of the screen: a byte stream to the computer's VNC server.
  async function screen(assistantId: string) {
    if (!(await inspect(assistantId))?.State.Running) throw new ComputerError('asleep', 'The computer is not running');
    // Not waited for: the view opens at once, and Chrome shows a moment later.
    void browserUp(assistantId);
    return docker.tunnel(computerName(assistantId), ['node', '/usr/local/lib/yana/pipe.js', '5900']);
  }

  // Starts a plugin's program: a byte stream to its stdin and from its stdout. It ends with the stream.
  async function program(assistantId: string, spec: ProgramSpec) {
    if (!(await inspect(assistantId))?.State.Running) throw new ComputerError('asleep', 'The computer is not running');
    const command =
      spec.runner === 'npx'
        ? ['npx', '-y', ...(spec.bin ? ['--package', spec.package, '--', spec.bin] : ['--', spec.package])]
        : ['uvx', '--from', spec.package.replace('@', '=='), spec.bin ?? spec.package.replace(/[[@].*$/, '')];
    return docker.tunnel(
      computerName(assistantId),
      ['node', '/usr/local/lib/yana/program.js', ...command, ...spec.args],
      { env: [...Object.entries(spec.env).map(([key, value]) => `${key}=${value}`), ...userEnv(spec.timeZone)] },
    );
  }

  // The screen's two passwords, new at each start: control, and watch only.
  async function screenPasswords(assistantId: string): Promise<{ control: string; watch: string }> {
    if (!(await inspect(assistantId))?.State.Running) throw new ComputerError('asleep', 'The computer is not running');
    const answer = await docker.exec(computerName(assistantId), ['cat', '/run/yana-screen'], { user: 'root' });
    const [control, watch] = answer.output.trim().split(' ');
    if (answer.code !== 0 || !control || !watch)
      throw new ComputerError('not-ready', "The computer's screen is not ready; restart the computer");
    return { control, watch };
  }

  async function one(assistantId: string): Promise<{ exists: boolean; running: boolean }> {
    const found = await inspect(assistantId);
    return { exists: Boolean(found), running: Boolean(found?.State.Running) };
  }

  return {
    status,
    list,
    one,
    ensure,
    stop,
    remove,
    removeSpace,
    run,
    file,
    take,
    recent,
    give,
    drop,
    screen,
    program,
    jobs,
    screenAct,
    screenPasswords,
    openApp,
    browser,
    closeBrowser,
  };
}

// `changed`: when it last changed or came, in milliseconds.
export type RecentFile = { path: string; size: number; changed: number };
export type Computers = ReturnType<typeof computers>;

// The runner's answer: four lines, then the output (whole, or its first and last 200,000 bytes).
export function parseRun(text: string): RunResult {
  const lines = text.split('\n');
  const [code, ended, size, cwd] = lines.slice(0, 4);
  if (lines.length < 5 || !/^\d+$/.test(code ?? '') || !ENDS.has(ended ?? ''))
    throw new Error('The computer gave no result for the command');
  const outputBytes = Number(size);
  let output = lines.slice(4).join('\n');
  if (outputBytes > 400_000) {
    const bytes = Buffer.from(output);
    const left = outputBytes - 400_000;
    output = `${bytes.subarray(0, 200_000).toString()}\n[… ${left} bytes left out …]\n${bytes.subarray(200_000).toString()}`;
  }
  return {
    code: Number(code),
    output,
    outputBytes,
    cwd: cwd || null,
    ended: ended as RunEnd,
  };
}

// What the stream gives next; null when it has ended.
async function nextPart(stream: Readable): Promise<Buffer | null> {
  for (;;) {
    const part = stream.read() as Buffer | null;
    if (part || stream.readableEnded || stream.destroyed) return part;
    await new Promise<void>((resolve) => {
      const done = () => {
        for (const event of ['readable', 'end', 'close']) stream.off(event, done);
        resolve();
      };
      for (const event of ['readable', 'end', 'close']) stream.on(event, done);
    });
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
