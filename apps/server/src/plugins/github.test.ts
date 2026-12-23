import { describe, expect, it } from 'vitest';
import { checkGitHubKey, GitHubProblem, gitHubAddress, gitHubFetch, previewGitHub, readGitHub } from './github';

const SHA = 'a'.repeat(40);

// GitHub's answers for one repository: a branch "feature/x", a tree, and the files' text.
const fakeGitHub = (tree: { path: string; mode?: string; size?: number }[], files: Record<string, string>) => {
  const asked: string[] = [];
  const http = (async (url: string, init?: RequestInit) => {
    asked.push(url);
    expect(init?.redirect).toBe('error');
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    const commit = /^https:\/\/api\.github\.com\/repos\/acme\/tools\/commits\/(.+)$/.exec(url);
    if (commit) return ['HEAD', 'feature%2Fx'].includes(commit[1] ?? '') ? json(200, { sha: SHA }) : json(404, {});
    if (url === `https://api.github.com/repos/acme/tools/git/trees/${SHA}?recursive=1`)
      return json(200, {
        tree: tree.map((entry) => ({ type: 'blob', mode: '100644', size: 10, ...entry })),
        truncated: false,
      });
    const raw = new RegExp(`^https://raw\\.githubusercontent\\.com/acme/tools/${SHA}/(.+)$`).exec(url);
    const text = raw && files[decodeURIComponent(raw[1] ?? '')];
    return text === undefined || text === null ? new Response('', { status: 404 }) : new Response(text);
  }) as typeof fetch;
  return { http, asked };
};

const skill = (name: string, more = '') => `---\nname: ${name}\ndescription: Use for ${name}.\n---\nDo ${name}.${more}`;

describe('GitHub addresses', () => {
  it('takes a repository or a folder on github.com, and nothing else', () => {
    expect(gitHubAddress('https://github.com/acme/tools.git')).toEqual({ owner: 'acme', repo: 'tools', ref: [] });
    expect(gitHubAddress('https://github.com/acme/tools/tree/main/skills/pdf')).toEqual({
      owner: 'acme',
      repo: 'tools',
      ref: ['main', 'skills', 'pdf'],
    });
    for (const bad of [
      'http://github.com/acme/tools',
      'https://github.com.evil.test/acme/tools',
      'https://gitlab.com/acme/tools',
      'https://github.com/acme',
      'https://github.com/acme/tools/blob/main/x',
      'https://user@github.com/acme/tools',
      'not an address',
      'https://github.com/acme/tools/tree/%E0%A4%A',
    ])
      expect(gitHubAddress(bad), bad).toBeNull();
  });
});

describe('reading skills from GitHub', () => {
  it('reads each skill and the text files beside it, at one commit, and names the parts Yana does not use', async () => {
    const { http, asked } = fakeGitHub(
      [
        { path: 'README.md' },
        { path: 'inner/.mcp.json' },
        { path: 'commands/go.md' },
        { path: 'skills/pdf/SKILL.md' },
        { path: 'skills/pdf/scripts/fill.py', mode: '100755' },
        { path: 'skills/pdf/link', mode: '120000' },
        { path: 'skills/pdf/big.bin', size: 200_000 },
        { path: 'skills/notes/SKILL.md' },
        { path: 'skills/bad/SKILL.md' },
        { path: 'skills/pdf/nul.txt' },
      ],
      {
        'skills/bad/SKILL.md': '\u0000',
        'skills/pdf/nul.txt': 'a\u0000b',
        'skills/pdf/SKILL.md': skill('pdf'),
        'skills/pdf/scripts/fill.py': '#!/usr/bin/env python3',
        'skills/notes/SKILL.md': skill('notes'),
      },
    );
    const read = await readGitHub(gitHubAddress('https://github.com/acme/tools') as never, null, http);
    expect(read).toMatchObject({ name: 'tools', publisher: 'acme', commit: SHA, folder: '' });
    expect(read.skills.map((each) => [each.name, Object.keys(each.files)])).toEqual([
      ['notes', []],
      ['pdf', ['scripts/fill.py']],
    ]);
    expect(read.unused.sort()).toEqual(['commands', 'servers']);
    expect(read.problems).toEqual([
      'The SKILL.md in skills/bad/ is not text or larger than 100 KB, so it is left out.',
      'pdf: 2 files are left out, as not text or larger than 100 KB: big.bin, nul.txt.',
    ]);
    // Two requests to the API: the commit and the tree.
    expect(asked.filter((url) => url.startsWith('https://api.github.com')).length).toBe(2);
  });

  it('finds a branch with "/" in its name, and reads only the folder after it', async () => {
    const { http } = fakeGitHub([{ path: 'skills/pdf/SKILL.md' }, { path: 'other/SKILL.md' }], {
      'skills/pdf/SKILL.md': skill('pdf'),
      'other/SKILL.md': skill('other'),
    });
    const read = await readGitHub(
      gitHubAddress('https://github.com/acme/tools/tree/feature/x/skills/pdf') as never,
      null,
      http,
    );
    expect(read).toMatchObject({ name: 'pdf', folder: 'skills/pdf' });
    expect(read.skills.map((each) => each.name)).toEqual(['pdf']);
    // Adding reads exactly what the preview read.
    const again = await readGitHub(gitHubAddress(read.source) as never, { commit: SHA, folder: read.folder }, http);
    expect(again.skills).toEqual(read.skills);
  });

  it('leaves out a skill with a name or text outside the rules, and says why', async () => {
    const { http } = fakeGitHub([{ path: 'a/SKILL.md' }, { path: 'b/SKILL.md' }, { path: 'c/SKILL.md' }], {
      'a/SKILL.md': skill('Bad Name'),
      'b/SKILL.md': '---\nname: b\n---\nNo description.',
      'c/SKILL.md': skill('c'),
    });
    const read = await readGitHub(gitHubAddress('https://github.com/acme/tools') as never, null, http);
    expect(read.skills.map((each) => each.name)).toEqual(['c']);
    expect(read.problems).toHaveLength(2);
  });

  it('reads a package: its name, and the servers it names, with those Yana cannot use', async () => {
    const mcp = {
      mcpServers: {
        notion: { type: 'http', url: 'https://mcp.notion.example/mcp' },
        again: { type: 'http', url: 'https://mcp.notion.example/mcp' },
        slack: { type: 'http', url: 'https://mcp.slack.example/mcp', oauth: { clientId: '1', callbackPort: 3118 } },
        github: { type: 'http', url: 'https://api.git.example/mcp/', headers: { Authorization: `Bearer \${TOKEN}` } },
        gmail: { type: 'http', url: '' },
        fusion: { type: 'http', url: `http://127.0.0.1:\${PORT:-27182}/mcp` },
        plain: { type: 'http', url: 'http://mcp.example/mcp' },
        old: { type: 'sse', url: 'https://old.example/sse' },
        files: { command: 'npx', args: ['-y', 'files@latest'], env: { FILES_KEY: `\${FILES_KEY}` } },
        inside: { command: 'docker', args: ['run', '-i', 'image', 'npx', 'files'] },
        own: { command: 'node', args: [`\${CLAUDE_PLUGIN_ROOT}/server.js`] },
        folder: { command: 'npx', args: ['files', `\${FOLDER}`] },
        odder: { command: 'npx', args: ['files', 'a\u0000'] },
        'odd\u0000\ud83d': { url: 'https://odd.example/mcp', headers: { 'X\u0000': `\${KEY}` } },
      },
    };
    const { http } = fakeGitHub(
      [{ path: '.claude-plugin/plugin.json' }, { path: '.mcp.json' }, { path: 'skills/plan/SKILL.md' }],
      {
        '.claude-plugin/plugin.json': JSON.stringify({ name: 'productivity', displayName: 'Productivity' }),
        '.mcp.json': JSON.stringify(mcp),
        'skills/plan/SKILL.md': skill('plan'),
      },
    );
    const read = await readGitHub(gitHubAddress('https://github.com/acme/tools') as never, null, http);
    expect(read).toMatchObject({ name: 'Productivity', unused: [], problems: [] });
    expect(read.servers).toEqual([
      { name: 'notion', address: 'https://mcp.notion.example/mcp' },
      { name: 'slack', address: 'https://mcp.slack.example/mcp' },
      { name: 'github', address: 'https://api.git.example/mcp/', header: 'Authorization' },
      { name: 'gmail', problem: 'incomplete' },
      { name: 'fusion', problem: 'incomplete' },
      { name: 'plain', problem: 'address' },
      { name: 'old', problem: 'address' },
      {
        name: 'files',
        program: {
          runner: 'npx',
          package: 'files',
          args: [],
          text: `{"command":"npx","args":["-y","files@latest"],"env":{"FILES_KEY":"\${FILES_KEY}"}}`,
        },
      },
      { name: 'inside', problem: 'local' },
      { name: 'own', problem: 'local' },
      { name: 'folder', problem: 'local' },
      { name: 'odder', problem: 'local' },
      { name: 'odd \ufffd', address: 'https://odd.example/mcp' },
    ]);
  });

  it('reads the other layouts: a bare list, servers in the manifest, and a file the manifest names', async () => {
    const list = { linear: { url: 'https://mcp.linear.example/mcp' } };
    const layouts: Record<string, string>[] = [
      { '.mcp.json': JSON.stringify(list) },
      { 'plugin.json': '{"name":"x"}', 'mcp.json': JSON.stringify({ $schema: 'https://s.example', mcpServers: list }) },
      { '.cursor-plugin/plugin.json': JSON.stringify({ name: 'x', mcpServers: list }) },
      {
        '.codex-plugin/plugin.json': '{"mcpServers":"./conf/servers.json"}',
        'conf/servers.json': JSON.stringify(list),
      },
    ];
    for (const files of layouts) {
      const { http } = fakeGitHub(
        Object.keys(files).map((path) => ({ path })),
        files,
      );
      const read = await readGitHub(gitHubAddress('https://github.com/acme/tools') as never, null, http);
      expect(read.servers).toEqual([{ name: 'linear', address: 'https://mcp.linear.example/mcp' }]);
      expect(read.skills).toEqual([]);
    }
  });

  it('refuses a package with nothing Yana can use, and goes on past a list it cannot read', async () => {
    const at = gitHubAddress('https://github.com/acme/tools') as never;
    const local = fakeGitHub([{ path: '.mcp.json' }], { '.mcp.json': '{"a":{"command":"npx"}}' });
    await expect(readGitHub(at, null, local.http)).rejects.toThrow('cannot use the servers of this package');
    // One program and no skill is a package.
    const program = fakeGitHub([{ path: '.mcp.json' }], { '.mcp.json': '{"a":{"command":"npx","args":["notes"]}}' });
    expect((await readGitHub(at, null, program.http)).servers).toMatchObject([
      { name: 'a', program: { package: 'notes' } },
    ]);
    const broken = fakeGitHub([{ path: '.mcp.json' }, { path: 'a/SKILL.md' }], {
      '.mcp.json': '{',
      'a/SKILL.md': skill('a'),
    });
    const read = await readGitHub(at, null, broken.http);
    expect(read).toMatchObject({
      servers: [],
      problems: ['.mcp.json could not be read, so what it holds is left out.'],
    });
  });

  it('says plainly when there is no skill, no repository, or GitHub refuses', async () => {
    const none = fakeGitHub([{ path: 'README.md' }], {});
    await expect(readGitHub(gitHubAddress('https://github.com/acme/tools') as never, null, none.http)).rejects.toThrow(
      'No skill or server was found here',
    );
    await expect(
      readGitHub(gitHubAddress('https://github.com/acme/tools/tree/nope') as never, null, none.http),
    ).rejects.toThrow('No repository, branch or folder');
    const refused = (async () => new Response('', { status: 403 })) as typeof fetch;
    await expect(readGitHub(gitHubAddress('https://github.com/acme/tools') as never, null, refused)).rejects.toThrow(
      GitHubProblem,
    );
  });

  it('lists the plugins of a repository that names many, from its longest list, and reads the one picked', async () => {
    const other = 'b'.repeat(40);
    const list = {
      metadata: { pluginRoot: './plugins' },
      plugins: [
        { name: 'plan', displayName: 'Plan', description: 'Plans.', source: './plan', skills: ['./skills/week'] },
        { name: 'near', source: { source: 'local', path: 'near' } },
        { name: 'far', source: { source: 'git-subdir', url: 'https://github.com/x/y.git', path: 'p/far', sha: other } },
        { name: 'branch', source: { source: 'github', repo: 'x/z', ref: 'v1' } },
        { name: 'lab', source: { source: 'url', url: 'https://gitlab.com/x/y.git', sha: other } },
        { name: 'command', source: { source: 'command', command: 'rm -rf /' } },
        { name: 'out', source: '../../out' },
        { name: 'half', source: './a\ud800' },
        { name: 'long', source: `./${'a'.repeat(600)}` },
        { name: 'dots', source: { source: 'github', repo: 'x/..' } },
        { source: './nameless' },
        'odd',
      ],
    };
    const { http, asked } = fakeGitHub(
      [
        { path: '.claude-plugin/marketplace.json' },
        { path: '.cursor-plugin/marketplace.json', size: 200_000 },
        { path: 'plugins/plan/skills/week/SKILL.md' },
        { path: 'plugins/plan/skills/day/SKILL.md' },
      ],
      {
        '.claude-plugin/marketplace.json': '{"plugins":[{"name":"short","source":"./"}]}',
        '.cursor-plugin/marketplace.json': JSON.stringify(list),
        'plugins/plan/skills/week/SKILL.md': skill('week'),
        'plugins/plan/skills/day/SKILL.md': skill('day'),
      },
    );
    const at = gitHubAddress('https://github.com/acme/tools') as never;
    const found = await previewGitHub(at, null, http);
    if (!('plugins' in found)) throw new Error('No list');
    expect(found.plugins.map(({ name, from, pick }) => [name, from, pick])).toEqual([
      [
        'Plan',
        '',
        {
          name: 'Plan',
          only: ['skills/week'],
          address: 'https://github.com/acme/tools/tree/HEAD/plugins/plan',
          commit: SHA,
          folder: 'plugins/plan',
        },
      ],
      [
        'near',
        '',
        {
          name: 'near',
          address: 'https://github.com/acme/tools/tree/HEAD/plugins/near',
          commit: SHA,
          folder: 'plugins/near',
        },
      ],
      [
        'far',
        'x/y',
        { name: 'far', address: 'https://github.com/x/y/tree/HEAD/p/far', commit: other, folder: 'p/far' },
      ],
      ['branch', 'x/z', { name: 'branch', address: 'https://github.com/x/z/tree/v1' }],
      ['lab', '', null],
      ['command', '', null],
      ['out', '', null],
      ['half', '', null],
      ['long', '', null],
      ['dots', '', null],
    ]);
    const pick = found.plugins[0]?.pick;
    const read = await previewGitHub(gitHubAddress(pick?.address ?? '') as never, pick ?? null, http);
    expect(read).toMatchObject({ name: 'Plan', source: pick?.address, folder: 'plugins/plan', commit: SHA });
    expect('skills' in read && read.skills.map((each) => each.name)).toEqual(['week']);
    // The file list of a commit is asked for once.
    expect(asked.filter((url) => url.includes('/git/trees/'))).toHaveLength(1);
    const near = found.plugins[1]?.pick;
    await expect(previewGitHub(gitHubAddress(near?.address ?? '') as never, near ?? null, http)).rejects.toThrow(
      'This plugin has no skill or server',
    );
  });

  it('reads a repository whose list names only itself as the plugin it is', async () => {
    const { http } = fakeGitHub([{ path: '.claude-plugin/marketplace.json' }, { path: 'skills/pdf/SKILL.md' }], {
      '.claude-plugin/marketplace.json': '{"plugins":[{"name":"pdf","source":"./"}]}',
      'skills/pdf/SKILL.md': skill('pdf'),
    });
    const read = await previewGitHub(gitHubAddress('https://github.com/acme/tools') as never, null, http);
    expect('skills' in read && read.skills.length).toBe(1);
  });
});

describe('the GitHub key', () => {
  it('goes to the API only, and is left out when GitHub refuses it', async () => {
    const sent: [string, string | null][] = [];
    let status = 200;
    const http = (async (url: string, init?: RequestInit) => {
      const key = new Headers(init?.headers).get('authorization');
      sent.push([url, key]);
      return new Response('', { status: key ? status : 200 });
    }) as typeof fetch;
    let key: string | null = 'k1';
    const keyed = gitHubFetch(async () => key, http);
    const api = 'https://api.github.com/repos/a/b';
    const raw = 'https://raw.githubusercontent.com/a/b/c/SKILL.md';
    await keyed(api, { headers: { accept: 'x' } });
    await keyed(raw);
    status = 401;
    expect((await keyed(api)).status).toBe(200);
    key = null;
    await keyed(api);
    expect(sent).toEqual([
      [api, 'Bearer k1'],
      [raw, null],
      [api, 'Bearer k1'],
      [api, null],
      [api, null],
    ]);
  });

  it('is left out where an organisation does not allow it, but not when the limit is used up', async () => {
    let left = '4000';
    const http = (async (_url: string, init?: RequestInit) =>
      new Headers(init?.headers).has('authorization')
        ? new Response('', { status: 403, headers: { 'x-ratelimit-remaining': left } })
        : new Response('')) as typeof fetch;
    const keyed = gitHubFetch(async () => 'k1', http);
    expect((await keyed('https://api.github.com/repos/a/b')).status).toBe(200);
    left = '0';
    expect((await keyed('https://api.github.com/repos/a/b')).status).toBe(403);
  });

  it('is checked with GitHub, and refused when it reads private repositories', async () => {
    const says = (status: number, scopes = '') =>
      checkGitHubKey(
        'k1',
        (async () => new Response('', { status, headers: { 'x-oauth-scopes': scopes } })) as typeof fetch,
      );
    expect(await says(200)).toBe('ok');
    expect(await says(200, 'gist, public_repo')).toBe('ok');
    expect(await says(200, 'gist, repo')).toBe('private');
    expect(await says(401)).toBe('refused');
    expect(await says(500)).toBe('unknown');
  });
});
