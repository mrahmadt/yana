import { describe, expect, it } from 'vitest';
import { GitHubProblem, gitHubAddress, readGitHub } from './github';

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
        { path: '.mcp.json' },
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

  it('says plainly when there is no skill, no repository, or GitHub refuses', async () => {
    const none = fakeGitHub([{ path: 'README.md' }], {});
    await expect(readGitHub(gitHubAddress('https://github.com/acme/tools') as never, null, none.http)).rejects.toThrow(
      'No skill was found here',
    );
    await expect(
      readGitHub(gitHubAddress('https://github.com/acme/tools/tree/nope') as never, null, none.http),
    ).rejects.toThrow('No repository, branch or folder');
    const refused = (async () => new Response('', { status: 403 })) as typeof fetch;
    await expect(readGitHub(gitHubAddress('https://github.com/acme/tools') as never, null, refused)).rejects.toThrow(
      GitHubProblem,
    );
  });
});
