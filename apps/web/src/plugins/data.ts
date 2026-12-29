import type {
  AccountAddInput,
  AccountKeyInput,
  GitHubAddInput,
  GitHubAddressInput,
  GitHubList,
  GitHubPreview,
  ManagedOverview,
  OwnPluginInput,
  PluginAccountGrants,
  PluginUpdate,
  PluginUpdateInput,
  PluginView,
  ProgramAddInput,
  ProgramPreview,
  ProgramRead,
  ServerAddInput,
  ServerCheck,
  ServerPreview,
  ToolRule,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';

const KEY = ['plugins'];

export function useManaged() {
  return useQuery({
    queryKey: ['plugin-catalog', 'managed'],
    queryFn: () => api<ManagedOverview>('GET', '/api/plugins/managed'),
    refetchInterval: (query) => {
      const rows = query.state.data?.installations;
      if (!rows?.length) return false;
      if (!query.state.data?.configured || query.state.error) return 30000;
      return rows.some((row) => row.state === 'pending' || row.state === 'starting') ? 3000 : 30000;
    },
  });
}

// The signed-in person's own plugins, from the server.
export function usePlugins() {
  return useQuery({ queryKey: KEY, queryFn: () => api<PluginView[]>('GET', '/api/plugins') });
}

// The changes of a person's plugins. Each reads the list again when it is done, also when it failed.
export function usePluginActions() {
  const queryClient = useQueryClient();
  const after = <T>(work: Promise<T>) => work.finally(() => queryClient.invalidateQueries({ queryKey: KEY }));
  return {
    create: (input: OwnPluginInput) => after(api<PluginView>('POST', '/api/plugins', input)),
    update: (id: string, input: OwnPluginInput) => after(api<PluginView>('PUT', `/api/plugins/${id}`, input)),
    // Reads what a GitHub address holds, a plugin or a list of them; changes nothing.
    previewGitHub: (input: GitHubAddressInput) =>
      api<GitHubPreview | GitHubList>('POST', '/api/plugins/github/preview', input),
    addGitHub: (input: GitHubAddInput) => after(api<PluginView>('POST', '/api/plugins/github', input)),
    // What a newer version of a package changes; changes nothing.
    checkPackage: (id: string) => api<PluginUpdate>('POST', `/api/plugins/${id}/update/preview`, {}),
    updatePackage: (id: string, input: PluginUpdateInput) =>
      after(api<PluginView>('POST', `/api/plugins/${id}/update`, input)),
    // Reads what a server holds; changes nothing.
    previewServer: (input: ServerAddInput) => api<ServerPreview>('POST', '/api/plugins/servers/preview', input),
    addServer: (input: ServerAddInput) => after(api<PluginView>('POST', '/api/plugins/servers', input)),
    // The program that a pasted command or settings text names; runs nothing.
    readProgram: (text: string) => api<ProgramRead>('POST', '/api/plugins/programs/read', { text }),
    // Runs it on an assistant's computer to read its tools; adds nothing.
    previewProgram: (input: ProgramAddInput) => api<ProgramPreview>('POST', '/api/plugins/programs/preview', input),
    addProgram: (input: ProgramAddInput) => after(api<PluginView>('POST', '/api/plugins/programs', input)),
    // What a call of a server's tool does.
    setRule: (id: string, toolId: string, accountId: string, rule: ToolRule) =>
      after(api('PUT', `/api/plugins/${id}/tools/${toolId}`, { rule, accountId })),
    // A server's accounts.
    addAccount: (id: string, input: AccountAddInput) =>
      after(api<PluginView>('POST', `/api/plugins/${id}/accounts`, input)),
    renameAccount: (id: string, accountId: string, label: string) =>
      after(api<PluginView>('PUT', `/api/plugins/${id}/accounts/${accountId}`, { label })),
    changeKey: (id: string, accountId: string, input: AccountKeyInput) =>
      after(api<PluginView>('PUT', `/api/plugins/${id}/accounts/${accountId}/key`, input)),
    signInAgain: (id: string, accountId: string, signIn: string) =>
      after(api<PluginView>('PUT', `/api/plugins/${id}/accounts/${accountId}/sign-in`, { signIn })),
    removeAccount: (id: string, accountId: string) =>
      after(api<PluginView>('DELETE', `/api/plugins/${id}/accounts/${accountId}`)),
    // Reads a server again; changes nothing.
    checkServer: (id: string) => api<ServerCheck>('POST', `/api/plugins/${id}/check`, {}),
    acceptServer: (id: string, seen: string) => after(api<PluginView>('POST', `/api/plugins/${id}/accept`, { seen })),
    remove: (id: string) => after(api('DELETE', `/api/plugins/${id}`)),
    assign: (
      id: string,
      assistantId: string,
      selection: boolean | PluginAccountGrants,
      installation?: { image: string; skills: string[] },
    ) =>
      after(
        api(
          selection ? 'PUT' : 'DELETE',
          `/api/plugins/${id}/assistants/${assistantId}`,
          typeof selection === 'object' ? { accounts: selection, installation } : selection ? {} : undefined,
        ),
      ),
  };
}
