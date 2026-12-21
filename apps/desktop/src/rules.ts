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

// The browser permissions the server's pages may have: the clipboard (copy buttons, the computer's screen), full
// screen and notifications (a reply finished while the person was elsewhere). Nothing for any other origin.
const ALLOWED = new Set(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'notifications']);

export function allowPermission(permission: string, requesting: string, origin: string): boolean {
  return serverOrigin(requesting) === origin && ALLOWED.has(permission);
}
