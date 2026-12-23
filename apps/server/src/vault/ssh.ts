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
