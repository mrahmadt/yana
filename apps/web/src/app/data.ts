import type { BackupsAttention, Me, UpdatesAttention } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { i18n } from '../i18n';
import { showLook } from '../look';
import { showAccountLanguage } from './account-language';
import { readAssistants, readGroups } from './activity';
import { earlyChat } from './early';

// The server checks the session on /me too. Keep the first read local to this mount until
// the session identifies its owner. A sign-in may have changed while either request was in flight.
// `onEarly` hears whose the early read was: the verified person's, or nobody's that the session knows.
export function profileReader(onEarly?: (userId: string | undefined) => void) {
  let first: Promise<Me | null> | undefined;
  return {
    // Whether a read left now: false while one is on its way.
    start(): boolean {
      if (first) return false;
      first = api<Me>('GET', '/api/me', undefined, { 'profile-prefetch': '1' }).catch(() => null);
      return true;
    },
    async read(userId: string | undefined) {
      const pending = first;
      first = undefined;
      const early = pending && (await pending);
      const verified = early && early.user.id === userId ? early : undefined;
      if (pending) onEarly?.(verified?.user.id);
      if (verified) return verified;
      const me = await api<Me>('GET', '/api/me');
      if (me.user.id !== userId) throw new Error(i18n.t('shell.loadFailed'));
      return me;
    },
  };
}

export function useMe(userId: string | undefined, pending: boolean) {
  const [profile] = useState(() => profileReader(earlyChat.claim));
  useEffect(() => {
    if (pending && !userId && profile.start()) earlyChat.start(location.pathname);
  }, [pending, userId, profile]);
  return useQuery({
    queryKey: ['me', userId],
    // The language and the look come first, so that no page shows in another one.
    queryFn: async () => {
      const me = await profile.read(userId);
      await showAccountLanguage(me);
      showLook(me.user.look);
      return me;
    },
    enabled: !pending && Boolean(userId),
  });
}

export function sidebarQuery<T>(read: () => Promise<T>) {
  return {
    // Keep the returned array and its revision together even if a previous read had identical rows.
    structuralSharing: false,
    queryFn: async () => {
      // The sidebar mounts first. Give the visible chat first use of warm connections
      // without waiting for any of the page's responses.
      await Promise.resolve();
      return read();
    },
  };
}

export function useAssistants(spaceId: string | undefined) {
  return useQuery({
    queryKey: ['assistants', spaceId],
    ...sidebarQuery(() => readAssistants(spaceId)),
    enabled: Boolean(spaceId),
  });
}

// A space's groups, oldest first.
export function useGroups(spaceId: string | undefined) {
  return useQuery({
    queryKey: ['groups', spaceId],
    queryFn: () => readGroups(spaceId),
    enabled: Boolean(spaceId),
  });
}

// Whether the last backup failed or is not complete, for the mark that admins see in the menus.
export const BACKUPS_ATTENTION = ['backups-attention'];
export function useBackupsAttention(admin: boolean): boolean {
  return (
    useQuery({
      queryKey: BACKUPS_ATTENTION,
      queryFn: () => api<BackupsAttention>('GET', '/api/settings/backups/attention'),
      enabled: admin,
      refetchInterval: 600_000,
      refetchOnWindowFocus: true,
    }).data?.attention ?? false
  );
}

// Whether a new version of Yana is ready and the admin did not ask to be reminded later.
export const UPDATES_ATTENTION = ['updates-attention'];
export function useUpdatesAttention(admin: boolean): boolean {
  return (
    useQuery({
      queryKey: UPDATES_ATTENTION,
      queryFn: () => api<UpdatesAttention>('GET', '/api/settings/updates/attention'),
      enabled: admin,
      refetchInterval: 3_600_000,
    }).data?.attention ?? false
  );
}

const LAST_SPACE = 'yana.lastSpace';

export const lastSpace = {
  get: () => localStorage.getItem(LAST_SPACE),
  set: (id: string) => localStorage.setItem(LAST_SPACE, id),
};

// On a wide screen, whether this device hides the side menu, for the page to fill the screen.
const MENU_HIDDEN = 'yana.menuHidden';
export const menuHidden = {
  get: () => localStorage.getItem(MENU_HIDDEN) !== null,
  set: (hidden: boolean) => (hidden ? localStorage.setItem(MENU_HIDDEN, '1') : localStorage.removeItem(MENU_HIDDEN)),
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

export type AssistantTab = 'files' | 'open-work' | 'routines' | 'memory';

// The address of an assistant's tab. Without its space, the old one in Settings, which finds the space.
export function assistantTab(spaceId: string | undefined, assistantId: string, tab: AssistantTab): string {
  return spaceId ? `/s/${spaceId}/a/${assistantId}/${tab}` : `/settings/assistant/${assistantId}/${tab}`;
}
