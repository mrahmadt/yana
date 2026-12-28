import http from 'node:http';
import type { Socket } from 'node:net';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import type {
  ComputerApp,
  ComputerFiles,
  ManagedCommand,
  ManagedRoute,
  StatusComputer,
  StatusPart,
  StatusStorage,
} from '@app/contracts';
import { type Said, say } from '@app/text';

// Calls the computer service (apps/computers) on Yana's internal network.

export class ComputerServiceError extends Error {
  constructor(
    // The service's own code (no-room, image, docker, not-ready, not-ours, busy) or unreachable.
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
  get said(): Said {
    return computerSaid(this.message);
  }
}

// The common failures of a computer, by their words: the service writes English only.
export const COMPUTER_FAILURES = [
  say('computers.notRunning'),
  say('computers.slowStart'),
  say('computers.unreachable'),
  say('computers.noRoom'),
];
export const computerSaid = (message: string): Said =>
  COMPUTER_FAILURES.find((said) => said.message === message) ?? { message };

export type ComputerStatus = { docker: boolean; image: boolean; machine: { cpus: number; memoryGb: number } | null };
export type ComputerListed = { assistantId: string; spaceId: string; running: boolean; memoryGb: number };
export type ComputerSpec = { spaceId: string; cpus: number; memoryGb: number; timeZone: string };
export type RunSpec = {
  runId: string;
  command: string;
  cwd: string;
  timeoutSeconds: number;
  // Goes on as a background job, named by `runId`, when it is not done after `timeoutSeconds`.
  job?: boolean;
  timeZone: string;
  // The vault's variables for this command, by name.
  env?: Record<string, string>;
};
export type RunResult = {
  code: number;
  output: string;
  outputBytes: number;
  cwd: string | null;
  ended: 'done' | 'timedout' | 'stopped' | 'toolarge' | 'running';
};
// How a background job is. `lost`: its computer restarted.
export type JobAnswer = {
  jobs: { id: string; state: RunResult['ended'] | 'lost'; code: number; outputBytes: number }[];
  // The end of the output, for `read`.
  output?: string;
};
export type JobOp = 'state' | 'read' | 'stop' | 'remove';

// What each computer and each part of Yana uses now.
export type ComputersUsage = {
  computers: (Pick<StatusComputer, 'assistantId' | 'cpus' | 'memory' | 'cpuLimit' | 'memoryLimit'> & {
    running: boolean;
  })[];
  parts: StatusPart[];
};

// The files of a computer (an assistant's home) or a space's shared folder.
export type VolumeRef = { kind: 'home' | 'shared'; id: string };

// An update of Yana that the computer service started, or ./install.sh. `result`: how it ended, a word of
// scripts/updater/update.sh; null while it runs and when it was stopped before its end.
export type UpdateState = { version: string; running: boolean; result: string | null };

export type ScreenAction = { action: string } & Record<string, unknown>;
export const DATE_FORMATS = [
  'DD/MM/YYYY',
  'MM/DD/YYYY',
  'YYYY/MM/DD',
  'DD-MM-YYYY',
  'MM-DD-YYYY',
  'YYYY-MM-DD',
  'DD.MM.YYYY',
  'DD MMM YYYY',
  'DD',
  'MM',
  'YYYY',
] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];
export type CardDetail = 'number' | 'expiry' | 'month' | 'year' | 'cvc' | 'name' | 'postal_code';
// A press that pays, as the computer service read it from the page (its pay.ts): the total in thousandths, with an ISO
// currency when Yana knows its sign.
export type Payment = {
  url: string;
  button: string;
  total: { shown: string; thousandths: number; currency: string | null } | null;
};
// The browser tools' requests and answers (the computer service's browser.ts).
export type BrowserStep =
  // `pay`: the payment that the person allowed this press to make.
  | { kind: 'click'; ref: string; pay?: Payment }
  | { kind: 'fill'; ref: string; text: string }
  | { kind: 'type'; ref: string; text: string }
  | { kind: 'press'; key: string; pay?: Payment }
  | { kind: 'upload'; ref: string; paths: string[] }
  | { kind: 'answer'; choice: 'ok' | 'cancel'; text?: string }
  // A value of the vault, typed by the computer service into the field; never written by the model.
  | {
      kind: 'secret';
      ref: string;
      value: string;
      sites: string[];
      hidden: boolean;
      code?: boolean;
      inFrames?: boolean;
      http?: boolean;
      card?: CardDetail;
      document?: { date?: DateFormat };
    };
export type BrowserRequest =
  // `trust`: the key of a device's own certificate that the person allowed for this address.
  | { tool: 'open'; url: string; trust?: string }
  | { tool: 'read'; query?: string }
  | { tool: 'act'; steps: BrowserStep[] }
  | { tool: 'tabs'; action: 'list' | 'switch' | 'close'; tab?: string };
export type BrowserTab = { id: string; title: string; url: string; front: boolean };
export type BrowserAnswer = {
  ok: boolean;
  url?: string;
  title?: string;
  page?: string;
  loading?: true;
  error?: string;
  completed?: number;
  uncertain?: boolean;
  targets?: ({ role: string; name: string; secret?: true } | null)[];
  started?: true;
  restarted?: true;
  notes?: string[];
  downloads?: { name: string; path: string; size: number; done: boolean }[];
  // The step after the completed ones pays: it was not done.
  payment?: Payment;
  question?: { type: string; message: string };
  saved?: { name: string; path: string; size: number };
  // The page was not opened, as the browser does not trust its certificate.
  untrusted?: true;
  certificate?: { url: string; key: string; changed?: true };
  tabs?: BrowserTab[];
  tab?: BrowserTab;
};
export type ScreenAnswer =
  | { ok: true; picture: string; width: number; height: number; title: string }
  | { ok: false; error: string; message: string; done: number };

// Whether a failed request never reached the service (so it did nothing).
// A plugin's program on a computer: an npm (`npx`) or PyPI (`uvx`) package at an exact version, the command of it to run
// when that is not its main one, its arguments, and its keys by variable name.
export type ProgramSpec = {
  runner: 'npx' | 'uvx';
  package: string;
  bin?: string;
  args: string[];
  env: Record<string, string>;
  timeZone: string;
};

const notReached = (error: unknown) =>
  ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH'].includes(
    String(((error as { cause?: { code?: unknown } })?.cause as { code?: unknown } | undefined)?.code),
  );

export function computerClient(url: string, secret: string) {
  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    timeoutMs = 10_000,
    signal?: AbortSignal,
    // A request that may have done its work before it broke off (a command): `lost` unless it never reached the service.
    work = false,
  ): Promise<T> {
    const bytes = body instanceof Uint8Array ? new Uint8Array(body) : null;
    let response: Response;
    try {
      response = await fetch(`${url}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${secret}`,
          ...(body === undefined ? {} : { 'content-type': bytes ? 'application/octet-stream' : 'application/json' }),
        },
        body: bytes ?? (body === undefined ? undefined : JSON.stringify(body)),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (signal?.aborted) throw new ComputerServiceError('stopped', 'Stopped');
      if (work && !notReached(error)) throw new ComputerServiceError('lost', 'Its result did not come back');
      throw new ComputerServiceError('unreachable', 'The computer service does not answer');
    }
    const text = await response.text().catch(() => {
      if (signal?.aborted) throw new ComputerServiceError('stopped', 'Stopped');
      if (work) throw new ComputerServiceError('lost', 'Its result did not come back');
      throw new ComputerServiceError('unreachable', 'The computer service does not answer');
    });
    if (!response.ok) {
      let answer: { error?: string; message?: string } = {};
      try {
        answer = text ? JSON.parse(text) : {};
      } catch {}
      throw new ComputerServiceError(
        answer.error ?? (response.status === 401 ? 'secret' : 'unreachable'),
        answer.message ?? `The computer service answered ${response.status}`,
      );
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  // A connection of the computer service that becomes a byte stream.
  const stream = (assistantId: string, action: string, headers: Record<string, string>, failed: string) =>
    new Promise<Socket>((resolve, reject) => {
      const req = http.request(`${url}/${action === 'mcp' ? 'managed' : 'computers'}/${assistantId}/${action}`, {
        headers: { ...headers, authorization: `Bearer ${secret}`, connection: 'Upgrade', upgrade: `yana-${action}` },
        timeout: 15_000,
      });
      req.on('upgrade', (_res, socket, head) => {
        if (head.length) socket.unshift(head);
        // One that breaks before its reader listens must not end the server; the reader sees it closed.
        socket.on('error', () => {});
        resolve(socket);
      });
      req.on('response', (res) => {
        res.resume();
        reject(
          res.statusCode === 431
            ? new ComputerServiceError('too-large', 'Its keys and arguments are too long')
            : new ComputerServiceError(res.statusCode === 409 ? 'asleep' : 'unreachable', failed),
        );
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', () => reject(new ComputerServiceError('unreachable', 'The computer service does not answer')));
      req.end();
    });

  // A call about a whole volume. It may take hours, so it has no time limit; `signal` ends it.
  const volume = (method: string, { kind, id }: VolumeRef, action: string, from?: Readable, signal?: AbortSignal) =>
    sent(method, `/volumes/${kind}/${id}/${action}`, from, signal);
  const sent = (method: string, path: string, from?: Readable, signal?: AbortSignal) =>
    new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = http.request(`${url}${path}`, {
        method,
        signal,
        headers: { authorization: `Bearer ${secret}` },
      });
      let broken: unknown;
      req.on('error', (error) =>
        reject(broken ?? new ComputerServiceError('unreachable', `The computer service broke off: ${error.message}`)),
      );
      req.on('response', async (response) => {
        if ((response.statusCode ?? 500) < 300) return resolve(response);
        const text = (await buffer(response).catch(() => Buffer.alloc(0))).toString();
        let answer: { error?: string; message?: string } = {};
        try {
          answer = JSON.parse(text);
        } catch {}
        reject(
          new ComputerServiceError(
            answer.error ?? 'docker',
            answer.message ?? `The computer service answered ${response.statusCode}`,
          ),
        );
      });
      // A copy that stands still would keep the backup running for ever.
      if (method === 'GET') req.setTimeout(600_000, () => req.destroy(new Error('nothing came for 10 minutes')));
      if (!from) return req.end();
      // The source's own problem says more than the broken request.
      from.on('error', (error) => {
        broken = error;
      });
      pipeline(from, req).catch(() => undefined);
    });
  const done = async (answer: Promise<http.IncomingMessage>) => void (await buffer(await answer));

  return {
    managed: (id: string, { action, ...body }: ManagedCommand) =>
      call<{
        state: 'running' | 'stopped' | 'absent';
        image?: string;
        port?: string;
        health?: 'starting' | 'healthy' | 'unhealthy';
      }>('POST', `/managed/${id}/${action}`, body, action === 'ensure' ? 240_000 : 30_000),
    managedStream: (id: string, route: ManagedRoute) =>
      stream(id, 'mcp', { 'x-yana-managed': JSON.stringify(route) }, 'Managed listener unavailable'),
    volumes: () => call<VolumeRef[]>('GET', '/volumes', undefined, 60_000),
    // The files as a tar.gz. The stream fails when they did not all come.
    volumeContent: async (ref: VolumeRef, signal: AbortSignal): Promise<Readable> => {
      const answer = await volume('GET', ref, 'content', undefined, signal);
      return Readable.from(
        (async function* () {
          try {
            yield* answer;
          } catch (error) {
            throw new ComputerServiceError('lost', `The files broke off: ${(error as Error).message}`);
          }
        })(),
        { objectMode: false },
      );
    },
    // Unpacks files beside the present ones; `swapVolume` puts them in place, `discardVolume` removes them.
    loadVolume: (ref: VolumeRef, from: Readable, signal?: AbortSignal) =>
      done(volume('PUT', ref, 'loaded', from, signal)),
    swapVolume: (ref: VolumeRef) => done(volume('POST', ref, 'swap')),
    discardVolume: (ref: VolumeRef) => done(volume('POST', ref, 'discard')),
    // The text of a Word, Excel or PowerPoint file. The service itself stops after 60 seconds.
    readOffice: (bytes: Buffer) => call<{ kind: string; text: string }>('POST', '/office', bytes, 90_000),
    update: async () => (await call<{ update: UpdateState | null }>('GET', '/update', undefined, 5_000)).update,
    startUpdate: (version: string) => call<null>('POST', '/update', { version }),
    closeUpdate: () => call<null>('DELETE', '/update'),
    status: () => call<ComputerStatus>('GET', '/status', undefined, 5_000),
    list: () => call<ComputerListed[]>('GET', '/computers'),
    usage: () => call<ComputersUsage>('GET', '/usage'),
    storage: () => call<StatusStorage>('GET', '/storage', undefined, 130_000),
    one: (assistantId: string) => call<{ exists: boolean; running: boolean }>('GET', `/computers/${assistantId}`),
    // A first start may wait for Docker to make the network and the folders; a minute and a half at most.
    ensure: (assistantId: string, spec: ComputerSpec) =>
      call<{ result: 'running' | 'started' | 'made' | 'replaced' }>(
        'POST',
        `/computers/${assistantId}/ensure`,
        spec,
        90_000,
      ),
    // Waits for the command; dropping the request (`signal`, Stop in the chat) ends it on the computer.
    run: (assistantId: string, spec: RunSpec, signal?: AbortSignal) =>
      call<RunResult>('POST', `/computers/${assistantId}/run`, spec, (spec.timeoutSeconds + 90) * 1000, signal, true),
    // The computer's background jobs; `asleep` when it is not running.
    jobs: (assistantId: string, op: JobOp, ids: string[]) =>
      call<JobAnswer>('POST', `/computers/${assistantId}/jobs`, { op, ids }, 40_000),
    // One of the file tools; at most 25 seconds in the computer.
    file: (assistantId: string, request: { op: string; cwd: string; timeZone: string } & Record<string, unknown>) =>
      call<Record<string, unknown>>(
        'POST',
        `/computers/${assistantId}/file`,
        request,
        request.op === 'look' ? 130_000 : 70_000,
      ),
    // One file of the computer's home or the shared folder, by its whole path, given to `keep` as it comes. `file`: the
    // service says why not. `whole`: of any size and as long as it takes, for the person's download.
    take: async <T>(
      assistantId: string,
      path: string,
      keep: (content: AsyncIterable<Uint8Array>, size: number) => Promise<T>,
      signal?: AbortSignal,
      whole = false,
    ): Promise<T> => {
      const limit = AbortSignal.any([...(signal ? [signal] : []), ...(whole ? [] : [AbortSignal.timeout(310_000)])]);
      const broken = () =>
        signal?.aborted
          ? new ComputerServiceError('stopped', 'Stopped')
          : new ComputerServiceError('unreachable', 'The file did not come from the computer. Try once more.');
      let content: AsyncIterable<Uint8Array>;
      let size = 0;
      try {
        const response = await fetch(
          `${url}/computers/${assistantId}/content?path=${encodeURIComponent(path)}${whole ? '&whole=1' : ''}`,
          { headers: { authorization: `Bearer ${secret}` }, signal: limit },
        );
        const { body } = response;
        size = Number(response.headers.get('content-length'));
        if (response.ok)
          content = (async function* () {
            try {
              if (body) yield* body;
            } catch {
              throw broken();
            }
          })();
        else {
          const { error, message } = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
          throw new ComputerServiceError(
            error ?? 'docker',
            message ?? `The computer service answered ${response.status}`,
          );
        }
      } catch (error) {
        throw error instanceof ComputerServiceError ? error : broken();
      }
      return keep(content, size);
    },
    // The newest files of the computer's home and the shared folder; at most 10 seconds in the computer.
    recent: (assistantId: string) => call<ComputerFiles>('GET', `/computers/${assistantId}/recent`, undefined, 40_000),
    // Puts a read-only copy of a file of `size` bytes in ~/Files, in the place of the copy named `old`: its name there.
    give: async (
      assistantId: string,
      { name, old, size }: { name: string; old: string; size: number },
      content: Readable,
      signal?: AbortSignal,
    ): Promise<{ name: string }> => {
      const asked = new URLSearchParams({ name, old, size: String(size) });
      const limit = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(310_000)]);
      let answer: http.IncomingMessage;
      try {
        answer = await sent('PUT', `/computers/${assistantId}/copy?${asked}`, content, limit);
        return JSON.parse((await buffer(answer)).toString()) as { name: string };
      } catch (error) {
        if (signal?.aborted) throw new ComputerServiceError('stopped', 'Stopped');
        throw error instanceof ComputerServiceError
          ? error
          : new ComputerServiceError('unreachable', 'The file did not reach the computer. Try once more.');
      }
    },
    // Removes such copies by their names.
    drop: (assistantId: string, names: string[]) =>
      call<null>('POST', `/computers/${assistantId}/drop`, { names }, 70_000),
    // The assistant's mouse and keyboard: its actions, then a picture of the screen (PNG, base64).
    screenAct: (assistantId: string, request: { actions: ScreenAction[]; settleMs?: number }) =>
      call<ScreenAnswer>('POST', `/computers/${assistantId}/screen-act`, request, 120_000),
    browser: (assistantId: string, request: BrowserRequest) =>
      call<BrowserAnswer>(
        'POST',
        `/computers/${assistantId}/browser`,
        request,
        180_000,
        undefined,
        request.tool === 'act',
      ),
    // Closes a Chrome that nothing has used for a while; not while it downloads.
    closeBrowser: (assistantId: string) =>
      call<{ closed: boolean; downloading: boolean }>('POST', `/computers/${assistantId}/browser-close`, {}, 40_000),
    screenPasswords: (assistantId: string) =>
      call<{ control: string; watch: string }>('GET', `/computers/${assistantId}/screen-passwords`),
    // Opens an app on the screen, or brings its window to the front.
    openApp: (assistantId: string, app: ComputerApp) =>
      call<null>('POST', `/computers/${assistantId}/app`, { app }, 70_000),
    // A byte stream to the computer's VNC server, for the person's screen view.
    screen: (assistantId: string) => stream(assistantId, 'screen', {}, "The computer's screen did not open"),
    // A byte stream to a plugin's program that starts on the computer, and ends with the stream.
    program: (assistantId: string, spec: ProgramSpec) =>
      stream(
        assistantId,
        'program',
        { 'x-yana-program': Buffer.from(JSON.stringify(spec)).toString('base64') },
        'The program did not start on the computer',
      ),
    stop: (assistantId: string) => call<null>('POST', `/computers/${assistantId}/stop`, {}, 30_000),
    remove: (assistantId: string, keepHome = false) =>
      call<null>('DELETE', `/computers/${assistantId}`, { keepHome }, 30_000),
    removeSpace: (spaceId: string) => call<null>('DELETE', `/spaces/${spaceId}`, {}, 30_000),
  };
}

export type ComputerClient = ReturnType<typeof computerClient>;
