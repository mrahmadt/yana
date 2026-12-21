import type { GitHubPreview, OwnPluginInput, PluginView, ServerAddInput, ServerPreview } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';

const KEY = ['plugins'];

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
    // Reads what a GitHub address holds; changes nothing.
    previewGitHub: (address: string) => api<GitHubPreview>('POST', '/api/plugins/github/preview', { address }),
    addGitHub: (input: { address: string; commit: string; folder: string }) =>
      after(api<PluginView>('POST', '/api/plugins/github', input)),
    // Reads what a server holds; changes nothing.
    previewServer: (input: ServerAddInput) => api<ServerPreview>('POST', '/api/plugins/servers/preview', input),
    addServer: (input: ServerAddInput) => after(api<PluginView>('POST', '/api/plugins/servers', input)),
    remove: (id: string) => after(api('DELETE', `/api/plugins/${id}`)),
    assign: (id: string, assistantId: string, on: boolean) =>
      after(api(on ? 'PUT' : 'DELETE', `/api/plugins/${id}/assistants/${assistantId}`, on ? {} : undefined)),
  };
}
