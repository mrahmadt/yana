import { createHash } from 'node:crypto';
import {
  type GitHubList,
  type GitHubPreview,
  PLUGIN_NAME_MAX,
  PLUGIN_SKILLS_MAX,
  readSkillFile,
  SKILL_DESCRIPTION_MAX,
  SKILL_INSTRUCTIONS_MAX,
  SKILL_NAME,
  SKILL_NAME_MAX,
  type SkillInput,
  skillNameOf,
} from '@app/contracts';
import {
  LIST_FILES,
  LISTED_MAX,
  listedPlugins,
  MANIFESTS,
  objectIn,
  PACKAGE_SERVERS_MAX,
  packageName,
  packageServers,
  SERVER_FILES,
} from './package';

// Reads a plugin package (skills, and the servers it names) from a GitHub repository at one commit, with no git
// client: GitHub's API for the commit and the file tree (about two requests, of the 60 an hour GitHub allows without
// a key), and its raw host for the files. Only these two hosts, built here from the address's owner and repository;
// a redirect is not followed.
export const GITHUB_FILE_MAX = 100_000;
export const GITHUB_TOTAL_MAX = 1_000_000;
export const GITHUB_FILES_MAX = 200;
// A repository's list of plugins, which can hold hundreds.
const GITHUB_LIST_MAX = 1_000_000;

// Each request to GitHub, at most, in milliseconds.
const FETCH_TIMEOUT = 15_000;

const PART = /^[A-Za-z0-9._-]+$/;
const COMMIT = /^[0-9a-f]{40}$/;

export type GitHubAddress = { owner: string; repo: string; ref: string[] };
export type GitHubSkill = SkillInput & { files: Record<string, string> };
export type GitHubRead = Omit<GitHubPreview, 'skills'> & { skills: GitHubSkill[] };

export class GitHubProblem extends Error {}
export class InvalidGitHubSnapshot extends GitHubProblem {}

// `https://github.com/<owner>/<repo>`, with `.git`, or `/tree/<ref>/<folder>`. Null for anything else.
export function gitHubAddress(text: string): GitHubAddress | null {
  let url: URL;
  let parts: string[];
  try {
    url = new URL(text.trim());
    parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port || url.username || url.search) return null;
  const [owner, repoPart, tree, ...ref] = parts;
  const repo = repoPart?.replace(/\.git$/, '');
  if (!owner || !repo || !PART.test(owner) || !PART.test(repo) || repo === '.' || repo === '..') return null;
  if (tree === undefined) return { owner, repo, ref: [] };
  if (tree !== 'tree' || ref.length === 0 || ref.some((part) => part === '..' || part === '.')) return null;
  return { owner, repo, ref };
}

type Fetch = typeof fetch;

const NOT_FOUND = 'No repository, branch or folder was found at this address. Is it public?';

// Requests to GitHub with the admin's key, when there is one, on its API only: that is what GitHub counts, and a file that
// only the key can read stays unread. When GitHub refuses the key itself (an old one, or one that an organisation does not
// allow), the read goes without it; a used up limit is no such refusal.
export function gitHubFetch(key: () => Promise<string | null>, http: Fetch = fetch): Fetch {
  return (async (url: string, init?: RequestInit) => {
    const found = url.startsWith('https://api.github.com/') ? await key() : null;
    if (!found) return http(url, init);
    const response = await http(url, { ...init, headers: { ...init?.headers, authorization: `Bearer ${found}` } });
    const refused =
      response.status === 401 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') !== '0');
    return refused ? http(url, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT) }) : response;
  }) as Fetch;
}

// What GitHub says of a key. `private`: a classic key that also reads private repositories, which everyone on the server
// would then learn of. This request does not count against the limit.
export async function checkGitHubKey(
  key: string,
  http: Fetch = fetch,
): Promise<'ok' | 'refused' | 'private' | 'unknown'> {
  const answer = await http('https://api.github.com/rate_limit', {
    headers: { authorization: `Bearer ${key}`, 'user-agent': 'Yana' },
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  }).catch(() => null);
  if (answer?.status === 401) return 'refused';
  if (!answer?.ok) return 'unknown';
  const scopes = (answer.headers.get('x-oauth-scopes') ?? '').split(',').map((scope) => scope.trim());
  return scopes.includes('repo') ? 'private' : 'ok';
}

type TreeEntry = { path: string; mode: string; type: string; size?: number; sha?: string };

// The parts of a package that Yana does not use, by the names the plugin layouts give them.
const UNUSED: [RegExp, string][] = [
  [/(^|\/)commands\//, 'commands'],
  [/(^|\/)hooks(\/|\.json$)/, 'hooks'],
  [/(^|\/)agents\//, 'agents'],
  [/(^|\/)rules\//, 'rules'],
  // Those of the package itself are read; these belong to folders inside it.
  [/\/\.?mcp\.json$/, 'servers'],
];

// What to read exactly: the commit and folder of a preview or a list (without them, the address's newest), with the name
// and the skills a list gives.
export type GitHubAt = { commit?: string; folder?: string; name?: string; only?: string[] };

// Text, or null for bytes that are not UTF-8 or hold a NUL (which the database does not keep).
const decoder = new TextDecoder('utf-8', { fatal: true });
const asText = (bytes: Uint8Array) => {
  try {
    const decoded = decoder.decode(bytes);
    return decoded.includes('\0') ? null : decoded;
  } catch {
    return null;
  }
};

// The file lists read last, by commit, which never change: GitHub counts each one against the reads an hour it allows
// the whole server, and looking through a repository's plugins asks for the same one each time.
const TREES_KEPT = 10;
const trees = new WeakMap<Fetch, Map<string, TreeEntry[]>>();

// The files at an address: `at` its commit and folder, or the branch's newest commit.
async function openGitHub(address: GitHubAddress, at: GitHubAt | null, http: Fetch) {
  const { owner, repo } = address;
  const api = async (path: string) => {
    const response = await http(`https://api.github.com/repos/${owner}/${repo}${path}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'Yana' },
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
    }).catch(() => {
      throw new GitHubProblem('GitHub could not be reached. Try again later.');
    });
    if (response.status === 403 || response.status === 429)
      throw new GitHubProblem(
        'GitHub refused for now: it limits how much this server may read in an hour. Try again later, or ask the admin to add or check the GitHub key in the plugin settings.',
      );
    return response;
  };
  // The commit: the one given (Add, after the preview), or the branch's. A branch with "/" in its name is tried by its
  // first one, two and three parts; the rest of the address is the folder.
  let sha = at?.commit ?? null;
  let folder = at?.folder ?? '';
  let branch = '';
  if (folder.split('/').some((part) => part === '..' || part === '.' || part === '') && folder !== '')
    throw new GitHubProblem('This folder is not allowed.');
  if (!sha) {
    const tries =
      address.ref.length === 0
        ? [['HEAD']]
        : [1, 2, 3].filter((n) => n <= address.ref.length).map((n) => address.ref.slice(0, n));
    for (const ref of tries) {
      const response = await api(`/commits/${ref.map(encodeURIComponent).join('%2F')}`);
      if (response.status === 404 || response.status === 422) continue;
      if (!response.ok) throw new GitHubProblem(`GitHub answered ${response.status}.`);
      sha = String(((await response.json()) as { sha?: unknown }).sha ?? '');
      folder = address.ref.slice(ref.length).join('/');
      branch = address.ref.length > 0 ? ref.join('/') : '';
      break;
    }
    if (!sha) throw new GitHubProblem(NOT_FOUND);
  }
  if (!COMMIT.test(sha)) throw new GitHubProblem('GitHub gave no commit for this address.');

  const kept = trees.get(http) ?? new Map<string, TreeEntry[]>();
  trees.set(http, kept);
  const key = `${owner}/${repo}/${sha}`;
  let tree = kept.get(key);
  if (!tree) {
    const response = await api(`/git/trees/${sha}?recursive=1`);
    if (response.status === 404 || response.status === 422)
      throw new InvalidGitHubSnapshot(`GitHub answered ${response.status} for the files.`);
    if (!response.ok) throw new GitHubProblem(`GitHub answered ${response.status} for the files.`);
    const read = (await response.json()) as { tree?: TreeEntry[]; truncated?: boolean };
    if (read.truncated) throw new InvalidGitHubSnapshot('This repository is too large for Yana to read.');
    tree = read.tree ?? [];
    kept.set(key, tree);
    for (const oldest of kept.keys()) if (kept.size > TREES_KEPT) kept.delete(oldest);
  }
  const prefix = folder ? `${folder}/` : '';
  // Files only: no folder entries, links or submodules.
  const entries = tree.filter(
    (entry) =>
      entry.type === 'blob' &&
      (entry.mode === '100644' || entry.mode === '100755') &&
      entry.path.startsWith(prefix) &&
      !entry.path.split('/').includes('..'),
  );
  const inside = entries.map((entry) => ({ ...entry, path: entry.path.slice(prefix.length) }));
  const download = async (path: string) => {
    const response = await http(
      `https://raw.githubusercontent.com/${owner}/${repo}/${sha}/${`${prefix}${path}`.split('/').map(encodeURIComponent).join('/')}`,
      { headers: { 'user-agent': 'Yana' }, redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT) },
    ).catch(() => {
      throw new GitHubProblem('GitHub could not be reached. Try again later.');
    });
    // Listed, but not there without the key: a private repository, of which nothing is said.
    if (response.status === 404) throw new InvalidGitHubSnapshot(NOT_FOUND);
    if (!response.ok) throw new GitHubProblem(`GitHub answered ${response.status} for ${path}.`);
    return response;
  };
  const raw = async (path: string) => new Uint8Array(await (await download(path)).arrayBuffer());
  return { sha, folder, branch, inside, raw, tree, prefix, download };
}

// A managed package must account for entries the ordinary preview skips, including links and submodules.
export async function pinnedGitHub(pin: { address: string; commit: string; folder: string }) {
  const address = gitHubAddress(pin.address);
  if (!address || address.ref.length || !COMMIT.test(pin.commit)) throw new GitHubProblem('plugins.managedChanged');
  const { tree, prefix, download } = await openGitHub(address, pin, fetch);
  const ancestors = new Set<string>();
  for (const entry of tree) {
    if (!prefix.startsWith(`${entry.path}/`)) continue;
    if (entry.type !== 'tree' || entry.mode !== '040000' || ancestors.has(entry.path))
      throw new GitHubProblem('plugins.managedChanged');
    ancestors.add(entry.path);
  }
  return {
    entries: tree
      .filter((entry) => entry.path.startsWith(prefix))
      .map((entry) => ({
        ...entry,
        path: entry.path.slice(prefix.length),
      })),
    async text(path: string, size: number, sha: string) {
      const reader = (await download(path)).body?.getReader();
      if (!reader) return null;
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) {
          if (offset !== size) return null;
          // Git hashes the blob header and original bytes, before UTF-8 decoding strips a BOM.
          const blob = createHash('sha1').update(`blob ${size}\0`).update(bytes).digest('hex');
          return blob === sha ? asText(bytes) : null;
        }
        if (offset + value.length > size) {
          await reader.cancel();
          return null;
        }
        bytes.set(value, offset);
        offset += value.length;
      }
    },
  };
}

// What an address holds: the plugins its repository lists, to pick one, or else the plugin there. `at`: only the plugin.
export async function previewGitHub(
  address: GitHubAddress,
  at: GitHubAt | null,
  http: Fetch = fetch,
): Promise<GitHubRead | GitHubList> {
  const opened = await openGitHub(address, at, http);
  return (at ? null : await listIn(address, opened)) ?? readPlugin(address, at, opened);
}

export async function readGitHub(
  address: GitHubAddress,
  at: GitHubAt | null,
  http: Fetch = fetch,
): Promise<GitHubRead> {
  return readPlugin(address, at, await openGitHub(address, at, http));
}

type Opened = Awaited<ReturnType<typeof openGitHub>>;

// The longest list the folder has: a repository may keep one for each app. Null when it has none, or its only plugin is
// the folder itself.
async function listIn(
  address: GitHubAddress,
  { sha, folder, branch, inside, raw }: Opened,
): Promise<GitHubList | null> {
  const here = { repository: `${address.owner}/${address.repo}`, ref: branch, commit: sha, folder };
  let plugins: GitHubList['plugins'] = [];
  for (const path of LIST_FILES) {
    const file = inside.find((entry) => entry.path === path);
    if (!file || (file.size ?? 0) > GITHUB_LIST_MAX) continue;
    const listed = listedPlugins(objectIn(asText(await raw(path))), here);
    if (listed.length > plugins.length) plugins = listed;
  }
  const [first] = plugins;
  if (!first || (plugins.length === 1 && first.from === '' && (!first.pick || first.pick.folder === folder)))
    return null;
  return { publisher: address.owner, plugins: plugins.slice(0, LISTED_MAX), more: plugins.length > LISTED_MAX };
}

// The plugin in a folder: its skills with the text files beside them, and the servers it names.
async function readPlugin(
  address: GitHubAddress,
  at: GitHubAt | null,
  { sha, folder, inside, raw }: Opened,
): Promise<GitHubRead> {
  const { owner, repo } = address;
  const unused = [
    ...new Set(UNUSED.filter(([pattern]) => inside.some((entry) => pattern.test(entry.path))).map(([, name]) => name)),
  ];
  const roots = inside
    .filter((entry) => entry.path === 'SKILL.md' || entry.path.endsWith('/SKILL.md'))
    .map((entry) => entry.path.slice(0, -'SKILL.md'.length))
    .filter((root) => !at?.only?.length || at.only.some((path) => root.startsWith(`${path}/`)))
    .sort();

  const problems: string[] = [];
  if (roots.length > PLUGIN_SKILLS_MAX) {
    problems.push(`Only the first ${PLUGIN_SKILLS_MAX} of ${roots.length} skills are taken.`);
    roots.length = PLUGIN_SKILLS_MAX;
  }
  // Each file belongs to the deepest skill folder that holds it.
  const ownerOf = (path: string) =>
    roots.filter((root) => path.startsWith(root)).sort((a, b) => b.length - a.length)[0];
  // The package's own files: its manifest, and its list of servers (in the manifest, or in the file it names).
  const own = async (path: string | undefined) => {
    const file = inside.find((entry) => entry.path === path);
    if (!file) return null;
    const read = (file.size ?? 0) > GITHUB_FILE_MAX ? null : objectIn(asText(await raw(file.path)));
    if (!read) problems.push(`${file.path} could not be read, so what it holds is left out.`);
    return read;
  };
  const present = (path: string) => inside.some((entry) => entry.path === path);
  const manifest = await own(MANIFESTS.find(present));
  const named = manifest?.mcpServers;
  const servers = packageServers(
    named && typeof named === 'object'
      ? { mcpServers: named }
      : await own(typeof named === 'string' ? named.replace(/^\.\//, '') : SERVER_FILES.find(present)),
  );
  if (servers.length > PACKAGE_SERVERS_MAX) {
    problems.push(`Only the first ${PACKAGE_SERVERS_MAX} of ${servers.length} servers are taken.`);
    servers.length = PACKAGE_SERVERS_MAX;
  }
  let total = 0;
  let count = 0;
  const skills: GitHubSkill[] = [];
  for (const root of roots) {
    const folderName = root.replace(/\/$/, '').split('/').pop() || repo;
    const where = root || 'the top folder';
    const skillFile = inside.find((entry) => entry.path === `${root}SKILL.md`);
    const skillText = (skillFile?.size ?? 0) > GITHUB_FILE_MAX ? null : asText(await raw(`${root}SKILL.md`));
    if (skillText === null) {
      problems.push(
        `The SKILL.md in ${where} is not text or larger than ${GITHUB_FILE_MAX / 1000} KB, so it is left out.`,
      );
      continue;
    }
    const body = readSkillFile(skillText);
    const name = body.name ?? skillNameOf(folderName);
    if (!SKILL_NAME.test(name) || name.length > SKILL_NAME_MAX) {
      problems.push(`The skill in ${where} has a name that is not allowed (${name || 'none'}), so it is left out.`);
      continue;
    }
    if (!body.description || body.description.length > SKILL_DESCRIPTION_MAX) {
      problems.push(`The skill ${name} has no description of when to use it, or one too long, so it is left out.`);
      continue;
    }
    if (!body.instructions || body.instructions.length > SKILL_INSTRUCTIONS_MAX) {
      problems.push(
        `The skill ${name} has no instructions, or more than ${SKILL_INSTRUCTIONS_MAX} characters, so it is left out.`,
      );
      continue;
    }
    if (skills.some((skill) => skill.name === name)) {
      problems.push(`Two skills are named ${name}; only the first is taken.`);
      continue;
    }
    const files: Record<string, string> = {};
    // Files that are not text or larger than a file may be, named once for the skill.
    const leftOut: string[] = [];
    for (const entry of inside) {
      if (!entry.path.startsWith(root) || entry.path === `${root}SKILL.md` || ownerOf(entry.path) !== root) continue;
      const path = entry.path.slice(root.length);
      if ((entry.size ?? 0) > GITHUB_FILE_MAX) {
        leftOut.push(path);
        continue;
      }
      if (count >= GITHUB_FILES_MAX || total + (entry.size ?? 0) > GITHUB_TOTAL_MAX) {
        problems.push(`${name}: ${path} and later files are left out: the plugin reached its size limit.`);
        break;
      }
      // Every download counts toward the limits, also one that turns out not to be text.
      count++;
      total += entry.size ?? 0;
      const content = asText(await raw(entry.path));
      if (content === null) {
        leftOut.push(path);
        continue;
      }
      files[path] = content;
    }
    if (leftOut.length > 0)
      problems.push(
        `${name}: ${leftOut.length === 1 ? '1 file is' : `${leftOut.length} files are`} left out, as not text or larger than ${GITHUB_FILE_MAX / 1000} KB: ${leftOut.slice(0, 3).join(', ')}${leftOut.length > 3 ? ', …' : '.'}`,
      );
    skills.push({ name, description: body.description, instructions: body.instructions, files });
  }
  if (skills.length === 0 && !servers.some((server) => server.address || server.program))
    throw new GitHubProblem(
      problems[0] ??
        (servers.length > 0
          ? 'Yana cannot use the servers of this package, and it has no skill.'
          : at?.name
            ? 'This plugin has no skill or server, the two parts of a plugin that Yana uses.'
            : 'No skill or server was found here: a skill is a folder with a SKILL.md file.'),
    );
  const source = `https://github.com/${owner}/${repo}${address.ref.length ? `/tree/${address.ref.map(encodeURIComponent).join('/')}` : ''}`;
  return {
    name:
      packageName({ name: at?.name }) ||
      packageName(manifest) ||
      (folder ? (folder.split('/').pop() ?? repo) : repo).slice(0, PLUGIN_NAME_MAX),
    publisher: owner,
    source,
    commit: sha,
    folder,
    skills,
    servers,
    unused,
    problems,
  };
}
