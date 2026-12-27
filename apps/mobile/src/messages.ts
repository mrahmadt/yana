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

// A page that a notification, a widget or the app's icon may open.
export const isChatPath = (path: unknown): path is string => typeof path === 'string' && path.startsWith('/s/');

// The link of a widget. Any app or web page can send one, so it opens a chat and nothing else.
export function widgetPath(url: string | null | undefined): string | null {
  const path = /^yana:\/\/open\?path=(.+)$/.exec(url ?? '')?.[1];
  try {
    const page = path && decodeURIComponent(path);
    return page && /^\/s\/[\w-]+\/[ag]\/[\w-]+$/.test(page) ? page : null;
  } catch {
    return null;
  }
}

export function fileName(name: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes.
  const safe = name.replace(/[/\\:*?"<>|\u0000-\u001f]+/g, '_').replace(/^\.+/, '');
  if (safe.length <= 120) return safe || 'file';
  const ending = /\.[^.]{1,10}$/.exec(safe)?.[0] ?? '';
  return safe.slice(0, 120 - ending.length) + ending;
}

// As `PHONE_LINK_PATH` of the contracts, from which the app takes types only.
const LINK_PATH = '/connect-phone';

// The QR code of Settings › Mobile app: the server's address, and the page there that signs this phone in.
export function readCode(data: string): { server: string; open: string | null } | null {
  const server = /^https?:\/\//i.test(data) ? addressFromInput(data) : null;
  if (!server) return null;
  const code = /^https?:\/\/[^/]+\/connect-phone#([\w-]{20,100})$/i.exec(data)?.[1];
  return { server, open: code ? `${LINK_PATH}#${code}` : null };
}
