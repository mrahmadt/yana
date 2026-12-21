import sample from './sample-catalog.json';

// Sample plugins in the shape a catalog entry will have, to show what the catalog will hold until it comes from Yana
// Cloud. They cannot be installed. Every word about a plugin comes from this file; the screens name no plugin,
// provider or service.

// A way to connect an account of a server. The screens read only whether a server needs one.
export type SignInWay = { kind: string };

// `view`: the tool's result shows as an interactive view in the chat.
export type Tool = { name: string; description: string; writes: boolean; view?: boolean };

export type Server = {
  id: string;
  name: string;
  // Where it runs: on the internet, on the home network, or inside the assistant's computer.
  runs: 'remote' | 'home' | 'computer';
  // Empty: the server needs no account.
  signIn: SignInWay[];
  tools: Tool[];
};

export type Skill = { name: string; description: string; needsComputer?: boolean; instructions?: string };

export type CatalogPlugin = {
  id: string;
  name: string;
  summary: string;
  description: string;
  publisher: string;
  category: string;
  tier: 'verified' | 'community';
  version: string;
  updated: string;
  source: string;
  license: string;
  skills: Skill[];
  servers: Server[];
  // Parts of the package that Yana does not use.
  unused?: ('commands' | 'hooks' | 'agents' | 'rules')[];
};

export const catalog = sample as { plugins: CatalogPlugin[] };

// Browse: the words the person typed and the category chosen ('' for all).
export function matches(plugin: CatalogPlugin, words: string, category: string): boolean {
  if (category && plugin.category !== category) return false;
  const text = `${plugin.name} ${plugin.summary} ${plugin.category} ${plugin.publisher}`.toLowerCase();
  return words
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}
