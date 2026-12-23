import { expect, it } from 'vitest';
import { packageChanges } from './update';

const skill = (name: string, instructions = 'Do it.', files: Record<string, string> = {}) => ({
  name,
  description: `Use for ${name}.`,
  instructions,
  files,
});

it('says what a newer version changes, and nothing of what stays', () => {
  const pages = { name: 'pages', address: 'https://a.example/mcp' };
  const found = packageChanges(
    {
      skills: [
        skill('same', 'x', { 'a.py': '1' }),
        skill('text'),
        skill('files', 'x', { a: '1', b: '1' }),
        skill('old'),
      ],
      servers: [pages, { name: 'moved', address: 'https://b.example/mcp' }, { name: 'left', problem: 'local' }],
    },
    {
      skills: [
        skill('same', 'x', { 'a.py': '1' }),
        skill('text', 'Do more.'),
        skill('files', 'x', { a: '2', c: '1' }),
        skill('added', 'x', { d: '1' }),
      ],
      servers: [{ ...pages }, { name: 'moved', address: 'https://c.example/mcp' }, { name: 'more', problem: 'local' }],
    },
  );
  expect(found.skills.map(({ name, change, files }) => [name, change, files])).toEqual([
    ['text', 'changed', []],
    [
      'files',
      'changed',
      [
        { path: 'a', change: 'changed' },
        { path: 'b', change: 'gone' },
        { path: 'c', change: 'new' },
      ],
    ],
    ['added', 'new', [{ path: 'd', change: 'new' }]],
    ['old', 'gone', []],
  ]);
  expect(found.skills[0]).toMatchObject({ before: { instructions: 'Do it.' }, after: { instructions: 'Do more.' } });
  expect(found.servers.map(({ server, change }) => [server.name, change])).toEqual([
    ['moved', 'changed'],
    ['more', 'new'],
    ['left', 'gone'],
  ]);
});

it('shows a program that a newer version runs in another way', () => {
  const server = (text: string) => ({
    name: 'notes',
    program: { runner: 'npx' as const, package: 'notes', args: [], text },
  });
  const of = (text: string) => ({ skills: [], servers: [server(text)] });
  expect(packageChanges(of('a'), of('a')).servers).toEqual([]);
  expect(packageChanges(of('a'), of('b')).servers).toEqual([{ server: server('b'), change: 'changed' }]);
});
