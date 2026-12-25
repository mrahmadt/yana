import type { Said } from '@app/text';
import { describe, expect, it } from 'vitest';
import { programOf } from './program-text';
import { ProgramsService, programPage, secretsIn } from './programs.service';

const notes = { runner: 'npx', package: 'notes-mcp', version: '', args: [], env: {} };

describe('the program that a pasted text names', () => {
  it('reads a command, also one for another app', () => {
    expect(programOf('npx -y notes-mcp')).toEqual(notes);
    expect(programOf('$ npx notes-mcp@1.2.3 --root "/home/my files" \\\n  --fast')).toEqual({
      ...notes,
      version: '1.2.3',
      args: ['--root', '/home/my files', '--fast'],
    });
    expect(programOf('claude mcp add notes --env NOTES_KEY=abc -- npx -y @acme/notes@latest')).toEqual({
      ...notes,
      package: '@acme/notes',
      version: 'latest',
      env: { NOTES_KEY: 'abc' },
    });
    expect(programOf("TOKEN='a b' npx -p @acme/tools notes-mcp -- x")).toEqual({
      ...notes,
      package: '@acme/tools',
      bin: 'notes-mcp',
      args: ['--', 'x'],
      env: { TOKEN: 'a b' },
    });
    expect(programOf('uvx --from "notes[all]==0.4.1" notes-server --local')).toEqual({
      runner: 'uvx',
      package: 'notes[all]',
      version: '0.4.1',
      bin: 'notes-server',
      args: ['--local'],
      env: {},
    });
  });

  it('reads settings, whole or only their inside, and leaves out what stands for a value', () => {
    const inside =
      '"notes": { "command": "/usr/local/bin/npx", "args": ["-y", "notes-mcp"], "env": { "KEY": "<your-key>", "KEY2": "${KEY2}", "KEY3": "your-api-key", "MODE": "read" } }';
    const expected = { ...notes, env: { KEY: '', KEY2: '', KEY3: '', MODE: 'read' } };
    expect(programOf(`{ "mcpServers": { ${inside} } }`)).toEqual(expected);
    expect(programOf(`${inside},`)).toEqual(expected);
    expect(programOf('{"command":"cmd","args":["/c","npx","-y","notes-mcp"]}')).toEqual(notes);
  });

  it('reads the settings of other apps, blanks and comments', () => {
    const one = '{"notes": {"command": "npx", "args": ["notes-mcp"], "env": {"KEY": "${input:key}"}}}';
    for (const file of [`{"mcp": {"servers": ${one}}}`, `{"mcp": ${one}}`, `{"context_servers": ${one}}`])
      expect(programOf(file)).toEqual({ ...notes, env: { KEY: '' } });
    expect(programOf('KEY=<your key> npx notes-mcp # starts it')).toEqual({ ...notes, env: { KEY: '' } });
  });

  it('says why it takes no other text', () => {
    const error = (text: string) => (programOf(text) as { error?: Said }).error?.message;
    expect(error('docker run -i notes')).toContain('npx or uvx');
    expect(error('npx')).toContain('Nothing follows');
    expect(error('npx -y github:acme/notes')).toContain('by its name');
    expect(error('uvx --from git+https://github.com/acme/notes notes')).toContain('by its name');
    expect(error('npx --registry https://x.example notes-mcp')).toContain('--registry');
    expect(error('npx -y notes-mcp && rm -rf /')).toContain('one command');
    expect(error('npx -y notes-mcp --key ${KEY}')).toContain('Put the value');
    expect(error('npx -y notes-mcp --key <KEY>')).toContain('Put the value');
    expect(error('npx -y notes-mcp --key YOUR_API_KEY')).toContain('Put the value');
    expect(error('{"mcpServers": {"notes": {')).toContain('not complete');
    expect(error('{"mcpServers": {"a": {"command": "npx"}, "b": {"command": "npx"}}}')).toContain('several');
    expect(error('{"mcpServers": {"a": {"url": "https://a.example/mcp"}}}')).toContain('Server by address');
  });
});

it('hides the values of a program that may be secret', () => {
  expect(secretsIn({ A: 'true', B: 'me@example.com', C: 'abcd-efgh', D: 'postgres://me:pass@db.example' })).toEqual([
    'abcd-efgh',
    'postgres://me:pass@db.example',
  ]);
});

it('hides an argument that is named as a secret, and no other', () => {
  const args = [
    '--api-key',
    'sk-12345678',
    '--token=tok-12345',
    'Authorization: Bearer abcdefghij',
    '--root',
    '/home/yana/notes',
  ];
  expect(secretsIn({}, args)).toEqual(['sk-12345678', 'tok-12345', 'Bearer abcdefghij', 'abcdefghij']);
});

it('gives a package of PyPI one page, however its name is spelled', () => {
  const page = (name: string) => programPage({ runner: 'uvx', package: name, version: '1.0', args: [] });
  expect(page('Notes_MCP[all]')).toBe('https://pypi.org/project/notes-mcp/1.0/');
  expect(page('notes.mcp')).toBe(page('notes-mcp'));
});

it('finds the version that a text stands for', async () => {
  const programs = new ProgramsService({} as never);
  const asked: string[] = [];
  programs.fetchImpl = (async (url: string) => {
    asked.push(url);
    return Response.json({ version: '2.0.0', info: { version: '3.1' } });
  }) as typeof fetch;
  expect(await programs.version({ runner: 'npx', package: '@acme/notes' }, 'next')).toBe('2.0.0');
  expect(await programs.version({ runner: 'uvx', package: 'acme.notes' }, 'latest')).toBe('3.1');
  await programs.version({ runner: 'uvx', package: 'notes' }, '3.1');
  expect(asked).toEqual([
    'https://registry.npmjs.org/@acme%2fnotes/next',
    'https://pypi.org/pypi/acme-notes/json',
    'https://pypi.org/pypi/notes/3.1/json',
  ]);
  await expect(programs.version({ runner: 'npx', package: 'notes' }, '^1.2')).rejects.toThrow('one version');
});
