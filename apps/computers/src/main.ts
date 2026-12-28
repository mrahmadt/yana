import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { hostname } from 'node:os';
import { pipeline } from 'node:stream/promises';
import { COMPUTER_APPS, type ManagedCommand, ManagedCommandSchema, ManagedRouteSchema } from '@app/contracts';
import type { BrowserStep } from './browser';
import {
  ComputerError,
  type Computers,
  computers,
  type FileRequest,
  MAX_TAKEN_BYTES,
  type ProgramSpec,
  type RunSpec,
  type Spec,
} from './computers';
import { docker } from './docker';
import { managed, managedStream, stopBlocked } from './managed';
import { installationOf, isId } from './names';
import { MAX_OFFICE_BYTES, type Office, office } from './office';
import { isVersion, type Updates, updates } from './update';
import { type Usages, usages } from './usage';
import { isKind, type Volumes, volumes } from './volumes';

// The computer service: the only part of Yana that holds Docker's socket. The main server calls it on Yana's
// internal network with COMPUTERS_SECRET. It takes ids, sizes and a version's number, never Docker options.

const STATUS = {
  'no-room': 409,
  busy: 409,
  'not-ours': 409,
  asleep: 409,
  gone: 404,
  'office-kind': 422,
  'office-broken': 422,
  file: 422,
  lost: 502,
  image: 503,
  blocked: 403,
  catalog: 503,
  network: 503,
  docker: 503,
  'not-ready': 504,
} as const;
// A command may be long (a file written with a heredoc), up to 100,000 bytes, more once written as JSON; the other
// requests are small.
const MAX_BODY = 700_000;

type Answer = { status: number; body?: unknown };

export function handler(
  service: Computers,
  secret: string,
  folders?: Volumes,
  reader?: Office,
  updater?: Updates,
  usage?: Usages,
  manage?: (id: string, command: ManagedCommand) => Promise<unknown>,
) {
  const expected = Buffer.from(`Bearer ${secret}`);
  const allowed = (header: string | undefined) => {
    const given = Buffer.from(header ?? '');
    return given.length === expected.length && timingSafeEqual(given, expected);
  };

  async function route(method: string, path: string, body: unknown, signal: AbortSignal): Promise<Answer> {
    const parts = path.split('/').filter(Boolean);
    if (method === 'GET' && path === '/status') return { status: 200, body: await service.status() };
    if (method === 'GET' && path === '/computers') return { status: 200, body: await service.list() };
    if (usage && method === 'GET' && path === '/usage') return { status: 200, body: await usage.now() };
    if (usage && method === 'GET' && path === '/storage') return { status: 200, body: await usage.storage() };
    if (updater && path === '/update') {
      if (method === 'GET') return { status: 200, body: { update: await updater.state() } };
      if (method === 'DELETE') {
        await updater.close();
        return { status: 204 };
      }
      if (method === 'POST') {
        const { version } = (body ?? {}) as { version?: unknown };
        if (!isVersion(version)) return { status: 400, body: { error: 'bad-request', message: 'Send version' } };
        await updater.start(version);
        return { status: 204 };
      }
    }
    if (folders && method === 'GET' && path === '/volumes') return { status: 200, body: await folders.list() };
    if (folders && method === 'POST' && parts[0] === 'volumes' && isKind(parts[1]) && isId(parts[2])) {
      if (parts[3] === 'swap') await folders.swap(parts[1], parts[2]);
      else if (parts[3] === 'discard') await folders.discard(parts[1], parts[2]);
      else return { status: 404 };
      return { status: 204 };
    }
    const [kind, id, action] = parts;
    if (!isId(id)) return { status: 404 };
    if (manage && kind === 'managed' && method === 'POST' && parts.length === 3) {
      if (!body || typeof body !== 'object' || 'action' in body) return { status: 400 };
      const command = ManagedCommandSchema.safeParse({ ...body, action }).data;
      if (!command) return { status: 400 };
      return { status: 200, body: await manage(id, command) };
    }
    if (kind === 'computers') {
      if (method === 'GET' && !action) return { status: 200, body: await service.one(id) };
      if (method === 'POST' && action === 'ensure') {
        const spec = parseSpec(body);
        if (!spec)
          return { status: 400, body: { error: 'bad-request', message: 'Send spaceId, cpus, memoryGb, timeZone' } };
        return { status: 200, body: { result: await service.ensure(id, spec) } };
      }
      if (method === 'POST' && action === 'run') {
        const spec = parseRun(body);
        if (!spec)
          return {
            status: 400,
            body: { error: 'bad-request', message: 'Send runId, command, cwd, timeoutSeconds, timeZone' },
          };
        return { status: 200, body: await service.run(id, spec, signal) };
      }
      if (method === 'POST' && action === 'jobs') {
        const { op, ids } = (body ?? {}) as { op?: unknown; ids?: unknown };
        if (
          !(op === 'state' || op === 'read' || op === 'stop' || op === 'remove') ||
          !Array.isArray(ids) ||
          !ids.every(isId) ||
          ids.length < 1 ||
          ids.length > (op === 'read' ? 1 : 200)
        )
          return {
            status: 400,
            body: { error: 'bad-request', message: 'Send op: state, read, stop or remove, and ids' },
          };
        return { status: 200, body: await service.jobs(id, { op, ids }) };
      }
      if (method === 'POST' && action === 'file') {
        if (Buffer.byteLength(JSON.stringify(body)) > 120_000)
          return {
            status: 400,
            body: { error: 'too-long', message: 'It is too long: write or edit in smaller parts' },
          };
        const request = parseFile(body);
        if (!request)
          return { status: 400, body: { error: 'bad-request', message: 'Send op, cwd, timeZone and the fields' } };
        return { status: 200, body: await service.file(id, request) };
      }
      if (method === 'POST' && action === 'drop') {
        const { names } = (body ?? {}) as { names?: unknown };
        if (!Array.isArray(names) || names.length > 200 || !names.every((each) => typeof each === 'string'))
          return { status: 400, body: { error: 'bad-request', message: 'Send names' } };
        await service.drop(id, names);
        return { status: 204 };
      }
      if (method === 'POST' && action === 'screen-act') {
        const request = (body ?? {}) as { actions?: unknown; settleMs?: unknown };
        if (
          !Array.isArray(request.actions) ||
          request.actions.length > 10 ||
          Buffer.byteLength(JSON.stringify(body)) > 120_000
        )
          return { status: 400, body: { error: 'bad-request', message: 'Send actions: a list of at most ten' } };
        return {
          status: 200,
          body: await service.screenAct(id, { actions: request.actions, settleMs: request.settleMs }),
        };
      }
      if (method === 'POST' && action === 'browser') {
        const request = (body ?? {}) as {
          tool?: unknown;
          url?: unknown;
          trust?: unknown;
          query?: unknown;
          steps?: unknown;
        };
        if (request.tool === 'open' && typeof request.url === 'string' && request.url.length <= 4_000)
          return {
            status: 200,
            body: await service.browser(id, {
              tool: 'open',
              url: request.url,
              ...(typeof request.trust === 'string' && { trust: request.trust.slice(0, 100) }),
            }),
          };
        if (request.tool === 'read' && (request.query === undefined || typeof request.query === 'string'))
          return {
            status: 200,
            body: await service.browser(id, {
              tool: 'read',
              ...(typeof request.query === 'string' && { query: request.query.slice(0, 200) }),
            }),
          };
        if (request.tool === 'act' && Array.isArray(request.steps) && Buffer.byteLength(JSON.stringify(body)) < 200_000)
          return {
            status: 200,
            body: await service.browser(id, { tool: 'act', steps: request.steps as BrowserStep[] }),
          };
        const tabs = body as { action?: unknown; tab?: unknown };
        if (
          request.tool === 'tabs' &&
          (tabs.action === 'list' || tabs.action === 'switch' || tabs.action === 'close') &&
          (tabs.tab === undefined || (typeof tabs.tab === 'string' && tabs.tab.length <= 40))
        )
          return {
            status: 200,
            body: await service.browser(id, {
              tool: 'tabs',
              action: tabs.action,
              ...(typeof tabs.tab === 'string' && { tab: tabs.tab }),
            }),
          };
        return {
          status: 400,
          body: { error: 'bad-request', message: 'Send tool: open, read, act or tabs, and its fields' },
        };
      }
      if (method === 'POST' && action === 'browser-close') return { status: 200, body: await service.closeBrowser(id) };
      if (method === 'GET' && action === 'recent') return { status: 200, body: await service.recent(id) };
      if (method === 'GET' && action === 'screen-passwords')
        return { status: 200, body: await service.screenPasswords(id) };
      if (method === 'POST' && action === 'app') {
        const app = COMPUTER_APPS.find((each) => each === (body as { app?: unknown } | null)?.app);
        if (!app) return { status: 400, body: { error: 'bad-request', message: 'Send app' } };
        await service.openApp(id, app);
        return { status: 204 };
      }
      if (method === 'POST' && action === 'stop') {
        await service.stop(id);
        return { status: 204 };
      }
      if (method === 'DELETE' && !action) {
        await service.remove(id, (body as { keepHome?: unknown } | null)?.keepHome === true);
        return { status: 204 };
      }
    }
    if (kind === 'spaces' && method === 'DELETE' && !action) {
      await service.removeSpace(id);
      return { status: 204 };
    }
    return { status: 404 };
  }

  return async (request: http.IncomingMessage, response: http.ServerResponse) => {
    const send = ({ status, body }: Answer) => {
      response.writeHead(status, body === undefined ? {} : { 'content-type': 'application/json' });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (!allowed(request.headers.authorization)) return send({ status: 401 });
    // The main server dropping the request (Stop in the chat) ends the command it asked for.
    const dropped = new AbortController();
    response.on('close', () => {
      if (!response.writableFinished) dropped.abort();
    });
    try {
      // The calls that carry files: their bodies are streams, never held here.
      const [root, kind, id, action] = (request.url ?? '').split('/').filter(Boolean);
      if (folders && root === 'volumes' && isKind(kind) && isId(id)) {
        // Finds out when the caller is gone without a sign.
        request.socket.setKeepAlive(true, 10_000);
        if (request.method === 'GET' && action === 'content') return await folders.content(kind, id, response);
        if (request.method === 'PUT' && action === 'loaded') {
          await folders.load(kind, id, request);
          return send({ status: 204 });
        }
      }
      if (reader && root === 'office' && !kind && request.method === 'POST') {
        const length = request.headers['content-length'];
        if (length === undefined) return send({ status: 411 });
        if (Number(length) > MAX_OFFICE_BYTES) return send({ status: 413 });
        return send({ status: 200, body: await reader.read(request, dropped.signal) });
      }
      if (root === 'computers' && isId(kind) && id?.startsWith('content?') && !action && request.method === 'GET') {
        const asked = new URL(request.url ?? '/', 'http://x').searchParams;
        const path = asked.get('path') ?? '';
        if (!path.startsWith('/') || path.length > 4096 || path.includes('\0')) return send({ status: 400 });
        const { size, content } = await service.take(kind, path, asked.has('whole'));
        // With its length, and an end of the connection for another one, so that a file that breaks off, or changes
        // meanwhile, never looks whole.
        response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': size });
        const exact = async function* (parts: AsyncIterable<Buffer>) {
          let left = size;
          for await (const part of parts) {
            left -= part.length;
            if (left < 0) break;
            yield part;
          }
          if (left !== 0) throw new Error('The file changed while it was read');
        };
        return await pipeline(content, exact, response);
      }
      if (root === 'computers' && isId(kind) && id?.startsWith('copy?') && !action && request.method === 'PUT') {
        const asked = new URL(request.url ?? '/', 'http://x').searchParams;
        const [name, old, size] = [asked.get('name') ?? '', asked.get('old') ?? '', Number(asked.get('size'))];
        const named = (each: string) => each.length <= 1000 && !/[/\0]/.test(each) && !each.startsWith('.');
        if (!name || !named(name) || !named(old) || !Number.isInteger(size) || size < 0 || size > MAX_TAKEN_BYTES)
          return send({ status: 400 });
        try {
          return send({ status: 200, body: await service.give(kind, { name, old, size }, request) });
        } finally {
          // Else an answer sent before all came would look like a broken connection.
          request.resume();
        }
      }
      let text = '';
      for await (const part of request) {
        text += part;
        if (text.length > MAX_BODY) return send({ status: 413 });
      }
      const body = text ? (JSON.parse(text) as unknown) : null;
      send(
        await route(request.method ?? 'GET', new URL(request.url ?? '/', 'http://x').pathname, body, dropped.signal),
      );
    } catch (error) {
      // A stream that broke off: the connection too, so that what was sent does not look complete.
      if (response.headersSent) {
        console.error(`${request.method} ${request.url}: ${error instanceof Error ? error.message : error}`);
        return void response.destroy();
      }
      if (error instanceof ComputerError)
        return send({ status: STATUS[error.code], body: { error: error.code, message: error.message } });
      if (error instanceof SyntaxError)
        return send({ status: 400, body: { error: 'bad-request', message: 'Not JSON' } });
      const message = error instanceof Error ? error.message : String(error);
      console.error(`${request.method} ${request.url}: ${message}`);
      send({ status: 502, body: { error: 'docker', message } });
    }
  };
}

function parseSpec(body: unknown): Spec | null {
  const value = body as Partial<Spec> | null;
  if (!value || !isId(value.spaceId)) return null;
  const { cpus, memoryGb, timeZone } = value;
  if (typeof cpus !== 'number' || !(cpus >= 0.5 && cpus <= 64)) return null;
  if (typeof memoryGb !== 'number' || !(memoryGb >= 0.5 && memoryGb <= 256)) return null;
  if (typeof timeZone !== 'string' || !ZONE.test(timeZone)) return null;
  return { spaceId: value.spaceId, cpus, memoryGb, timeZone };
}

const ZONE = /^[A-Za-z0-9_+\-/]{1,64}$/;

function parseRun(body: unknown): RunSpec | null {
  const value = body as Partial<RunSpec> | null;
  if (!value || !isId(value.runId)) return null;
  const { command, cwd, timeoutSeconds, timeZone } = value;
  if (typeof command !== 'string' || !command || Buffer.byteLength(command) > 100_000 || command.includes('\0'))
    return null;
  if (typeof cwd !== 'string' || !cwd.startsWith('/') || cwd.length > 4096 || /[\0\n]/.test(cwd)) return null;
  if (!Number.isInteger(timeoutSeconds) || !(Number(timeoutSeconds) >= 1 && Number(timeoutSeconds) <= 600)) return null;
  if (typeof timeZone !== 'string' || !ZONE.test(timeZone)) return null;
  const env = value.env ?? {};
  if (typeof env !== 'object' || Array.isArray(env)) return null;
  for (const [key, one] of Object.entries(env))
    if (!/^[A-Z][A-Z0-9_]*$/.test(key) || typeof one !== 'string' || one.includes('\0')) return null;
  return {
    runId: value.runId,
    command,
    cwd,
    timeoutSeconds: Number(timeoutSeconds),
    timeZone,
    env,
    ...(value.job === true && { job: true }),
  };
}

const FILE_OPS = new Set(['read', 'write', 'edit', 'list', 'search', 'look']);

function parseFile(body: unknown): FileRequest | null {
  const value = body as Partial<FileRequest> | null;
  if (!value || typeof value !== 'object' || !FILE_OPS.has(String(value.op))) return null;
  if (typeof value.cwd !== 'string' || !value.cwd.startsWith('/') || value.cwd.length > 4096) return null;
  if (typeof value.timeZone !== 'string' || !ZONE.test(value.timeZone)) return null;
  return value as FileRequest;
}

// A program's request, in one header (base64 of JSON), since the connection itself becomes its stream.
const PACKAGE = {
  npx: /^(@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*@\d+\.\d+\.\d+([-+][A-Za-z0-9.+-]*)?$/i,
  uvx: /^[a-z0-9][a-z0-9._-]*(\[[a-z0-9,._-]+\])?@\d[A-Za-z0-9.+!-]*$/i,
};
export function parseProgram(header: unknown): ProgramSpec | null {
  let value: Partial<ProgramSpec> | null;
  try {
    value = JSON.parse(Buffer.from(String(header ?? ''), 'base64').toString());
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const { runner, package: name, bin, args, env, timeZone } = value;
  if (runner !== 'npx' && runner !== 'uvx') return null;
  if (typeof name !== 'string' || name.length > 200 || !PACKAGE[runner].test(name)) return null;
  if (bin !== undefined && (typeof bin !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/.test(bin))) return null;
  if (!Array.isArray(args) || args.some((each) => typeof each !== 'string' || each.includes('\0'))) return null;
  if (!env || typeof env !== 'object' || Array.isArray(env)) return null;
  for (const [key, one] of Object.entries(env))
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof one !== 'string' || one.includes('\0')) return null;
  if (typeof timeZone !== 'string' || !ZONE.test(timeZone)) return null;
  return { runner, package: name, ...(bin && { bin }), args, env, timeZone };
}

// GET /computers/<id>/screen with `Upgrade: yana-screen`, or /computers/<id>/program with `Upgrade: yana-program`: the
// connection becomes a byte stream to the computer's VNC server, for the main server's screen view, or to a plugin's
// program.
export function streamUpgrade(service: Computers, secret: string, open?: ReturnType<typeof managedStream>) {
  const expected = Buffer.from(`Bearer ${secret}`);
  return async (req: http.IncomingMessage, socket: import('node:net').Socket, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    const refuse = (status: number, text: string) => {
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    const given = Buffer.from(req.headers.authorization ?? '');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return refuse(401, 'Unauthorized');
    const [kind, id, action, extra] = (req.url ?? '').split('/').filter(Boolean);
    const mcp = kind === 'managed' && action === 'mcp' && open;
    if (extra || !isId(id) || (!mcp && !(kind === 'computers' && (action === 'screen' || action === 'program'))))
      return refuse(404, 'Not Found');
    if (req.headers.upgrade !== `yana-${action}`) return refuse(404, 'Not Found');
    const spec = action === 'program' ? parseProgram(req.headers['x-yana-program']) : null;
    if (action === 'program' && !spec) return refuse(400, 'Bad Request');
    let stream: Awaited<ReturnType<Computers['screen']>>;
    try {
      if (mcp) {
        const header = req.headers['x-yana-managed'];
        if (typeof header !== 'string') return refuse(400, 'Bad Request');
        const route = ManagedRouteSchema.safeParse(JSON.parse(header)).data;
        if (!route) return refuse(400, 'Bad Request');
        stream = await mcp(id, route);
      } else stream = spec ? await service.program(id, spec) : await service.screen(id);
    } catch (error) {
      return refuse(error instanceof ComputerError && error.code === 'asleep' ? 409 : 503, 'Unavailable');
    }
    // The main server left while it opened.
    if (socket.destroyed) return stream.destroy();
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: yana-${action}\r\n\r\n`);
    if (head.length) stream.write(head);
    socket.pipe(stream).pipe(socket);
    const close = () => {
      stream.destroy();
      socket.destroy();
    };
    socket.on('error', close);
    socket.on('close', close);
    stream.on('error', close);
    stream.on('close', close);
  };
}

function main() {
  const secret = process.env.COMPUTERS_SECRET ?? '';
  if (secret.length < 32) {
    console.error('COMPUTERS_SECRET is missing or short. Run ./install.sh on the server.');
    process.exit(1);
  }
  const socket = process.env.DOCKER_SOCKET_PATH ?? '/var/run/docker.sock';
  const port = Number(process.env.PORT ?? 4000);
  const project = process.env.YANA_PROJECT || 'yana';
  const installation = installationOf(secret, project);
  const folders = volumes(docker(socket), installation);
  void folders
    .tidy()
    .catch((error) => console.error(`Left helpers: ${error instanceof Error ? error.message : error}`));
  const service = computers(docker(socket), installation, undefined, {
    restricted: process.env.COMPUTERS_NETWORK === 'restricted',
  });
  const pluginDocker = docker(socket, 120_000);
  const checkBlocks = () => {
    void stopBlocked(pluginDocker, installation).catch(() => console.error('Managed plugin block check failed'));
  };
  checkBlocks();
  setInterval(checkBlocks, 60 * 60 * 1000).unref();
  const server = http.createServer(
    handler(
      service,
      secret,
      folders,
      office(docker(socket), installation),
      updates(docker(socket), hostname(), socket),
      // Reading the size of many files takes long.
      usages(docker(socket, 120_000), installation, project),
      managed(pluginDocker, installation, { restricted: process.env.COMPUTERS_NETWORK === 'restricted' }),
    ),
  );
  // The files of a computer may take hours to come in.
  server.requestTimeout = 0;
  server.on('upgrade', streamUpgrade(service, secret, managedStream(pluginDocker, installation)));
  server.listen(port, '0.0.0.0', () => console.log(`Computers on port ${port}`));
}

if (process.argv[1]?.endsWith('main.js') || process.argv[1]?.endsWith('main.ts')) main();
