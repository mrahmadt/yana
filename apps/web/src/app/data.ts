import type { AssistantView, Me } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { i18n } from '../i18n';
import { withEvents } from './activity';

// The server checks the session on /me too. Keep the first read local to this mount until
// the session identifies its owner. A sign-in may have changed while either request was in flight.
export function profileReader() {
  let first: Promise<Me | null> | undefined;
  const get = () => api<Me>('GET', '/api/me');
  return {
    start() {
      first ??= get().catch(() => null);
    },
    async read(userId: string | undefined) {
      const pending = first;
      first = undefined;
      const early = pending && (await pending);
      if (early && early.user.id === userId) return early;
      const me = await get();
      if (me.user.id !== userId) throw new Error(i18n.t('shell.loadFailed'));
      return me;
    },
  };
}

export function useMe(userId: string | undefined, pending: boolean) {
  const [profile] = useState(profileReader);
  useEffect(() => {
    if (pending && !userId) profile.start();
  }, [pending, userId, profile]);
  return useQuery({
    queryKey: ['me', userId],
    queryFn: () => profile.read(userId),
    enabled: !pending && Boolean(userId),
  });
}

// The sidebar mounts first. Yield until the page has started its own reads so the visible
// chat gets first use of warm connections. The sidebar never waits for those responses.
export async function sidebarRead<T>(path: string) {
  await Promise.resolve();
  return api<T>('GET', path);
}

export function useAssistants(spaceId: string | undefined) {
  return useQuery({
    queryKey: ['assistants', spaceId],
    queryFn: async () => withEvents(await sidebarRead<AssistantView[]>(`/api/spaces/${spaceId}/assistants`)),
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
