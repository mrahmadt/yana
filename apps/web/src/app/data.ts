import type { AssistantView, Me } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { withEvents } from './activity';

export function useMe(userId: string | undefined) {
  return useQuery({ queryKey: ['me', userId], queryFn: () => api<Me>('GET', '/api/me'), enabled: Boolean(userId) });
}

export function useAssistants(spaceId: string | undefined) {
  return useQuery({
    queryKey: ['assistants', spaceId],
    queryFn: async () => withEvents(await api<AssistantView[]>('GET', `/api/spaces/${spaceId}/assistants`)),
    enabled: Boolean(spaceId),
  });
}

const LAST_SPACE = 'yana.lastSpace';

export const lastSpace = {
  get: () => localStorage.getItem(LAST_SPACE),
  set: (id: string) => localStorage.setItem(LAST_SPACE, id),
};

// Where "Back to the space" leads from Settings: the last page of a space, for this tab.
const RETURN = 'yana.settingsReturn';
export const settingsReturn = {
  get: () => sessionStorage.getItem(RETURN),
  set: (path: string) => sessionStorage.setItem(RETURN, path),
};

// A space's letter sits on one of four soft colours, chosen from its id, when it has no photo.
export function spaceTone(id: string): number {
  let sum = 0;
  for (const char of id) sum = (sum + char.charCodeAt(0)) % 997;
  return sum % 4;
}
