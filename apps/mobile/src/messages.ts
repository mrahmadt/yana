import { addressFromInput } from '../../desktop/src/rules';

// What the server's page asks of the app. The page's own script (page-script.ts) sends each with a key that only the
// top page has: a plugin's view is a frame inside the page, and what it sends is dropped.
export type PageMessage = { id: number | null; name: string; args: unknown };

export function readMessage(data: string, key: string): PageMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { key: given, id, name, args } = value as Record<string, unknown>;
  if (given !== key || typeof name !== 'string') return null;
  return { id: typeof id === 'number' ? id : null, name, args };
}

// A file that the page downloads: its name as a name of the phone's disk, and its content in base64.
export type PageFile = { name: string; type: string; data: string };

export function readFile(args: unknown): PageFile | null {
  if (typeof args !== 'object' || args === null) return null;
  const { name, type, data } = args as Record<string, unknown>;
  if (typeof name !== 'string' || typeof type !== 'string' || typeof data !== 'string') return null;
  return { name: fileName(name), type, data };
}

// A download that the app does itself, to the phone's disk: its name, and the link that works once for it.
export function readDownload(args: unknown): { name: string; link: string } | null {
  if (typeof args !== 'object' || args === null) return null;
  const { name, link } = args as Record<string, unknown>;
  return typeof name === 'string' && typeof link === 'string' && /^[\w-]{32}$/.test(link)
    ? { name: fileName(name), link }
    : null;
}

// What holding the app's icon offers: a name, and the page it opens.
export type IconAction = { id: 'chat' | 'dictate'; title: string; subtitle?: string; path: string };

export function readIconActions(args: unknown): IconAction[] {
  if (!Array.isArray(args)) return [];
  return args.slice(0, 4).flatMap((each) => {
    const { id, title, subtitle, path } = (each ?? {}) as Record<string, unknown>;
    if ((id !== 'chat' && id !== 'dictate') || typeof title !== 'string' || !isChatPath(path)) return [];
    return [{ id, title, path, ...(typeof subtitle === 'string' && { subtitle }) }];
  });
}

// A page that a notification or the app's icon may open.
export const isChatPath = (path: unknown): path is string => typeof path === 'string' && path.startsWith('/s/');

export function fileName(name: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes.
  const safe = name.replace(/[/\\:*?"<>|\u0000-\u001f]+/g, '_').replace(/^\.+/, '');
  if (safe.length <= 120) return safe || 'file';
  const ending = /\.[^.]{1,10}$/.exec(safe)?.[0] ?? '';
  return safe.slice(0, 120 - ending.length) + ending;
}

// The one certificate that the web view is to accept, for the direct way at home (DirectPin in
// apps/web/src/phone/bridge.ts).
export type HomePin = { host: string; port: number; key: string };

// Null for no pin, and for anything but an address of a home network: the page may not make the app trust a certificate
// on the internet.
export function readPin(args: unknown): HomePin | null {
  if (typeof args !== 'object' || args === null) return null;
  const { url, key } = args as Record<string, unknown>;
  if (typeof url !== 'string' || typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) return null;
  const [, host = '', port] = /^https:\/\/([a-z0-9.-]+):([1-9]\d{0,4})$/.exec(url) ?? [];
  return isPrivate(host) && Number(port) <= 65_535 ? { host, port: Number(port), key } : null;
}

function isPrivate(host: string): boolean {
  if (/^([a-z0-9-]+\.)+local$/.test(host)) return true;
  const parts = host.split('.').map(Number);
  // Written the one usual way: 010 or 0xa is another number to the web view.
  if (parts.length !== 4 || parts.join('.') !== host || parts.some((part) => !(part >= 0 && part <= 255))) return false;
  const [a, b = 0] = parts;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

// As `PHONE_LINK_PATH` of the contracts, from which the app takes types only.
const LINK_PATH = '/connect-phone';

// The QR code of Settings › Phone app: the server's address, and the page there that signs this phone in.
export function readCode(data: string): { server: string; open: string | null } | null {
  const server = /^https?:\/\//i.test(data) ? addressFromInput(data) : null;
  if (!server) return null;
  const code = /^https?:\/\/[^/]+\/connect-phone#([\w-]{20,100})$/i.exec(data)?.[1];
  return { server, open: code ? `${LINK_PATH}#${code}` : null };
}
