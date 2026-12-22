import type { PackageServer } from '@app/contracts';
import { plain, serverAddress } from './mcp';

// A plugin package's own files, in the layouts of the apps that define them: its manifest, with the name it goes by,
// and the list of its MCP servers. The first one a package has is read.
export const MANIFESTS = [
  'plugin.json',
  '.cursor-plugin/plugin.json',
  '.grok-plugin/plugin.json',
  '.claude-plugin/plugin.json',
  '.codex-plugin/plugin.json',
];
export const SERVER_FILES = ['mcp.json', '.mcp.json'];
export const PACKAGE_SERVERS_MAX = 50;

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : null;

// A name on one line, as the database takes it (no half of a character, which JSON can hold).
const nameOf = (text: string) => plain(text.toWellFormed(), 64).toWellFormed();

// The JSON object in a file's text; null when it holds none.
export function objectIn(text: string | null): Raw | null {
  try {
    return record(JSON.parse(text ?? ''));
  } catch {
    return null;
  }
}

export function packageName(manifest: Raw | null): string {
  const name = [manifest?.displayName, manifest?.name].find((each) => typeof each === 'string' && each.trim());
  return typeof name === 'string' ? nameOf(name) : '';
}

// A server as Yana can use it: its address, and the header it takes a key in when the package leaves the key to the
// person (`Bearer ${TOKEN}`). Otherwise why Yana cannot: it runs on a computer, its address is left for the person to
// fill in, or it is not a public https address over the protocol Yana speaks. A client ID in a package is not taken:
// it comes back to another app's address.
function serverOf(name: string, raw: unknown): PackageServer {
  const server = record(raw) ?? {};
  const shown = nameOf(name);
  if (server.type === 'stdio' || typeof server.command === 'string') return { name: shown, problem: 'local' };
  const text = typeof server.url === 'string' ? server.url.trim() : '';
  if (!text || text.includes('${')) return { name: shown, problem: 'incomplete' };
  const address = server.type === 'sse' || text.length > 500 ? null : serverAddress(text);
  if (!address) return { name: shown, problem: 'address' };
  const keyed = Object.entries(record(server.headers) ?? {}).filter(([, value]) => String(value).includes('${'));
  const header = keyed.length === 1 ? keyed[0]?.[0] : undefined;
  return { name: shown, address: address.href, ...(header && /^[A-Za-z0-9-]{1,100}$/.test(header) && { header }) };
}

// The servers of a package, each address once.
export function packageServers(file: Raw | null): PackageServer[] {
  const listed = Object.entries(record(file?.mcpServers) ?? (file && !('mcpServers' in file) ? file : {}))
    .filter(([name, raw]) => !name.startsWith('$') && record(raw))
    .map(([name, raw]) => serverOf(name, raw));
  return listed.filter(
    (server, n) => !server.address || listed.findIndex((each) => each.address === server.address) === n,
  );
}
