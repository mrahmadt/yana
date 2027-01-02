import type { CatalogPlugin, CatalogSignIn, PluginCatalog, PluginView } from '@app/contracts';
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

// What the list of plugins shows: all of them (''), the person's own, those that need no account, or one category.
export type Show = '' | 'yours' | 'free' | `in:${string}`;

export const needsNoAccount = (plugin: object): boolean =>
  'signIn' in plugin && (plugin as { signIn: CatalogSignIn }).signIn.kind === 'none';

// Whether a plugin of the catalog is in the list. Among all, one that the person has is only at the top, with theirs.
export function isShown(plugin: Pick<CatalogPlugin, 'category'>, show: Show, has: boolean): boolean {
  if (show === 'yours') return false;
  if (show === 'free') return needsNoAccount(plugin);
  return show ? plugin.category === show.slice('in:'.length) : !has;
}

// Whether a plugin has every word that the person typed.
export function matches(
  plugin: Pick<CatalogPlugin, 'name' | 'summary' | 'category' | 'publisher'>,
  words: string,
): boolean {
  const text = `${plugin.name} ${plugin.summary} ${plugin.category} ${plugin.publisher}`.toLowerCase();
  return words
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

// The plugins for one kind of thing, such as calendars, at most five: those of its category, else those whose name or
// summary speaks of it, first the ones that do so early. In a category that it shares, such as "Mail and messaging", a
// plugin must speak of it too. `words` are in the catalog's language, English.
export function about(plugins: CatalogPlugin[], words: string[]): CatalogPlugin[] {
  const word = `(?:${words.join('|')})s?`;
  const whole = new RegExp(`^${word}$`, 'i');
  const said = new RegExp(`\\b${word}\\b`, 'i');
  const place = ({ name, summary }: CatalogPlugin) => {
    const at = `${name} ${summary}`.search(said);
    return at < 0 ? Number.POSITIVE_INFINITY : at;
  };
  const speaking = plugins.filter((plugin) => place(plugin) < Number.POSITIVE_INFINITY);
  const filed = plugins.filter(
    (plugin) => whole.test(plugin.category) || (said.test(plugin.category) && speaking.includes(plugin)),
  );
  const found = filed.length > 0 ? filed : speaking;
  return [...found].sort((a, b) => (place(a) < place(b) ? -1 : place(a) > place(b) ? 1 : 0)).slice(0, 5);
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
