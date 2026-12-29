import { afterEach, expect, it, vi } from 'vitest';
import { GitHubProblem } from './github';
import { managedCompanion } from './managed-companion';

const commit = 'a'.repeat(40);
const github = { address: 'https://github.com/example/weather', commit, folder: 'plugin' };
const companion = { github, skills: { guide: 'required' } } as const;
const path = 'plugin/skills/guide/SKILL.md';
const text = '---\nname: guide\ndescription: For weather.\n---\nRead the forecast.';
const file = { type: 'blob', mode: '100644', path, size: text.length };
const directory = { type: 'tree', mode: '040000', path: 'plugin/skills' };

function repository(tree: unknown[], body = text, truncated = false) {
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push(url);
    expect(init.redirect).toBe('error');
    expect(new Headers(init.headers).has('authorization')).toBe(false);
    if (url === `https://api.github.com/repos/example/weather/git/trees/${commit}?recursive=1`)
      return Response.json({ tree, truncated });
    if (url === `https://raw.githubusercontent.com/example/weather/${commit}/${path}`) return new Response(body);
    return new Response('', { status: 404 });
  });
  return requests;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('reads only reviewed instructions from the public commit and selected folder', async () => {
  const requests = repository([
    directory,
    { ...directory, path: 'plugin/skills/guide' },
    file,
    { ...file, path: 'README.md' },
  ]);
  await expect(managedCompanion(companion)).resolves.toEqual([
    { name: 'guide', description: 'For weather.', instructions: 'Read the forecast.' },
  ]);
  expect(requests).toHaveLength(2);
});

it('never resolves a branch or a different repository', async () => {
  const requests = repository([file]);
  for (const change of [
    { commit: '' },
    { commit: 'main' },
    { address: 'https://github.com/-bad/weather' },
    { address: `${github.address}/tree/main` },
    { folder: '../plugin' },
  ])
    await expect(managedCompanion({ ...companion, github: { ...github, ...change } })).rejects.toThrow(GitHubProblem);
  expect(requests).toEqual([]);
});

it('rejects the entire tree before downloading any unreviewed or unsafe content', async () => {
  for (const tree of [
    [],
    [file, file],
    [file, directory, directory],
    [{ ...file, mode: '100755' }],
    [{ ...file, mode: '120000' }],
    [file, { ...file, path: 'plugin', mode: '120000' }],
    [{ ...file, size: 100_001 }],
    [file, { ...directory, mode: '160000', type: 'commit' }],
    ...[
      'hooks.json',
      '.mcp.json',
      'commands/test.md',
      'skills/other/SKILL.md',
      'skills/guide/scripts/a.sh',
      '../x',
    ].map((extra) => [file, { ...file, path: `plugin/${extra}` }]),
  ]) {
    const requests = repository(tree);
    await expect(managedCompanion(companion)).rejects.toThrow(GitHubProblem);
    expect(requests).toHaveLength(1);
  }
});

it('checks the total declared bytes before download and the actual bytes after download', async () => {
  const names = Array.from({ length: 11 }, (_, i) => `guide-${i}`);
  const requests = repository(
    names.map((name) => ({ ...file, path: `plugin/skills/${name}/SKILL.md`, size: 100_000 })),
  );
  const skills = Object.fromEntries(names.map((name) => [name, 'optional' as const]));
  await expect(managedCompanion({ github, skills })).rejects.toThrow('plugins.managedChanged');
  expect(requests).toHaveLength(1);
  repository([file], `${text}extra`);
  await expect(managedCompanion(companion)).rejects.toThrow('plugins.managedChanged');
});

it('fails closed for incomplete trees and missing recommended skills', async () => {
  repository([file], text, true);
  await expect(managedCompanion(companion)).rejects.toThrow(GitHubProblem);
  repository([file]);
  await expect(managedCompanion({ github, skills: { guide: 'required', brief: 'recommended' } })).rejects.toThrow(
    GitHubProblem,
  );
});

it('rejects conflicting or invalid frontmatter, scripts, binary and oversized instructions', async () => {
  for (const body of [
    text.replace('guide', 'other'),
    text.replace('name: guide\n', ''),
    text.replace('guide', 'guide\nname: other'),
    text.replace('guide', 'guide\nhooks: {}'),
    text.replace('Read', '#!/bin/sh\nRead'),
    `${text}\0`,
    text + 'x'.repeat(30_000),
  ]) {
    repository([{ ...file, size: body.length }], body);
    await expect(managedCompanion(companion)).rejects.toThrow(GitHubProblem);
  }
});
