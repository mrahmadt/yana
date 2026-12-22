import type { CatalogPlugin, PluginCatalog, PluginView } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';

// The catalog that this server read from Yana Cloud. Every word about a plugin comes from it; the screens name no
// plugin, provider or service.
export function useCatalog() {
  return useQuery({
    queryKey: ['plugin-catalog'],
    queryFn: () => api<PluginCatalog>('GET', '/api/plugins/catalog'),
    staleTime: 10 * 60_000,
  });
}

// Browse: the words the person typed and the category chosen ('' for all).
export function matches(plugin: CatalogPlugin, words: string, category: string): boolean {
  if (category && plugin.category !== category) return false;
  const text = `${plugin.name} ${plugin.summary} ${plugin.category} ${plugin.publisher}`.toLowerCase();
  return words
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

// Whether one of the person's plugins is this one of the catalog: by its server's address, or its place on GitHub and
// commit, never by its name.
export function isOf(plugin: PluginView, entry: CatalogPlugin): boolean {
  return 'server' in entry
    ? plugin.server?.address === entry.server.address
    : plugin.kind === 'github' && plugin.source === entry.github.address && plugin.commit === entry.github.commit;
}
