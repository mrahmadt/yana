import { createHash } from 'node:crypto';

// Everything about a computer in Docker is derived here from the assistant's and the space's ids, never taken from
// the caller.

export const IMAGE = process.env.COMPUTER_IMAGE || 'yana-computer:local';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

// This installation's mark on what it makes, so that another Yana on the same Docker is never touched.
// The Compose project's name is in it too, so that a copied .env on the same Docker makes another installation.
export const installationOf = (secret: string, project = 'yana') =>
  `${project}-${createHash('sha256').update(secret).digest('hex').slice(0, 12)}`;

export const LABEL = {
  installation: 'yana.installation',
  assistant: 'yana.assistant',
  space: 'yana.space',
  spec: 'yana.spec',
  // A container that copies a volume for a backup; it is no computer.
  helper: 'yana.helper',
} as const;

export const computerName = (assistantId: string) => `yana-computer-${assistantId}`;
export const networkName = (assistantId: string) => `yana-c-${assistantId}`;
// A Linux interface name holds 15 characters; the prefix lets a host rule match every computer's bridge.
export const bridgeName = (assistantId: string) => `yana-c${assistantId.replaceAll('-', '').slice(0, 9)}`;
export const homeVolume = (assistantId: string) => `yana-home-${assistantId}`;
export const sharedVolume = (spaceId: string) => `yana-shared-${spaceId}`;

// Each computer has its own small network: a /29 from 10.213.0.0/16 that no other Docker network overlaps.
const POOL = ipNumber('10.213.0.0');
const POOL_SIZE = 2 ** 16;
const BLOCK = 8;

function ipNumber(ip: string) {
  return ip.split('.').reduce((total, part) => total * 256 + Number(part), 0);
}

function ipText(value: number) {
  return [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join('.');
}

// [first, last] addresses of an IPv4 range such as 172.18.0.0/16; null for anything else (IPv6).
function range(cidr: string): [number, number] | null {
  const match = /^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/.exec(cidr);
  if (!match?.[1] || !match[2]) return null;
  const size = 2 ** (32 - Number(match[2]));
  const first = Math.floor(ipNumber(match[1]) / size) * size;
  return [first, first + size - 1];
}

export function freeSubnet(used: string[]): string | null {
  const taken = used.map(range).filter((item) => item !== null);
  for (let start = POOL; start < POOL + POOL_SIZE; start += BLOCK) {
    const end = start + BLOCK - 1;
    if (!taken.some(([first, last]) => start <= last && first <= end)) return `${ipText(start)}/29`;
  }
  return null;
}
