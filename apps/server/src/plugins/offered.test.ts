import type { CatalogPlugin, PluginView } from '@app/contracts';
import { describe, expect, it } from 'vitest';
import { offeredOf } from './offered';

const entry = (id: string) =>
  ({ id, name: id, summary: `About ${id}.`, server: { address: `https://${id}.example/mcp` } }) as CatalogPlugin;
const plugin = (id: string, more: Partial<PluginView> = {}) =>
  ({ id, kind: 'server', name: id, source: '', skills: [], assistants: [], ...more }) as unknown as PluginView;
const server = (address: string, more = {}) => ({ server: { address, ...more } }) as unknown as Partial<PluginView>;
const keys = (input: Partial<Parameters<typeof offeredOf>[0]>) =>
  offeredOf({ plugins: [], catalog: [entry('mail'), entry('notes')], computer: true, ...input }).map(
    ({ key, added }) => (added ? `${key}+` : key),
  );

describe('offeredOf', () => {
  it('lists an added plugin of the catalog once, first, by the catalog’s id', () => {
    expect(keys({ plugins: [plugin('p1', server('https://notes.example/mcp'))] })).toEqual(['notes+', 'mail']);
  });

  it('leaves out what the assistant has, what was ignored, what is blocked, and programs without a computer', () => {
    const mine = plugin('p1', { ...server('https://notes.example/mcp'), assistants: ['a1'] });
    expect(keys({ plugins: [mine], assistantId: 'a1' })).toEqual(['mail']);
    expect(keys({ plugins: [mine], assistantId: 'a2' })).toEqual(['notes+', 'mail']);
    expect(keys({ ignored: new Set(['mail']) })).toEqual(['notes']);
    expect(keys({ plugins: [plugin('p2', { blocked: 'bad' })] })).toEqual(['mail', 'notes']);
    const program = plugin('p3', server('', { program: {} }));
    expect(keys({ plugins: [program], computer: false })).toEqual(['mail', 'notes']);
    expect(keys({ plugins: [program] })).toEqual(['p3+', 'mail', 'notes']);
  });
});
