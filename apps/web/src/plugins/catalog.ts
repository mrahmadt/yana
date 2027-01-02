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
export function matches(
  plugin: Pick<CatalogPlugin, 'name' | 'summary' | 'category' | 'publisher'>,
  words: string,
  category: string,
): boolean {
  if (category && plugin.category !== category) return false;
  const text = `${plugin.name} ${plugin.summary} ${plugin.category} ${plugin.publisher}`.toLowerCase();
  return words
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

// The plugins for one kind of thing, such as calendars, at most five: those of a category named after it, else those whose
// name or summary speaks of it, first the ones that do so early. `words` are in the catalog's language, English.
export function about(plugins: CatalogPlugin[], words: string[]): CatalogPlugin[] {
  const said = new RegExp(`\\b(?:${words.join('|')})s?\\b`, 'i');
  const place = ({ name, summary }: CatalogPlugin) => {
    const at = `${name} ${summary}`.search(said);
    return at < 0 ? Number.MAX_SAFE_INTEGER : at;
  };
  const filed = plugins.filter(({ category }) => said.test(category));
  const found = filed.length > 0 ? filed : plugins.filter(({ name, summary }) => said.test(`${name} ${summary}`));
  return found.sort((a, b) => place(a) - place(b)).slice(0, 5);
}

// Whether one of the person's plugins is this one of the catalog: by its server's address or its place on GitHub, never
// by its name. The commit may be an earlier one of the catalog.
export function isOf(plugin: PluginView, entry: CatalogPlugin): boolean {
  return 'server' in entry
    ? plugin.server?.address === entry.server.address
    : plugin.kind === 'github' && plugin.source === entry.github.address;
}

// Whether what the catalog says of an entry holds for the person's plugin: a package only at a commit of the catalog.
export const isSame = (plugin: PluginView, entry: CatalogPlugin): boolean =>
  isOf(plugin, entry) && ('server' in entry || plugin.listed === true || plugin.commit === entry.github.commit);

// Whether the catalog has another version of a package that follows it.
export const updateReady = (plugin: PluginView, entries: CatalogPlugin[] | null | undefined): boolean =>
  plugin.listed === true &&
  Boolean(entries?.some((entry) => 'github' in entry && isOf(plugin, entry) && plugin.commit !== entry.github.commit));
