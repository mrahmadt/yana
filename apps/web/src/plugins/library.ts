import { type CatalogPlugin, catalog } from './catalog';

// A person's plugins in the preview: what is installed, the accounts and which assistants use them. It is kept in
// the browser. The real feature keeps it on the server; these functions are then replaced by calls to it.

export type Account = {
  id: string;
  // The server of the plugin this account signs in to.
  server: string;
  // What the person typed, and names when talking to an assistant.
  label: string;
  state: 'connected' | 'problem';
  // The last error of its connection and when it happened.
  error?: string;
  at?: string;
};

export type Installed = {
  accounts: Account[];
  // The assistants that use the plugin, each with the accounts it may use.
  assistants: Record<string, string[]>;
};

export type Library = {
  installed: Record<string, Installed>;
  // Plugins the person added: from GitHub, a server by address, or a skill of their own.
  own: CatalogPlugin[];
  // The person's own apps at services that need one: the app's name and its client ID.
  apps: Record<string, string>;
};

export const emptyLibrary: Library = { installed: {}, own: [], apps: {} };

export const allPlugins = (library: Library): CatalogPlugin[] => [...catalog.plugins, ...library.own];

const change = (library: Library, pluginId: string, edit: (installed: Installed) => Installed): Library => {
  const installed = library.installed[pluginId];
  return installed ? { ...library, installed: { ...library.installed, [pluginId]: edit(installed) } } : library;
};

export function install(library: Library, pluginId: string): Library {
  if (library.installed[pluginId]) return library;
  return { ...library, installed: { ...library.installed, [pluginId]: { accounts: [], assistants: {} } } };
}

export function removePlugin(library: Library, pluginId: string): Library {
  const { [pluginId]: _removed, ...installed } = library.installed;
  return { ...library, installed, own: library.own.filter((plugin) => plugin.id !== pluginId) };
}

export function addOwn(library: Library, plugin: CatalogPlugin): Library {
  return install({ ...library, own: [...library.own, plugin] }, plugin.id);
}

export const saveApp = (library: Library, app: string, clientId: string): Library => ({
  ...library,
  apps: { ...library.apps, [app]: clientId },
});

// Why a label cannot be used: a label names one account of a server. `except`: the account being renamed.
export function labelProblem(
  installed: Installed | undefined,
  server: string,
  label: string,
  except?: string,
): 'empty' | 'taken' | null {
  const wanted = label.trim().toLowerCase();
  if (!wanted) return 'empty';
  const taken = installed?.accounts.some(
    (account) => account.server === server && account.id !== except && account.label.toLowerCase() === wanted,
  );
  return taken ? 'taken' : null;
}

export function addAccount(
  library: Library,
  pluginId: string,
  // `assistants`: the ones that may use the account, among those that use the plugin. `error`: the connection failed.
  account: { server: string; label: string; assistants: string[]; error?: string; at?: string },
): Library {
  const id = crypto.randomUUID();
  return change(library, pluginId, (installed) => ({
    accounts: [
      ...installed.accounts,
      {
        id,
        server: account.server,
        label: account.label.trim(),
        ...(account.error ? { state: 'problem', error: account.error, at: account.at } : { state: 'connected' }),
      },
    ],
    assistants: Object.fromEntries(
      Object.entries(installed.assistants).map(([assistant, accounts]) => [
        assistant,
        account.assistants.includes(assistant) ? [...accounts, id] : accounts,
      ]),
    ),
  }));
}

const editAccount = (library: Library, pluginId: string, accountId: string, edit: (account: Account) => Account) =>
  change(library, pluginId, (installed) => ({
    ...installed,
    accounts: installed.accounts.map((account) => (account.id === accountId ? edit(account) : account)),
  }));

export const renameAccount = (library: Library, pluginId: string, accountId: string, label: string) =>
  editAccount(library, pluginId, accountId, (account) => ({ ...account, label: label.trim() }));

export const signInAgain = (library: Library, pluginId: string, accountId: string) =>
  editAccount(library, pluginId, accountId, ({ id, server, label }) => ({ id, server, label, state: 'connected' }));

export function removeAccount(library: Library, pluginId: string, accountId: string): Library {
  return change(library, pluginId, (installed) => ({
    accounts: installed.accounts.filter((account) => account.id !== accountId),
    assistants: Object.fromEntries(
      Object.entries(installed.assistants).map(([assistant, accounts]) => [
        assistant,
        accounts.filter((id) => id !== accountId),
      ]),
    ),
  }));
}

// Gives an assistant the plugin with every account there is, or takes the plugin away from it.
export function assign(library: Library, pluginId: string, assistantId: string, on: boolean): Library {
  return change(library, pluginId, (installed) => {
    const { [assistantId]: _removed, ...others } = installed.assistants;
    const assistants = on ? { ...others, [assistantId]: installed.accounts.map((account) => account.id) } : others;
    return { ...installed, assistants };
  });
}

// Whether one assistant may use one account of a plugin it has.
export function setAccountUse(library: Library, pluginId: string, assistantId: string, accountId: string, on: boolean) {
  return change(library, pluginId, (installed) => {
    const now = installed.assistants[assistantId];
    if (!now) return installed;
    // Kept in the order of the plugin's accounts.
    const wanted = new Set(on ? [...now, accountId] : now.filter((id) => id !== accountId));
    const accounts = installed.accounts.map((account) => account.id).filter((id) => wanted.has(id));
    return { ...installed, assistants: { ...installed.assistants, [assistantId]: accounts } };
  });
}

export type PluginState = 'ready' | 'needs-sign-in' | 'problem' | 'unused';

export function stateOf(plugin: CatalogPlugin, installed: Installed | undefined): PluginState {
  const accounts = installed?.accounts ?? [];
  if (accounts.some((account) => account.state === 'problem')) return 'problem';
  const missing = plugin.servers.some(
    (server) => server.signIn.length > 0 && !accounts.some((account) => account.server === server.id),
  );
  if (missing) return 'needs-sign-in';
  if (Object.keys(installed?.assistants ?? {}).length === 0) return 'unused';
  return 'ready';
}

// Whether a part of the plugin runs inside the assistant's computer.
export const needsComputer = (plugin: CatalogPlugin) =>
  plugin.servers.some((server) => server.runs === 'computer') || plugin.skills.some((skill) => skill.needsComputer);

// Browse: the words the person typed and the category chosen ('' for all).
export function matches(plugin: CatalogPlugin, words: string, category: string): boolean {
  if (category && plugin.category !== category) return false;
  const text = `${plugin.name} ${plugin.summary} ${plugin.category} ${plugin.publisher}`.toLowerCase();
  return words
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

// Change the version when the saved shape changes, so an older library is not read.
const key = (userId: string) => `yana.pluginsPreview.v1.${userId}`;

export function load(userId: string): Library {
  try {
    const saved = JSON.parse(localStorage.getItem(key(userId)) ?? 'null') as Partial<Library> | null;
    return { ...emptyLibrary, ...saved };
  } catch {
    return emptyLibrary;
  }
}

export function save(userId: string, library: Library): void {
  localStorage.setItem(key(userId), JSON.stringify(library));
}
