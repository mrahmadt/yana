import sample from './sample-catalog.json';

// The preview's catalog: sample plugins in the shape a catalog entry will have. Every word about a plugin comes from
// this file; the screens name no plugin, provider or service.

// How a person connects an account of a server.
export type SignInWay =
  // `self`: the service lets Yana register itself. `own`: the person creates an app at the service and enters its
  // client ID and secret; `app` names that app, so two plugins of one service share it.
  | { kind: 'oauth'; client: 'self' }
  | { kind: 'oauth'; client: 'own'; app: string; consoleUrl: string }
  | { kind: 'device'; verifyUrl: string }
  | { kind: 'key'; fields: { name: string; label: string; secret: boolean }[]; helpUrl?: string };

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
  // Preview only: the first sign-in ends in this error.
  previewFails?: string;
};

export type Skill = { name: string; description: string; needsComputer?: boolean; instructions?: string };

export type CatalogPlugin = {
  id: string;
  name: string;
  summary: string;
  description: string;
  publisher: string;
  category: string;
  // `own`: added by the person, not reviewed.
  tier: 'verified' | 'community' | 'own';
  version: string;
  updated: string;
  source: string;
  license: string;
  // The commit a plugin from GitHub is pinned to.
  commit?: string;
  skills: Skill[];
  servers: Server[];
  // Parts of the package that Yana does not use.
  unused?: ('commands' | 'hooks' | 'agents' | 'rules')[];
};

export const catalog = sample as {
  plugins: CatalogPlugin[];
  fromGitHub: Pick<
    CatalogPlugin,
    'summary' | 'description' | 'version' | 'license' | 'skills' | 'servers' | 'unused'
  > & {
    commit: string;
  };
  byAddress: Pick<CatalogPlugin, 'summary' | 'description'> & Pick<Server, 'signIn' | 'tools'>;
};
