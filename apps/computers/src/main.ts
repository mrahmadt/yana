import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { BrowserStep } from './browser';
import { ComputerError, type Computers, computers, type FileRequest, type RunSpec, type Spec } from './computers';
import { docker } from './docker';
import { installationOf, isId } from './names';

// The computer service: the only part of Yana that holds Docker's socket. The main server calls it on Yana's
// internal network with COMPUTERS_SECRET. It takes ids and sizes, never Docker options.

const STATUS = {
  'no-room': 409,
  busy: 409,
  'not-ours': 409,
  asleep: 409,
  lost: 502,
  image: 503,
  docker: 503,
  'not-ready': 504,
} as const;
// A command may be long (a file written with a heredoc), up to 100,000 bytes, more once written as JSON; the other
// requests are small.
const MAX_BODY = 700_000;

type Answer = { status: number; body?: unknown };

export function handler(service: Computers, secret: string) {
  const expected = Buffer.from(`Bearer ${secret}`);
  const allowed = (header: string | undefined) => {
    const given = Buffer.from(header ?? '');
    return given.length === expected.length && timingSafeEqual(given, expected);
  };

  async function route(method: string, path: string, body: unknown, signal: AbortSignal): Promise<Answer> {
    const parts = path.split('/').filter(Boolean);
    if (method === 'GET' && path === '/status') return { status: 200, body: await service.status() };
    if (method === 'GET' && path === '/computers') return { status: 200, body: await service.list() };
    const [kind, id, action] = parts;
    if (!isId(id)) return { status: 404 };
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
        const request = (body ?? {}) as { tool?: unknown; url?: unknown; query?: unknown; steps?: unknown };
        if (request.tool === 'open' && typeof request.url === 'string' && request.url.length <= 4_000)
          return { status: 200, body: await service.browser(id, { tool: 'open', url: request.url }) };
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
      if (method === 'GET' && action === 'screen-passwords')
        return { status: 200, body: await service.screenPasswords(id) };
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

const FILE_OPS = new Set(['read', 'write', 'edit', 'list', 'search']);

function parseFile(body: unknown): FileRequest | null {
  const value = body as Partial<FileRequest> | null;
  if (!value || typeof value !== 'object' || !FILE_OPS.has(String(value.op))) return null;
  if (typeof value.cwd !== 'string' || !value.cwd.startsWith('/') || value.cwd.length > 4096) return null;
  if (typeof value.timeZone !== 'string' || !ZONE.test(value.timeZone)) return null;
  return value as FileRequest;
}

// GET /computers/<id>/screen with `Upgrade: yana-screen`: the connection becomes a byte stream to the computer's VNC
// server, for the main server's screen view.
export function screenUpgrade(service: Computers, secret: string) {
  const expected = Buffer.from(`Bearer ${secret}`);
  return async (req: http.IncomingMessage, socket: import('node:net').Socket, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    const refuse = (status: number, text: string) => {
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    const given = Buffer.from(req.headers.authorization ?? '');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return refuse(401, 'Unauthorized');
    const [kind, id, action] = (req.url ?? '').split('/').filter(Boolean);
    if (kind !== 'computers' || !isId(id) || action !== 'screen' || req.headers.upgrade !== 'yana-screen')
      return refuse(404, 'Not Found');
    let stream: Awaited<ReturnType<Computers['screen']>>;
    try {
      stream = await service.screen(id);
    } catch (error) {
      return refuse(error instanceof ComputerError && error.code === 'asleep' ? 409 : 503, 'Unavailable');
    }
    // The main server left while the screen opened.
    if (socket.destroyed) return stream.destroy();
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: yana-screen\r\n\r\n');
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
  const service = computers(docker(socket), installationOf(secret, process.env.YANA_PROJECT || 'yana'));
  const server = http.createServer(handler(service, secret));
  server.on('upgrade', screenUpgrade(service, secret));
  server.listen(port, '0.0.0.0', () => console.log(`Computers on port ${port}`));
}

if (process.argv[1]?.endsWith('main.js') || process.argv[1]?.endsWith('main.ts')) main();
