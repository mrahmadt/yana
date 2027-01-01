import type {
  Idea,
  IdeaLink,
  IdeaPicture,
  IdeasPage,
  IdeasRound,
  IdeasSettings,
  IdeasSettingsView,
} from '@app/contracts';
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';

// The Ideas page of a space: what Yana suggests that the person's assistants could do next.

const PICTURES = import.meta.glob<string>('../../../../brand/ideas/*.png', {
  eager: true,
  query: '?url',
  import: 'default',
});
export const pictureUrl = (picture: IdeaPicture) =>
  PICTURES[`../../../../brand/ideas/${picture}.png`] ?? PICTURES['../../../../brand/ideas/idea.png'] ?? '';

export type IdeasScope = { userId: string; spaceId: string };
// The page as the server gave it. `readAt`: when; a change made here (a card taken off) keeps the time of its reading.
export type IdeasRead = IdeasPage & { readAt: number };
const pageKey = ({ userId, spaceId }: IdeasScope) => ['ideas', userId, spaceId];
const freshKey = ({ userId, spaceId }: IdeasScope) => ['ideas-fresh', userId, spaceId];

// Read again when the person comes back to Yana, and once a minute while the page is open: new ideas come meanwhile.
export const useIdeas = (scope: IdeasScope) =>
  useQuery({
    queryKey: pageKey(scope),
    queryFn: async (): Promise<IdeasRead> => ({
      ...(await api<IdeasPage>('GET', `/api/spaces/${scope.spaceId}/ideas`)),
      readAt: Date.now(),
    }),
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
  });

// How many ideas the person has not seen yet: the number on the side menu. Read again when the person comes back to
// Yana, as new ideas come while they are away.
export const useFreshIdeas = (scope: IdeasScope, enabled: boolean) =>
  useQuery({
    queryKey: freshKey(scope),
    queryFn: () => api<{ count: number }>('GET', `/api/spaces/${scope.spaceId}/ideas/fresh`),
    enabled,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: true,
  });

export const settingsKey = (spaceId: string) => ['ideas-settings', spaceId];

// How a round that the page saw being made ended. `since`: when it was started. A round that was not made leaves the
// one before as it was: nothing was found. One that was broken off has no outcome.
export function endOf(round: IdeasRound, since: string): 'ideas' | 'none' | 'failed' {
  if (!round.at) return 'failed';
  return round.at < since ? 'none' : (round.outcome ?? 'failed');
}

// The settings of a space for ideas, with the round that is being made: read again until it has ended. Then `ended`
// says how, and the page of ideas and the number on the side menu are read again.
export function useIdeasSettings(spaceId: string) {
  const client = useQueryClient();
  const view = useQuery({
    queryKey: settingsKey(spaceId),
    queryFn: () => api<IdeasSettingsView>('GET', `/api/spaces/${spaceId}/ideas/settings`),
    refetchInterval: (query) => (query.state.data?.round.running ? 2_000 : false),
  });
  const round = view.data?.round;
  const since = useRef<string | null>(null);
  const [ended, setEnded] = useState<'ideas' | 'none' | 'failed' | null>(null);
  useEffect(() => {
    if (!round) return;
    if (round.running) {
      since.current = round.since;
      setEnded(null);
    } else if (since.current) {
      setEnded(endOf(round, since.current));
      since.current = null;
      void client.invalidateQueries({ queryKey: ['ideas'] });
      void client.invalidateQueries({ queryKey: ['ideas-fresh'] });
    }
  }, [round, client]);
  return { view, ended, running: round?.running ?? false };
}

// What the person chose and the server has not saved yet, and the control whose choice could not be saved. Kept beside
// the settings of the space, not in the page: a page that is opened again goes on with the same choices.
type Unsaved<At> = { value: IdeasSettings | null; failed: { at: At; cause: unknown } | null };
const queues = new Map<string, { at: unknown; value: IdeasSettings }>();

export function useIdeasChoices<At>(spaceId: string) {
  const client = useQueryClient();
  const key = ['ideas-unsaved', spaceId];
  const { data } = useQuery<Unsaved<At>>({
    queryKey: key,
    queryFn: () => ({ value: null, failed: null }),
    initialData: { value: null, failed: null },
    enabled: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  // The choices are saved one after the other, always the newest.
  const save = async (at: At, own: IdeasSettings, change: Partial<IdeasSettings>) => {
    const sending = queues.get(spaceId);
    const value = { ...(sending?.value ?? own), ...change };
    queues.set(spaceId, { at, value });
    client.setQueryData<Unsaved<At>>(key, { value, failed: null });
    if (sending) return;
    let failed: Unsaved<At>['failed'] = null;
    for (let now = queues.get(spaceId); now; now = queues.get(spaceId)) {
      failed = null;
      try {
        await api('PUT', `/api/spaces/${spaceId}/ideas/settings`, now.value);
        // What was read before this does not hold the choice.
        await client.cancelQueries({ queryKey: settingsKey(spaceId) });
        const { value } = now;
        client.setQueryData<IdeasSettingsView>(settingsKey(spaceId), (known) => known && { ...known, ...value });
      } catch (cause) {
        failed = { at: now.at as At, cause };
      }
      if (queues.get(spaceId) === now) queues.delete(spaceId);
    }
    client.setQueryData<Unsaved<At>>(key, { value: null, failed });
    void client.invalidateQueries({ queryKey: settingsKey(spaceId) });
    // The page and the number on the side menu follow the settings.
    await forgetIdeas(client);
  };
  return { unsaved: data.value, failed: data.failed, save };
}

// The new ideas that the server has not been told of yet, among those that a reading showed. Null: nothing to tell.
// The first reading is always told, with or without ideas: opening the page counts.
export function newToTell(shown: Idea[], told: Set<string> | null): Idea[] | null {
  const fresh = shown.filter((idea) => idea.fresh);
  return told && fresh.every((idea) => told.has(idea.id)) ? null : fresh;
}

// The person opened the page and saw these ideas: the number on the side menu goes.
export async function markSeen(client: QueryClient, scope: IdeasScope, shown: Idea[]): Promise<void> {
  const ids = shown.filter((idea) => idea.fresh).map((idea) => idea.id);
  await api('POST', `/api/spaces/${scope.spaceId}/ideas/seen`, { ids });
  // A count that was asked for before this is not the newest any more.
  await client.cancelQueries({ queryKey: freshKey(scope) });
  client.setQueryData(freshKey(scope), { count: 0 });
}

// After a change of the settings, the person's or the server's: no page and no number shows what was read before.
export async function forgetIdeas(client: QueryClient): Promise<void> {
  await Promise.all([client.resetQueries({ queryKey: ['ideas'] }), client.resetQueries({ queryKey: ['ideas-fresh'] })]);
}

// Not for me: the idea leaves the page for good, at once. When the server did not hear it, the card comes back at its
// place and the page is read again.
export async function refuseIdea(client: QueryClient, scope: IdeasScope, id: string): Promise<void> {
  const key = pageKey(scope);
  // A page that was asked for before this still holds the card.
  await client.cancelQueries({ queryKey: key });
  const before = client.getQueryData<IdeasRead>(key);
  const at = before?.ideas.findIndex((idea) => idea.id === id) ?? -1;
  if (before) client.setQueryData<IdeasRead>(key, { ...before, ideas: before.ideas.filter((idea) => idea.id !== id) });
  try {
    await api<void>('POST', `/api/spaces/${scope.spaceId}/ideas/${id}/refuse`);
  } catch (error) {
    // Only this card comes back, into the page as it is now: another one may have gone meanwhile.
    const now = client.getQueryData<IdeasRead>(key);
    const card = before?.ideas[at];
    if (card && now && !now.ideas.some((idea) => idea.id === id))
      client.setQueryData<IdeasRead>(key, {
        ...now,
        ideas: [...now.ideas.slice(0, at), card, ...now.ideas.slice(at)],
      });
    void client.invalidateQueries({ queryKey: key });
    throw error;
  }
}

// An idea's two sentences, cut at the words that name its source.
export function textParts(idea: Pick<Idea, 'text' | 'linked'>): { before: string; linked: string; after: string } {
  const { text, linked } = idea;
  if (!linked || linked.start < 0 || linked.end > text.length || linked.start >= linked.end)
    return { before: text, linked: '', after: '' };
  return {
    before: text.slice(0, linked.start),
    linked: text.slice(linked.start, linked.end),
    after: text.slice(linked.end),
  };
}

// A piece of an idea's text around its assistant's name, where it comes first: the mark goes before that word. In Arabic
// a letter may stand on the name ("لسارة"), which stays whole. Null: the name is not there.
export function aroundName(text: string, name: string): { before: string; word: string; after: string } | null {
  for (let at = text.indexOf(name); name && at >= 0; at = text.indexOf(name, at + 1)) {
    const end = at + name.length;
    // Not within a longer word, such as Neo in Neon.
    if (/^\p{L}/u.test(text.slice(end))) continue;
    const start = at - (/\p{L}*$/u.exec(text.slice(0, at))?.[0].length ?? 0);
    if (start < at && !/\p{Script=Arabic}/u.test(name)) continue;
    // Only the first word of the name stays beside the mark: a long name may go on in the next line.
    const first = name.split(/\s/)[0]?.length ?? name.length;
    return { before: text.slice(0, start), word: text.slice(start, at + first), after: text.slice(at + first) };
  }
  return null;
}

// The address outside Yana that the link of an idea opens: the mail, event or file of a plugin, or a page of the web.
// Null: the link leads to a page of Yana, or the plugin gave no address (the words then stay plain).
export function linkAddress(link: IdeaLink): string | null {
  return (link.kind === 'plugin' || link.kind === 'web') && link.url && /^https?:\/\//i.test(link.url)
    ? link.url
    : null;
}

// Where the link of an idea leads in Yana. A file opens as a preview on the page instead (`fileId`). The chat has no
// address for one message: a message leads to its chat. Null: it leads outside Yana, or nowhere.
export function linkPath(spaceId: string, link: IdeaLink): string | null {
  const assistant = 'assistantId' in link ? `/s/${spaceId}/a/${link.assistantId}` : '';
  switch (link.kind) {
    case 'message':
      return assistant;
    case 'openWork':
      return `${assistant}/open-work`;
    case 'memory':
      return `${assistant}/memory`;
    case 'routine':
      return `${assistant}/routines`;
    case 'file':
      return `/s/${spaceId}/files`;
    case 'aboutYou':
      return '/settings/account/about-you';
    case 'spaceAbout':
      return `/settings/space/${spaceId}/about-you`;
    case 'plugin':
    case 'web':
      return null;
  }
}

// Router state that puts an idea's message in the box of its assistant's chat, not sent.
export type IdeaState = { idea: { id: string; message: string; assistantId: string } };
export const ideaState = (idea: Pick<Idea, 'id' | 'message' | 'assistantId'>): IdeaState => ({
  idea: { id: idea.id, message: idea.message, assistantId: idea.assistantId },
});
