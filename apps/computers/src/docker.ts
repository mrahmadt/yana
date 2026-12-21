import http from 'node:http';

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
  // Runs a command in a running container and returns its exit code and output (stdout and stderr together).
  // `timeoutMs`: how long it may stay silent (60 seconds unless given).
  exec(
    container: string,
    cmd: string[],
    options?: { user?: string; env?: string[]; timeoutMs?: number },
  ): Promise<{ code: number; output: string }>;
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

  return { call, exec };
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
