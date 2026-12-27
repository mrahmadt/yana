import {
  type GitHubAddressInput,
  GitHubAddressSchema,
  type GitHubListed,
  type PackageServer,
  PluginProgramSchema,
  ProgramReadSchema,
} from '@app/contracts';
import { plain, serverAddress } from './mcp';
import { programOf } from './program-text';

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
// person (`Bearer ${TOKEN}`); or the program it is. Otherwise why Yana cannot: it is a program of another kind (in the
// package itself, or in Docker), its address is left for the person to fill in, or it is not a public https address
// over the protocol Yana speaks. A client ID in a package is not taken: it comes back to another app's address.
function serverOf(name: string, raw: unknown): PackageServer {
  const server = record(raw) ?? {};
  const shown = nameOf(name);
  if (server.type === 'stdio' || typeof server.command === 'string') {
    const program = programIn(server);
    return { name: shown, ...(program ? { program } : { problem: 'local' }) };
  }
  const text = typeof server.url === 'string' ? server.url.trim() : '';
  if (!text || text.includes('${')) return { name: shown, problem: 'incomplete' };
  const address = server.type === 'sse' || text.length > 500 ? null : serverAddress(text);
  if (!address) return { name: shown, problem: 'address' };
  const keyed = Object.entries(record(server.headers) ?? {}).filter(([, value]) => String(value).includes('${'));
  const header = keyed.length === 1 ? keyed[0]?.[0] : undefined;
  return { name: shown, address: address.href, ...(header && /^[A-Za-z0-9-]{1,100}$/.test(header) && { header }) };
}

// The npm or PyPI program of a server, with the text that ProgramsService reads when the person connects it.
function programIn({ command, args, env }: Raw): PackageServer['program'] {
  // Not one that another command starts (`docker run … npx …`).
  if (!/(^|[\\/])(npx|uvx|cmd)(\.cmd|\.exe)?$/i.test(String(command))) return;
  const text = JSON.stringify({ command, args, env });
  const found = programOf(text);
  if ('error' in found || !ProgramReadSchema.safeParse({ text }).success) return;
  const program = PluginProgramSchema.omit({ version: true }).safeParse(found).data;
  // As the database takes it.
  return program?.args.every((each) => each.isWellFormed() && !each.includes('\0')) ? { ...program, text } : undefined;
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

// Where the same apps keep a repository's list of plugins.
export const LIST_FILES = [
  'marketplace.json',
  '.cursor-plugin/marketplace.json',
  '.grok-plugin/marketplace.json',
  '.claude-plugin/marketplace.json',
  '.codex-plugin/marketplace.json',
  '.agents/plugins/marketplace.json',
  '.github/plugin/marketplace.json',
];
export const LISTED_MAX = 1_000;

const PART = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/;
const textOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
// "./plugins/a/" as "plugins/a"; null for a path that leaves its folder.
const inner = (path: string) => {
  const parts = path.split('/').filter((part) => part && part !== '.');
  return parts.includes('..') ? null : parts.join('/');
};
// What reads a listed plugin; null when its place cannot be asked for: too long, or not proper text.
function pickOf(
  repository: string,
  ref: string,
  folder: string,
  rest: Omit<GitHubAddressInput, 'address'>,
): GitHubAddressInput | null {
  const tree = ref || folder ? ['tree', ...(ref || 'HEAD').split('/'), ...folder.split('/').filter(Boolean)] : [];
  if (tree.some((part) => !part.isWellFormed() || part === '.' || part === '..')) return null;
  const address = ['https://github.com', repository, ...tree.map(encodeURIComponent)].join('/');
  return GitHubAddressSchema.safeParse({ ...rest, address }).data ?? null;
}

// The plugins a list names. Each is a folder of this repository (`here`), read at the same commit, or a repository on
// GitHub, at the commit the list gives when it gives one.
export function listedPlugins(
  file: Raw | null,
  here: { repository: string; ref: string; commit: string; folder: string },
): GitHubListed[] {
  if (!Array.isArray(file?.plugins)) return [];
  const base = textOf(record(file.metadata)?.pluginRoot);
  return file.plugins.flatMap((raw): GitHubListed[] => {
    const entry = record(raw);
    const name = nameOf(textOf(entry?.displayName) || textOf(entry?.name));
    if (!entry || !name) return [];
    const listed = { name, description: plain(textOf(entry.description).toWellFormed(), 300) };
    const source = record(entry.source) ?? { path: textOf(entry.source) || '.' };
    const only = Array.isArray(entry.skills)
      ? entry.skills.flatMap((each) => inner(textOf(each)) ?? []).filter((each) => each !== '')
      : [];
    const picked = { name, ...(only.length > 0 && { only: only.slice(0, 200) }) };
    const remote = textOf(source.url) || textOf(source.repo);
    const local = !remote && typeof source.path === 'string';
    const path = inner(local && base ? `${base}/${source.path}` : textOf(source.path));
    if (path === null) return [{ ...listed, from: '', pick: null }];
    if (local) {
      const folder = [here.folder, path].filter(Boolean).join('/');
      const at = { ...picked, commit: here.commit, folder };
      return [{ ...listed, from: '', pick: pickOf(here.repository, here.ref, folder, at) }];
    }
    const [owner = '', repo = '', ...rest] = remote
      .replace(/^https:\/\/github\.com\//, '')
      .replace(/\.git$/, '')
      .split('/');
    if (!PART.test(owner) || !PART.test(repo) || rest.length > 0) return [{ ...listed, from: '', pick: null }];
    const commit = /^[0-9a-f]{40}$/.exec(textOf(source.sha))?.[0];
    const from = `${owner}/${repo}`;
    const at = { ...picked, ...(commit && { commit, folder: path }) };
    return [{ ...listed, from, pick: pickOf(from, textOf(source.ref), path, at) }];
  });
}
