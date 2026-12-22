import {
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
import { MANIFESTS, objectIn, PACKAGE_SERVERS_MAX, packageName, packageServers, SERVER_FILES } from './package';

// Reads a plugin package (skills, and the servers it names) from a GitHub repository at one commit, with no git client: GitHub's API for the commit and the file
// tree (about two requests, of the 60 an hour GitHub allows without a key), and its raw host for the files. Only these
// two hosts, built here from the address's owner and repository; a redirect is not followed.

export const GITHUB_FILE_MAX = 100_000;
export const GITHUB_TOTAL_MAX = 1_000_000;
export const GITHUB_FILES_MAX = 200;

// Each request to GitHub, at most, in milliseconds.
const FETCH_TIMEOUT = 15_000;

const PART = /^[A-Za-z0-9._-]+$/;
const COMMIT = /^[0-9a-f]{40}$/;

export type GitHubAddress = { owner: string; repo: string; ref: string[] };
export type GitHubSkill = SkillInput & { files: Record<string, string> };
export type GitHubRead = Omit<GitHubPreview, 'skills'> & { skills: GitHubSkill[] };

export class GitHubProblem extends Error {}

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
type TreeEntry = { path: string; mode: string; type: string; size?: number };

// The parts of a package that Yana does not use, by the names the plugin layouts give them.
const UNUSED: [RegExp, string][] = [
  [/(^|\/)commands\//, 'commands'],
  [/(^|\/)hooks(\/|\.json$)/, 'hooks'],
  [/(^|\/)agents\//, 'agents'],
  [/(^|\/)rules\//, 'rules'],
  // Those of the package itself are read; these belong to folders inside it.
  [/\/\.?mcp\.json$/, 'servers'],
];

// `at`: the commit and folder that a preview read, to add exactly that; null to read the branch's newest commit.
export async function readGitHub(
  address: GitHubAddress,
  at: { commit: string; folder: string } | null,
  http: Fetch = fetch,
): Promise<GitHubRead> {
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
      throw new GitHubProblem('GitHub refused for now: it allows a few reads an hour without a key. Try again later.');
    return response;
  };
  // The commit: the one given (Add, after the preview), or the branch's. A branch with "/" in its name is tried by its
  // first one, two and three parts; the rest of the address is the folder.
  let sha = at?.commit ?? null;
  let folder = at?.folder ?? '';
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
      break;
    }
    if (!sha) throw new GitHubProblem('No repository, branch or folder was found at this address. Is it public?');
  }
  if (!COMMIT.test(sha)) throw new GitHubProblem('GitHub gave no commit for this address.');

  const treeResponse = await api(`/git/trees/${sha}?recursive=1`);
  if (!treeResponse.ok) throw new GitHubProblem(`GitHub answered ${treeResponse.status} for the files.`);
  const tree = (await treeResponse.json()) as { tree?: TreeEntry[]; truncated?: boolean };
  if (tree.truncated) throw new GitHubProblem('This repository is too large for Yana to read.');
  const prefix = folder ? `${folder}/` : '';
  // Files only: no folder entries, links or submodules.
  const entries = (tree.tree ?? []).filter(
    (entry) =>
      entry.type === 'blob' &&
      (entry.mode === '100644' || entry.mode === '100755') &&
      entry.path.startsWith(prefix) &&
      !entry.path.split('/').includes('..'),
  );
  const inside = entries.map((entry) => ({ ...entry, path: entry.path.slice(prefix.length) }));
  const unused = [
    ...new Set(UNUSED.filter(([pattern]) => inside.some((entry) => pattern.test(entry.path))).map(([, name]) => name)),
  ];
  const roots = inside
    .filter((entry) => entry.path === 'SKILL.md' || entry.path.endsWith('/SKILL.md'))
    .map((entry) => entry.path.slice(0, -'SKILL.md'.length))
    .sort();

  const problems: string[] = [];
  if (roots.length > PLUGIN_SKILLS_MAX) {
    problems.push(`Only the first ${PLUGIN_SKILLS_MAX} of ${roots.length} skills are taken.`);
    roots.length = PLUGIN_SKILLS_MAX;
  }
  // Each file belongs to the deepest skill folder that holds it.
  const ownerOf = (path: string) =>
    roots.filter((root) => path.startsWith(root)).sort((a, b) => b.length - a.length)[0];
  const raw = async (path: string) => {
    const response = await http(
      `https://raw.githubusercontent.com/${owner}/${repo}/${sha}/${`${prefix}${path}`.split('/').map(encodeURIComponent).join('/')}`,
      { headers: { 'user-agent': 'Yana' }, redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT) },
    ).catch(() => {
      throw new GitHubProblem('GitHub could not be reached. Try again later.');
    });
    if (!response.ok) throw new GitHubProblem(`GitHub answered ${response.status} for ${path}.`);
    return new Uint8Array(await response.arrayBuffer());
  };
  const decoder = new TextDecoder('utf-8', { fatal: true });
  // Text, or null for bytes that are not UTF-8 or hold a NUL (which the database does not keep).
  const asText = (bytes: Uint8Array) => {
    try {
      const decoded = decoder.decode(bytes);
      return decoded.includes('\0') ? null : decoded;
    } catch {
      return null;
    }
  };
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
  if (skills.length === 0 && !servers.some((server) => server.address))
    throw new GitHubProblem(
      problems[0] ??
        (servers.length > 0
          ? 'Yana cannot use the servers of this package, and it has no skill.'
          : 'No skill or server was found here: a skill is a folder with a SKILL.md file.'),
    );
  const source = `https://github.com/${owner}/${repo}${address.ref.length ? `/tree/${address.ref.map(encodeURIComponent).join('/')}` : ''}`;
  return {
    name: packageName(manifest) || (folder ? (folder.split('/').pop() ?? repo) : repo).slice(0, PLUGIN_NAME_MAX),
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
