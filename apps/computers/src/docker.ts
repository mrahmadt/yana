import http from 'node:http';
import { Duplex } from 'node:stream';

// Docker's Engine API over its Unix socket, with Node's own HTTP: enough for this service (step 0, check 8).

export class DockerError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type Docker = {
  call<T = unknown>(method: string, path: string, body?: unknown): Promise<T>;
  // An answer that is not JSON, such as a log.
  raw(method: string, path: string): Promise<Buffer>;
  // Downloads an image by its whole name, with a tag.
  pull(image: string): Promise<void>;
  // Runs a command in a running container and returns its exit code and output (stdout and stderr together).
  // `timeoutMs`: how long it may stay silent (60 seconds unless given).
  exec(
    container: string,
    cmd: string[],
    options?: { user?: string; env?: string[]; timeoutMs?: number },
  ): Promise<{ code: number; output: string }>;
  // Starts a command in a running container and gives its stdin and stdout as one stream of bytes (stderr dropped);
  // the command ends when the stream is destroyed.
  tunnel(container: string, cmd: string[], options?: { user?: string; env?: string[] }): Promise<Duplex>;
  // The same, with how the command ended: its exit code and the end of its stderr, once the stream has closed.
  command(
    container: string,
    cmd: string[],
    options?: { user?: string; env?: string[] },
  ): Promise<{ stream: Duplex; ended: () => Promise<{ code: number; problem: string }> }>;
  // Runs a command with `input` on its stdin and returns its stdout (stderr dropped); fails after `timeoutMs`.
  pipe(
    container: string,
    cmd: string[],
    input: string,
    options?: { user?: string; timeoutMs?: number },
  ): Promise<string>;
};

export function docker(socketPath: string, timeoutMs = 60_000): Docker {
  const request = (method: string, path: string, body?: unknown, timeout = timeoutMs) =>
    new Promise<{ status: number; body: Buffer }>((resolve, reject) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const req = http.request(
        {
          socketPath,
          method,
          path,
          timeout,
          headers: data
            ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }
            : { 'content-length': 0 },
        },
        (res) => {
          const parts: Buffer[] = [];
          res.on('data', (part: Buffer) => parts.push(part));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts) }));
          res.on('error', reject);
        },
      );
      req.on('timeout', () => req.destroy(new Error(`Docker did not answer ${method} ${path} in time`)));
      req.on('error', reject);
      req.end(data);
    });

  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const answer = await request(method, path, body);
    const text = answer.body.toString();
    if (answer.status >= 400) {
      let message = text;
      try {
        message = (JSON.parse(text) as { message?: string }).message ?? text;
      } catch {}
      throw new DockerError(answer.status, message.trim() || `Docker answered ${answer.status}`);
    }
    return (text ? JSON.parse(text) : null) as T;
  };

  const raw: Docker['raw'] = async (method, path) => {
    const answer = await request(method, path);
    if (answer.status >= 400) throw new DockerError(answer.status, answer.body.toString().trim());
    return answer.body;
  };

  // Docker answers 200 before it downloads, then one line of JSON for each step. A failure is one of them.
  const pull: Docker['pull'] = async (image) => {
    const lines = (await raw('POST', `/images/create?fromImage=${encodeURIComponent(image)}`)).toString().split('\n');
    for (const line of lines) {
      const { error } = (line.trim() ? JSON.parse(line) : {}) as { error?: string };
      if (error) throw new Error(error);
    }
  };

  const exec: Docker['exec'] = async (container, cmd, options = {}) => {
    const created = await call<{ Id: string }>('POST', `/containers/${container}/exec`, {
      Cmd: cmd,
      User: options.user ?? 'root',
      ...(options.env && { Env: options.env }),
      AttachStdout: true,
      AttachStderr: true,
      Tty: false,
    });
    const answer = await request('POST', `/exec/${created.Id}/start`, { Detach: false, Tty: false }, options.timeoutMs);
    if (answer.status >= 400) throw new DockerError(answer.status, answer.body.toString().trim());
    const { ExitCode } = await call<{ ExitCode: number | null }>('GET', `/exec/${created.Id}/json`);
    return { code: ExitCode ?? -1, output: demux(answer.body) };
  };

  const command: Docker['command'] = async (container, cmd, options = {}) => {
    const created = await call<{ Id: string }>('POST', `/containers/${container}/exec`, {
      Cmd: cmd,
      User: options.user ?? 'yana',
      ...(options.env && { Env: options.env }),
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      Tty: false,
    });
    const body = JSON.stringify({ Detach: false, Tty: false });
    const socket = await new Promise<import('node:net').Socket>((resolve, reject) => {
      const req = http.request({
        socketPath,
        method: 'POST',
        path: `/exec/${created.Id}/start`,
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          connection: 'Upgrade',
          upgrade: 'tcp',
        },
      });
      req.on('upgrade', (_res, raw, head) => {
        if (head?.length) raw.unshift(head);
        resolve(raw);
      });
      req.on('response', (res) => reject(new DockerError(res.statusCode ?? 0, 'Docker did not open the stream')));
      req.on('error', reject);
      req.end(body);
    });
    // Docker's frames in: stdout passes, of stderr only the end is kept. Bytes out go to the command's stdin as they are.
    let pending: Buffer = Buffer.alloc(0);
    let problem = '';
    const stream = new Duplex({
      read() {
        socket.resume();
      },
      write(chunk, _encoding, done) {
        socket.write(chunk, done);
      },
      final(done) {
        socket.end();
        done();
      },
      destroy(error, done) {
        socket.destroy();
        done(error);
      },
    });
    socket.on('data', (part: Buffer) => {
      pending = pending.length ? Buffer.concat([pending, part]) : part;
      while (pending.length >= 8) {
        const size = pending.readUInt32BE(4);
        if (pending.length < 8 + size) break;
        if (pending[0] === 1 && !stream.push(pending.subarray(8, 8 + size))) socket.pause();
        if (pending[0] === 2) problem = (problem + pending.subarray(8, 8 + size).toString()).slice(-500);
        pending = pending.subarray(8 + size);
      }
    });
    // One that breaks when nobody listens any more must not end the service.
    stream.on('error', () => {});
    const closed = new Promise<void>((resolve) => socket.on('close', () => resolve()));
    socket.on('close', () => stream.push(null));
    socket.on('error', (error) => stream.destroy(error));
    const ended = async () => {
      await closed;
      const { ExitCode } = await call<{ ExitCode: number | null }>('GET', `/exec/${created.Id}/json`);
      return { code: ExitCode ?? -1, problem: problem.trim() };
    };
    return { stream, ended };
  };

  const tunnel: Docker['tunnel'] = async (container, cmd, options) => (await command(container, cmd, options)).stream;

  const pipe: Docker['pipe'] = async (container, cmd, input, options = {}) => {
    const stream = await tunnel(container, cmd, { user: options.user ?? 'yana' });
    return new Promise<string>((resolve, reject) => {
      const parts: Buffer[] = [];
      const timer = setTimeout(() => {
        stream.destroy();
        reject(new Error(`The computer did not answer ${cmd[0]} in time`));
      }, options.timeoutMs ?? timeoutMs);
      stream.on('data', (part: Buffer) => parts.push(part));
      stream.on('end', () => {
        clearTimeout(timer);
        resolve(Buffer.concat(parts).toString());
      });
      stream.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      stream.end(input);
    });
  };

  return { call, raw, pull, exec, tunnel, command, pipe };
}

// Docker's stream frames: one byte for the stream, three zero bytes, four bytes of length, then the bytes.
export function demux(raw: Buffer): string {
  const parts: Buffer[] = [];
  let at = 0;
  while (at + 8 <= raw.length) {
    const size = raw.readUInt32BE(at + 4);
    parts.push(raw.subarray(at + 8, at + 8 + size));
    at += 8 + size;
  }
  return Buffer.concat(parts).toString();
}
