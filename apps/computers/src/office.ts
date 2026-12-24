import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ComputerError } from './computers';
import { type Docker, DockerError } from './docker';
import { IMAGE, LABEL } from './names';

// Reads the text of a Word, Excel or PowerPoint file: a fixed script (reader/office.py) in a container of its own, made
// for this one file from the computers' image, without network, volumes or a writable disk.

const KINDS = ['word', 'excel', 'powerpoint'] as const;
export type OfficeText = { kind: (typeof KINDS)[number]; text: string };

export const MAX_OFFICE_BYTES = 10 * 1024 * 1024;
// The script gives at most 2,000,000 characters, of up to four bytes, more once written as JSON.
const MAX_OUTPUT = 16 * 1024 * 1024;
const script = readFileSync(new URL('../reader/office.py', import.meta.url), 'utf8');

export function office(docker: Docker, installation: string, limitMs = 60_000) {
  async function run(name: string, bytes: Readable, stop: AbortSignal, reading: () => void): Promise<OfficeText> {
    await docker
      .call('POST', `/containers/create?name=${name}`, {
        Image: IMAGE,
        // Ends by itself, and Docker then removes it, when this service is gone.
        Entrypoint: ['sleep', '120'],
        Cmd: [],
        User: 'yana',
        Labels: { [LABEL.installation]: installation },
        HostConfig: {
          AutoRemove: true,
          NetworkMode: 'none',
          Memory: 1024 ** 3,
          MemorySwap: 1024 ** 3,
          NanoCpus: 1e9,
          PidsLimit: 64,
          ReadonlyRootfs: true,
          Tmpfs: { '/tmp': 'size=64m' },
          CapDrop: ['ALL'],
          SecurityOpt: ['no-new-privileges'],
        },
      })
      .catch((error) => {
        if (error instanceof DockerError && error.status === 404)
          throw new ComputerError('image', 'The computer image is missing. Run ./install.sh on the server.');
        throw error;
      });
    stop.throwIfAborted();
    await docker.call('POST', `/containers/${name}/start`);
    stop.throwIfAborted();
    const { stream, ended } = await docker.command(name, ['python3', '-I', '-c', script]);
    reading();
    const output = (async () => {
      const parts: Buffer[] = [];
      let size = 0;
      for await (const part of stream) {
        parts.push(part);
        size += part.length;
        // Leaving the loop closes the stream.
        if (size > MAX_OUTPUT) return null;
      }
      return Buffer.concat(parts).toString();
    })().catch(() => null);
    // A reader that ends early breaks the stream; how it ended says more.
    await pipeline(bytes, stream, { signal: stop }).catch(() => {});
    const text = await output;
    const { code, problem } = await ended();
    if (code === 3) throw new ComputerError('office-kind', 'It is not a Word, Excel or PowerPoint file');
    // Docker's own codes for a command that is not there.
    if (code === 126 || code === 127) throw new ComputerError('image', 'The computer image has no Python');
    const read = code === 0 && text !== null ? parse(text) : null;
    if (read) return read;
    console.error(`An Office file was not read: exit ${code}, ${problem.split('\n').at(-1)?.slice(0, 200)}`);
    throw new ComputerError('office-broken', 'It could not be read');
  }

  const remove = (name: string) =>
    docker.call('DELETE', `/containers/${name}?force=1`).catch((error) => {
      // 409: Docker is removing it already.
      if (error instanceof DockerError && (error.status === 404 || error.status === 409)) return;
      console.error(`${name} was not removed: ${error instanceof Error ? error.message : error}`);
    });

  // `signal`: the caller left.
  async function read(bytes: Readable, signal: AbortSignal): Promise<OfficeText> {
    const name = `yana-office-${randomUUID()}`;
    const stop = AbortSignal.any([signal, AbortSignal.timeout(limitMs)]);
    let reading = false;
    const work = run(name, bytes, stop, () => {
      reading = true;
    });
    // Removed without waiting: Docker takes seconds for it.
    const clean = () => void remove(name);
    work.then(clean, clean);
    const stopped = new Promise<never>((_, reject) => {
      stop.addEventListener('abort', () => reject(stop.reason), { once: true });
    });
    try {
      return await Promise.race([work, stopped]);
    } catch (error) {
      if (stop.aborted) {
        // What still reads ends with its container, before the next file is taken.
        await remove(name);
        if (reading) {
          console.error('An Office file was not read: it took too long, or its caller left');
          throw new ComputerError('office-broken', 'It took too long to read');
        }
        throw new ComputerError('docker', 'Docker did not answer in time');
      }
      if (error instanceof ComputerError) throw error;
      throw new ComputerError('docker', error instanceof Error ? error.message : String(error));
    }
  }

  return { read };
}

export type Office = ReturnType<typeof office>;

function parse(output: string): OfficeText | null {
  try {
    const { kind, text } = JSON.parse(output) as OfficeText;
    return KINDS.includes(kind) && typeof text === 'string' ? { kind, text } : null;
  } catch {
    return null;
  }
}
