import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { BlockList, connect as connectSocket, isIP, type Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { SshTest } from '@app/contracts';
import ssh2 from 'ssh2';

// SSH keys of the vault: making and reading a key, and connecting with it. Yana connects itself, so that no assistant
// ever holds a key.

export const SSH_CONNECT_MS = 15_000;

export type SshSecrets = { key: string; passphrase?: string };

// A key as `authorized_keys` takes it.
const line = (type: string, blob: Buffer) => `${type} ${blob.toString('base64')} yana`;

export function makeKey(): { key: string; publicKey: string } {
  const pair = ssh2.utils.generateKeyPairSync('ed25519', { comment: 'yana' });
  return { key: pair.private, publicKey: pair.public.trim() };
}

// A pasted private key: its public half, or what is wrong with it.
export function readKey(
  raw: string,
  passphrase: string | undefined,
):
  | { key: string; publicKey: string }
  | { problem: 'keyNotSsh' | 'keyPublic' | 'passphraseMissing' | 'passphraseWrong' } {
  const key = `${raw.trim().replace(/\r\n?/g, '\n')}\n`;
  const read = ssh2.utils.parseKey(key, passphrase);
  if (!(read instanceof Error)) {
    if (!read.isPrivateKey()) return { problem: 'keyPublic' };
    return { key, publicKey: line(read.type, read.getPublicSSH()) };
  }
  const locked = passphrase ? ssh2.utils.parseKey(key) : read;
  if (locked instanceof Error && /no passphrase given/i.test(locked.message))
    return { problem: passphrase ? 'passphraseWrong' : 'passphraseMissing' };
  return { problem: 'keyNotSsh' };
}

// A server's identity, as ssh-keygen prints it.
const fingerprintOf = (key: Buffer) => `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
const typeOf = (key: Buffer) => key.subarray(4, 4 + key.readUInt32BE(0)).toString('latin1');

// Yana's own machine and the network its database and other services are on. Everything else may be reached, also inside
// the person's own network.
function internal(): BlockList {
  const blocked = new BlockList();
  blocked.addSubnet('0.0.0.0', 8, 'ipv4');
  blocked.addSubnet('127.0.0.0', 8, 'ipv4');
  blocked.addSubnet('169.254.0.0', 16, 'ipv4');
  blocked.addAddress('::', 'ipv6');
  blocked.addAddress('::1', 'ipv6');
  blocked.addSubnet('fe80::', 10, 'ipv6');
  for (const each of Object.values(networkInterfaces()).flatMap((list) => list ?? [])) {
    const bits = Number(each.cidr?.split('/')[1]);
    if (bits) blocked.addSubnet(each.address, bits, each.family === 'IPv6' ? 'ipv6' : 'ipv4');
  }
  return blocked;
}

// The address to connect to, checked here and used as it is, so that a name cannot lead elsewhere afterwards.
async function reach(host: string, allowLoopback: boolean): Promise<string | 'notFound' | 'notAllowed'> {
  const found = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  const [first] = found;
  if (!first) return 'notFound';
  const blocked = internal();
  const refused = ({ address }: { address: string }) => {
    if (allowLoopback && address === '127.0.0.1') return false;
    const inner = /^::ffff:/i.test(address);
    return inner || blocked.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
  };
  return found.some(refused) ? 'notAllowed' : first.address;
}

export type SshServer = { host: string; port: number; username: string; fingerprint: string | null };

// Connects and signs in. A server whose identity is not the confirmed one is left before signing in.
export async function openSsh(
  server: SshServer,
  secrets: SshSecrets,
  allowLoopback: boolean,
): Promise<{ client: ssh2.Client; close: () => void; test: SshTest } | { client: null; test: SshTest }> {
  const address = await reach(server.host, allowLoopback);
  if (address === 'notFound' || address === 'notAllowed') return { client: null, test: { result: address } };
  return new Promise((resolve) => {
    const client = new ssh2.Client();
    const socket: Socket = connectSocket({ host: address, port: server.port });
    let identity: { fingerprint: string; type: string } | undefined;
    let ended = false;
    const close = () => {
      client.end();
      socket.destroy();
    };
    const stop = (result: SshTest['result']) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      close();
      resolve({ client: null, test: { result, ...identity } });
    };
    const timer = setTimeout(() => stop(socket.connecting ? 'unreachable' : 'failed'), SSH_CONNECT_MS);
    socket.on('error', () => stop(identity ? 'failed' : 'unreachable'));
    client.on('error', (error) => {
      if ((error as { level?: string }).level === 'client-authentication') return stop('refused');
      stop(identity && server.fingerprint && identity.fingerprint !== server.fingerprint ? 'changed' : 'failed');
    });
    client.on('close', () => stop('failed'));
    client.on('ready', () => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      resolve({ client, close, test: { result: server.fingerprint ? 'ok' : 'new', ...identity } });
    });
    try {
      client.connect({
        sock: socket,
        username: server.username,
        privateKey: secrets.key,
        passphrase: secrets.passphrase,
        readyTimeout: SSH_CONNECT_MS,
        hostVerifier: (key: Buffer) => {
          identity = { fingerprint: fingerprintOf(key), type: typeOf(key) };
          return !server.fingerprint || identity.fingerprint === server.fingerprint;
        },
      });
    } catch {
      stop('failed');
    }
  });
}

// A command is ended after this long.
export const SSH_COMMAND_MS = 120_000;
// The most of an output that is kept: its start and, longer, its end.
const KEPT_START = 100_000;
const KEPT_END = 200_000;

export type SshRun = {
  output: string;
  // The command's exit code; null when a signal or the time limit ended it, or the connection broke.
  code: number | null;
  end: 'exit' | 'time' | 'stopped' | 'lost';
};

// Runs one command, with nothing to type into it. Its output and its errors come as one text, in the order they came.
export function runSsh(
  client: ssh2.Client,
  command: string,
  signal: AbortSignal,
  limit = SSH_COMMAND_MS,
): Promise<SshRun> {
  return new Promise((resolve) => {
    let start = '';
    let rest = '';
    let left = 0;
    let code: number | null = null;
    let end: SshRun['end'] = 'lost';
    let done = false;
    let kill = () => {};
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      resolve({ output: `${start}${left ? `\n[… ${left} characters left out …]\n` : ''}${rest}`, code, end });
    };
    const add = (text: string) => {
      const room = KEPT_START - start.length;
      start += text.slice(0, Math.max(0, room));
      rest += text.slice(Math.max(0, room));
      if (rest.length > KEPT_END * 2) {
        left += rest.length - KEPT_END;
        rest = rest.slice(-KEPT_END);
      }
    };
    // The server ends the command and what it started; when it does not say so soon, the connection is left.
    const cut = (why: 'time' | 'stopped') => {
      if (done || end === 'time' || end === 'stopped') return;
      end = why;
      kill();
      setTimeout(finish, 1_000);
    };
    const stop = () => cut('stopped');
    const timer = setTimeout(() => cut('time'), limit);
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop);
    client.on('close', finish);
    client.exec(command, (error, stream) => {
      if (error) return finish();
      // The library sends no signal once the input is closed, so this goes one step under it.
      kill = () => {
        const inner = client as unknown as { _protocol: { signal(id: number, name: string): void } };
        inner._protocol.signal((stream as unknown as { outgoing: { id: number } }).outgoing.id, 'KILL');
      };
      if (end !== 'lost') return kill();
      stream.setEncoding('utf8').on('data', add);
      stream.stderr.setEncoding('utf8').on('data', add);
      stream.on('exit', (exit: number | null) => {
        code = exit;
        if (end === 'lost') end = 'exit';
      });
      stream.on('close', finish);
      stream.end();
    });
  });
}
