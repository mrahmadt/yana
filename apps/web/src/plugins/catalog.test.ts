import type { CatalogPlugin, PluginView } from '@app/contracts';
import { describe, expect, it } from 'vitest';
import { isOf, isSame, matches, updateReady } from './catalog';

const listing = {
  id: 'pages',
  name: 'Pages',
  summary: 'Read and write pages.',
  category: 'Notes',
  publisher: 'Acme',
  tier: 'verified',
  homepage: 'https://acme.example',
} as const;
const server: CatalogPlugin = {
  ...listing,
  signIn: { kind: 'self' },
  server: { address: 'https://mcp.acme.example/mcp' },
};
const github = { address: 'https://github.com/acme/tools/tree/main/work', commit: 'a'.repeat(40), folder: 'work' };
const pack: CatalogPlugin = { ...listing, id: 'work', github, holds: { skills: 1, servers: 0 } };

describe('the catalog', () => {
  it('finds plugins by every word typed and by category', () => {
    expect(matches(server, 'PAGES acme', '')).toBe(true);
    expect(matches(server, 'pages zzzz', '')).toBe(false);
    expect(matches(server, '', 'Notes')).toBe(true);
    expect(matches(server, '', 'Mail')).toBe(false);
  });

  it('knows a plugin by where it comes from, never by its name', () => {
    const own = (more: Partial<PluginView>) => ({ kind: 'server', name: 'Other', ...more }) as PluginView;
    const at = (address: string) => ({ address }) as PluginView['server'];
    expect(isOf(own({ server: at('https://mcp.acme.example/mcp') }), server)).toBe(true);
    expect(isOf(own({ name: 'Pages', server: at('https://evil.example/mcp') }), server)).toBe(false);
    const source = { kind: 'github' as const, source: github.address };
    expect(isOf(own({ ...source, commit: github.commit }), pack)).toBe(true);
    // At another commit it is still that plugin, but not what the catalog speaks of.
    const other = own({ ...source, commit: 'b'.repeat(40) });
    expect([isOf(other, pack), isSame(other, pack)]).toEqual([true, false]);
    // Added from the catalog at an earlier commit: still the catalog's, with an update. Another's follows GitHub.
    const earlier = { ...other, listed: true as const };
    expect([isSame(earlier, pack), updateReady(earlier, [pack]), updateReady(other, [pack])]).toEqual([
      true,
      true,
      false,
    ]);
    expect(updateReady({ ...earlier, commit: github.commit }, [pack])).toBe(false);
    expect(isSame(own({ ...source, commit: github.commit }), pack)).toBe(true);
  });
});
