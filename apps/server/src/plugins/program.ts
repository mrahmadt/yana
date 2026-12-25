import type { Socket } from 'node:net';
import { say } from '@app/text';
import {
  type Client,
  deserializeMessage,
  type JSONRPCMessage,
  serializeMessage,
  type Transport,
} from '@modelcontextprotocol/client';
import { ComputerServiceError } from '../computers/client';
import { hidden } from '../vault/tools';
import { connectOver, type Held, plain, ServerProblem } from './mcp';

// A plugin's program on an assistant's computer, spoken to over a byte stream: a message a line.

// The first start downloads the program.
export const PROGRAM_START_MS = 180_000;
// The longest line a program may send.
const LINE_MAX = 20_000_000;

export class ProgramTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  // How the program ended, once it has, and the end of what it wrote besides its messages.
  ended?: { code: number; said: string };

  constructor(private readonly stream: Socket) {}

  async start() {
    let parts: Buffer[] = [];
    let size = 0;
    this.stream.on('data', (data: Buffer) => {
      let rest = data;
      for (let at = rest.indexOf(10); at >= 0; at = rest.indexOf(10)) {
        const line = Buffer.concat([...parts, rest.subarray(0, at)]).toString();
        parts = [];
        size = 0;
        rest = rest.subarray(at + 1);
        this.line(line);
      }
      parts.push(rest);
      size += rest.length;
      if (size > LINE_MAX) this.stream.destroy(new Error('The program sent too much at once'));
    });
    this.stream.on('error', (error) => this.onerror?.(error));
    this.stream.on('close', () => this.onclose?.());
    // It may have ended before anyone listened.
    if (this.stream.destroyed) queueMicrotask(() => this.onclose?.());
  }

  private line(text: string) {
    if (!text.trim()) return;
    let message: JSONRPCMessage;
    try {
      const value = JSON.parse(text);
      if (value?.yana === 'ended') {
        this.ended = { code: Number(value.code), said: String(value.said ?? '') };
        return;
      }
      message = deserializeMessage(text);
    } catch {
      // Some programs also print other things there.
      return;
    }
    this.onmessage?.(message);
  }

  send(message: JSONRPCMessage) {
    return new Promise<void>((resolve, reject) =>
      this.stream.write(serializeMessage(message), (error) => (error ? reject(error) : resolve())),
    );
  }

  async close() {
    this.stream.destroy();
  }
}

// The link of each client, to say how its program ended.
const links = new WeakMap<Client, ProgramTransport>();
export const endedOf = (client: Client | undefined) => client && links.get(client)?.ended;

// A connection to the program that `open` starts. `name`: what it is called in a problem; `secrets`: its keys, which no
// problem shows.
export async function connectProgram(
  open: () => Promise<Socket>,
  name: string,
  { secrets, ...options }: { secrets: string[]; signal?: AbortSignal; held?: Held },
): Promise<Client> {
  let transport: ProgramTransport | undefined;
  // The SDK does not hear a stop while it asks which protocol the program speaks.
  const stop = () => void transport?.close();
  options.signal?.addEventListener('abort', stop);
  try {
    const client = await connectOver(
      async () => {
        transport = new ProgramTransport(await open());
        if (options.signal?.aborted) stop();
        return transport;
      },
      { ...options, timeout: PROGRAM_START_MS },
    );
    if (transport) links.set(client, transport);
    return client;
  } catch (error) {
    throw programProblem(error, name, transport?.ended, secrets);
  } finally {
    options.signal?.removeEventListener('abort', stop);
  }
}

// Why a program could not be used, in words for the person and the model.
export function programProblem(
  error: unknown,
  name: string,
  ended: ProgramTransport['ended'],
  secrets: string[],
): ServerProblem {
  if (error instanceof ServerProblem) return error;
  if (error instanceof ComputerServiceError)
    return new ServerProblem(
      'unreachable',
      say('plugins.couldNotStart', {
        server: name,
        reason: { ...error.said, message: error.message.replace(/\.$/, '') },
      }),
    );
  if (ended) {
    const detail = plain(hidden(ended.said, secrets).slice(-600), 600);
    const values = { server: name, code: ended.code };
    return new ServerProblem(
      'server',
      detail ? say('plugins.stoppedSaying', { ...values, detail }) : say('plugins.stopped', values),
    );
  }
  const text = error instanceof Error ? error.message : String(error);
  if (/timed? ?out|timeout/i.test(text)) return new ServerProblem('timeout', say('plugins.slow', { server: name }));
  return new ServerProblem(
    'server',
    say('plugins.failed', { server: name, detail: plain(hidden(text, secrets), 300) }),
  );
}
