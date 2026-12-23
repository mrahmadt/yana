import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebStream } from 'node:stream/web';
import { Decrypter, Encrypter } from 'age-encryption';

// The files of a backup, in the format of the public `age` program, with the recovery key as the passphrase.

// The recovery key is random, so a slow derivation adds nothing; it runs on the server's main thread.
const WORK_FACTOR = 10;

// Encrypts `source` into a new file and gives the file's size, once it is on the disk.
export async function sealTo(path: string, source: Readable, key: string, signal: AbortSignal): Promise<number> {
  const encrypter = new Encrypter();
  encrypter.setPassphrase(key);
  encrypter.setScryptWorkFactor(WORK_FACTOR);
  const sealed = await encrypter.encrypt(Readable.toWeb(source) as ReadableStream<Uint8Array>);
  // Readable by the machine's own user too, who may copy it elsewhere: it is encrypted.
  const file = createWriteStream(path, { flags: 'wx', mode: 0o644, flush: true });
  await pipeline(Readable.fromWeb(sealed as WebStream<Uint8Array>), file, { signal });
  return file.bytesWritten;
}

export async function openFrom(path: string, key: string): Promise<Readable> {
  const decrypter = new Decrypter();
  decrypter.addPassphrase(key);
  const source = Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>;
  return Readable.fromWeb((await decrypter.decrypt(source)) as WebStream<Uint8Array>);
}

// Encrypts what a command writes. The command's own result counts too: one that breaks off has also ended its output.
export async function sealCommand(
  path: string,
  command: string[],
  options: { key: string; signal: AbortSignal; env?: Record<string, string>; accept?: number[] },
): Promise<number> {
  const [program = '', ...args] = command;
  const child = spawn(program, args, {
    env: { ...process.env, ...options.env },
    stdio: ['ignore', 'pipe', 'pipe'],
    signal: options.signal,
  });
  let problem = '';
  child.stderr.on('data', (chunk: Buffer) => {
    problem = (problem + chunk.toString()).slice(-500);
  });
  const ended = new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) =>
      code !== null && (options.accept ?? [0]).includes(code)
        ? resolve()
        : reject(new Error(`${program} ended with ${code ?? 'a signal'}: ${problem.trim()}`)),
    );
  });
  // Waited for below; a failure of the file comes first.
  ended.catch(() => undefined);
  try {
    const bytes = await sealTo(path, child.stdout, options.key, options.signal);
    await ended;
    return bytes;
  } finally {
    child.kill();
  }
}
