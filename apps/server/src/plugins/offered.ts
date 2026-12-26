import type { CatalogPlugin, PluginView } from '@app/contracts';

// A plugin that Yana may suggest for an assistant. `added`: the person has it already.
export type Offered = { key: string; name: string; summary: string; added: boolean };

// How many plugins a model reads at once, and how much of each summary.
const OFFERED_MAX = 150;
const SUMMARY_MAX = 160;

const isOf = (plugin: PluginView, entry: CatalogPlugin) =>
  'server' in entry
    ? plugin.server?.address === entry.server.address
    : plugin.kind === 'github' && plugin.source === entry.github.address;

// A person's plugin by the name that suggestions know it by: the catalog's id when it is one of the catalog, so that it
// stays the same plugin after it was added; else its own id.
export const keyOf = (plugin: PluginView, catalog: CatalogPlugin[]): string =>
  catalog.find((entry) => isOf(plugin, entry))?.id ?? plugin.id;

const about = (plugin: PluginView) =>
  plugin.skills.map((skill) => skill.description).join(' ') ||
  (plugin.tools ?? []).map((tool) => tool.name.replaceAll('_', ' ')).join(', ');

// What may be suggested: the person's plugins first, then the rest of the catalog. For an assistant: not those it has
// or whose suggestion the person ignored. Without a computer: none that runs on one.
export function offeredOf({
  plugins,
  catalog,
  assistantId,
  ignored = new Set(),
  computer,
}: {
  plugins: PluginView[];
  catalog: CatalogPlugin[];
  assistantId?: string;
  ignored?: Set<string>;
  computer: boolean;
}): Offered[] {
  const has = new Set<string>();
  const own = plugins.flatMap((plugin): Offered[] => {
    const entry = catalog.find((each) => isOf(plugin, each));
    const key = entry?.id ?? plugin.id;
    if (assistantId && plugin.assistants.includes(assistantId)) has.add(key);
    if (plugin.blocked || (plugin.server?.program && !computer)) return [];
    return [{ key, name: plugin.name, summary: entry?.summary ?? about(plugin), added: true }];
  });
  const added = new Set(plugins.map((plugin) => keyOf(plugin, catalog)));
  const rest = catalog
    .filter((entry) => !added.has(entry.id))
    .map(({ id, name, summary }) => ({ key: id, name, summary, added: false }));
  return [...own, ...rest]
    .filter(
      (each, at, all) =>
        !has.has(each.key) && !ignored.has(each.key) && all.findIndex((one) => one.key === each.key) === at,
    )
    .slice(0, OFFERED_MAX);
}

// The list as a model reads it.
export const offeredText = (offered: Offered[]): string =>
  offered
    .map(({ key, name, summary, added }) => {
      const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
      return `- ${key}: ${flat(name)}${added ? ' (added)' : ''}. ${[...flat(summary)].slice(0, SUMMARY_MAX).join('')}`;
    })
    .join('\n');
