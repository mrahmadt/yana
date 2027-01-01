// What the shell lets the server's pages do. Kept apart from Electron so that it can be tested alone.

// The origin of a Yana server's address, or null when it is not a web address.
export function serverOrigin(address: string): string | null {
  try {
    const url = new URL(address);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

// The origin of an address the person typed. Without a scheme it is taken as http, as most servers at home are.
export function addressFromInput(text: string): string | null {
  const address = text.trim();
  if (!address) return null;
  return serverOrigin(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `http://${address}`);
}

// Whether an answer of /api/setup/status comes from a Yana server.
export function isYanaStatus(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false;
  const { state, serverName } = body as Record<string, unknown>;
  return typeof state === 'string' && typeof serverName === 'string';
}

// Whether an HTTP status says that the server itself did not answer: a proxy or Yana Cloud answers for one that is off or
// gone (as the phone app reads it, apps/mobile/src/server-screen.tsx).
export const serverIsAway = (status: number): boolean => status >= 502 && status <= 504;

// The relative path of a file of the app's own page for a yana-app:// address, or null when the address is of
// another host or leaves the page's folder. The caller joins it to the folder.
export function pageFile(host: string, pathname: string): string | null {
  if (host !== 'connect') return null;
  let path: string;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const parts = path.split(/[/\\]+/).filter(Boolean);
  if (parts.length === 0 || parts.some((part) => part === '..' || part === '.' || part.includes(':'))) return null;
  return parts.join('/');
}

// Where a link goes: the server's own pages stay in Yana; web, mail and phone links open in the person's own apps;
// anything else (files, other programs' links) goes nowhere.
export type LinkTarget = 'yana' | 'outside' | 'refuse';

const OUTSIDE = new Set(['http:', 'https:', 'mailto:', 'tel:']);

export function linkTarget(address: string, origin: string): LinkTarget {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return 'refuse';
  }
  if (url.origin === origin) return 'yana';
  return OUTSIDE.has(url.protocol) ? 'outside' : 'refuse';
}

// The browser permissions the server's pages may have: the clipboard (copy buttons, the computer's screen) and full
// screen. Nothing for any other origin. Notifications are shown by the app itself (see noteOf).
const ALLOWED = new Set(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen']);

export function allowPermission(permission: string, requesting: string, origin: string): boolean {
  return serverOrigin(requesting) === origin && ALLOWED.has(permission);
}

// A notification the server's page asks the app to show, or null when it is not one. Texts are cut to what a
// notification shows. `icon`: the assistant's picture as a PNG data URL; anything else, or one too large, is left out.
export type Note = { title: string; body: string; tag: string; silent: boolean; icon?: string };
const PNG = 'data:image/png;base64,';
// A picture of 256 by 256 pixels fits, however little it compresses.
const ICON_MAX = 400_000;
export function noteOf(value: unknown): Note | null {
  if (typeof value !== 'object' || value === null) return null;
  const { title, body, tag, silent, icon } = value as Record<string, unknown>;
  if (typeof title !== 'string' || !title.trim() || typeof body !== 'string' || typeof tag !== 'string') return null;
  return {
    title: title.slice(0, 200),
    body: body.slice(0, 500),
    tag: tag.slice(0, 100),
    silent: silent === true,
    ...(typeof icon === 'string' && icon.startsWith(PNG) && icon.length <= ICON_MAX && { icon }),
  };
}

// The one certificate that the phone and desktop apps are to accept although its server made it itself, for the direct
// way at home (DirectPin in apps/web/src/phone/bridge.ts).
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
  // Written the one usual way: 010 or 0xa is another number to a browser.
  if (parts.length !== 4 || parts.join('.') !== host || parts.some((part) => !(part >= 0 && part <= 255))) return false;
  const [a, b = 0] = parts;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}
