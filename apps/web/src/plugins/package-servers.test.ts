import type { PluginView } from '@app/contracts';
import { expect, it } from 'vitest';
import { connectedTo } from './package-servers';

it('finds the connection that a package’s server or program shares', () => {
  const program = { runner: 'npx' as const, package: 'notes', args: ['--fast'] };
  const own = [
    { id: 'a', server: { address: 'https://a.example/mcp' } },
    {
      id: 'b',
      server: { address: 'https://www.npmjs.com/package/notes/v/2.0.0', program: { ...program, version: '2.0.0' } },
    },
  ] as PluginView[];
  const named = (change: object) => ({ name: 'notes', program: { ...program, text: '', ...change } });
  expect(connectedTo({ name: 'a', address: 'https://a.example/mcp' }, own)?.id).toBe('a');
  expect(connectedTo({ name: 'c', address: 'https://c.example/mcp' }, own)).toBeUndefined();
  // At any version, but not with other arguments or another command.
  expect(connectedTo(named({}), own)?.id).toBe('b');
  expect(connectedTo(named({ args: [] }), own)).toBeUndefined();
  expect(connectedTo(named({ bin: 'other' }), own)).toBeUndefined();
  expect(connectedTo({ name: 'left', problem: 'local' }, own)).toBeUndefined();
});
