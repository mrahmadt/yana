import {
  type AssistantState,
  type AssistantView,
  type ChatEvent,
  type ChatMessage,
  type GroupView,
  laterRead,
  laterReply,
  type Me,
  needsYouOf,
  newsOf,
  type ReadMark,
  type ReplyMark,
} from '@app/contracts';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api, chatSnapshot, snapshotRevision } from '../api';
import { type AccessPause, listenToChats } from '../chat/events';
import { playDone, smallKiteUrl } from '../components/kite';
import { type News, tellNews } from '../desktop/news';
import { useSession } from '../hooks';
import { i18n } from '../i18n';

// The words for what an assistant is doing, which its moving kite or outline only adds to. `state`: the same, as one
// item of a list of states (the sidebar's names for screen readers).
const ACTIVITY_KEYS = {
  working: 'working',
  'needs-you': 'needsYou',
  'couldnt-finish': 'couldntFinish',
  paused: 'paused',
} as const satisfies Partial<Record<AssistantState, string>>;
export function activityWords(activity: AssistantState): string | null {
  return activity === 'ready' ? null : i18n.t(`activity.${ACTIVITY_KEYS[activity]}`);
}
export function activityState(activity: AssistantState): string | null {
  return activity === 'ready' ? null : i18n.t(`sidebar.state.${ACTIVITY_KEYS[activity]}`);
}

// What the events have said of each assistant since the page opened. A list that is loaded is merged with it, so an
// answer that left the server before an event arrived does not take the event back.
type Activity = Pick<AssistantView, 'chatId' | 'newest' | 'read' | 'routineSeq' | 'deletedThrough' | 'last'>;
const known = new Map<string, Activity>();
// As much of a message as the server gives for the side menu.
const LAST_TEXT = 300;
// The name, space and look of every assistant a list showed, for notifications once that list has left the cache.
type Named = Pick<AssistantView, 'name' | 'spaceId' | 'kite' | 'photo'>;
const named = new Map<string, Named>();
// The same for groups, which have no look.
const namedGroups = new Map<string, { name: string; spaceId: string }>();
// The replies being written in groups, by their ids: several members can write at once.
const groupReplies = new Map<string, { groupId: string; assistantId: string | null; mark: ReplyMark }>();

function mergeActivity(current: Activity, next: Partial<Activity>): Activity {
  const deletedThrough = Math.max(current.deletedThrough ?? 0, next.deletedThrough ?? 0);
  const newest = next.newest ? laterReply(current.newest, next.newest) : current.newest;
  const routineSeq = Math.max(current.routineSeq ?? 0, next.routineSeq ?? 0);
  const last = next.last && next.last.seq >= (current.last?.seq ?? 0) ? next.last : current.last;
  return {
    chatId: current.chatId ?? next.chatId ?? null,
    deletedThrough,
    newest: newest && newest.seq > deletedThrough ? newest : null,
    routineSeq: routineSeq > deletedThrough ? routineSeq : 0,
    read: next.read ? laterRead(current.read, next.read) : current.read,
    last: last && last.seq > deletedThrough ? last : undefined,
  };
}

// One assistant with what is known of it: the newest reply and what was seen only move forward, so an event that
// arrives late or again (learning tells a finished reply again) changes nothing.
function withKnown(assistant: AssistantView): AssistantView {
  const seen = known.get(assistant.id);
  return seen ? { ...assistant, ...mergeActivity(assistant, seen) } : assistant;
}

// A list of assistants as the server gave it, with what the events have said since; what the list has that is newer
// is kept as known too, so that a later event is compared with it. Its members are the server's.
export function withEvents(list: AssistantView[], before: ReadonlyMap<string, Activity> = known): AssistantView[] {
  return list.map((assistant) => {
    // An approval can start or finish without changing the reply or its attempt. Prefer the
    // fetched mark on a tie unless a newer event reached this page during the read.
    const seen = known.get(assistant.id);
    const merged =
      seen && before.get(assistant.id)?.newest === seen.newest
        ? { ...assistant, ...mergeActivity(seen, assistant) }
        : withKnown(assistant);
    learn(merged.id, merged);
    const { name, spaceId, kite, photo } = merged;
    named.set(merged.id, { name, spaceId, kite, photo });
    return merged;
  });
}

export function readAssistants(spaceId: string | undefined) {
  const before = new Map(known);
  return chatSnapshot<AssistantView[]>(`/api/spaces/${spaceId}/assistants`, (list) => withEvents(list, before));
}

export async function readGroups(spaceId: string | undefined) {
  const groups = await api<GroupView[]>('GET', `/api/spaces/${spaceId}/groups`);
  for (const group of groups) namedGroups.set(group.id, { name: group.name, spaceId: group.spaceId });
  return groups;
}

function learn(assistantId: string, change: Partial<Activity>) {
  const seen = known.get(assistantId) ?? { chatId: null, newest: null, read: { seq: 0, attempt: 0 } };
  known.set(assistantId, mergeActivity(seen, change));
}

// Puts what is known of an assistant into the lists that pages have loaded, without loading them again.
function update(queryClient: QueryClient, assistantId: string) {
  for (const [key, list] of queryClient.getQueriesData<AssistantView[]>({ queryKey: ['assistants'] })) {
    if (!list?.some((assistant) => assistant.id === assistantId)) continue;
    queryClient.setQueryData<AssistantView[]>(
      key,
      list.map((assistant) => (assistant.id === assistantId ? withKnown(assistant) : assistant)),
    );
  }
}

// The person saw a reply, as the server answered when the chat said so.
export function sawReply(queryClient: QueryClient, assistantId: string, read: ReadMark) {
  learn(assistantId, { read });
  update(queryClient, assistantId);
}

// Exported for tests.
export function heard(queryClient: QueryClient, event: ChatEvent) {
  // A group was made, renamed, deleted or seen, or a message in one was sent or ended: the lists of groups read again.
  if (event.type === 'groups' || event.type === 'group-message') {
    if (event.type === 'groups' || event.message.status !== 'streaming')
      void queryClient.invalidateQueries({ queryKey: ['groups'] });
    if (event.type === 'group-message') heardInGroup(queryClient, event.groupId, event.message);
    return;
  }
  if (event.type === 'location') {
    void queryClient.invalidateQueries({ queryKey: ['location-ask'] });
    return;
  }
  if (event.type === 'places') {
    void queryClient.invalidateQueries({ queryKey: ['places'] });
    if (typeof window !== 'undefined') void window.yanaPhone?.call('places-changed').catch(() => {});
    return;
  }
  if (event.type === 'computer') {
    // The computer's Problem mark: in the lists, and on its Computer page.
    for (const [key, list] of queryClient.getQueriesData<AssistantView[]>({ queryKey: ['assistants'] })) {
      if (!list?.some((assistant) => assistant.id === event.assistantId)) continue;
      queryClient.setQueryData<AssistantView[]>(
        key,
        list.map(({ computerProblem: _was, ...assistant }) =>
          assistant.id !== event.assistantId
            ? { ...assistant, ...(_was && { computerProblem: _was }) }
            : { ...assistant, ...(event.problem && { computerProblem: true as const }) },
        ),
      );
    }
    void queryClient.invalidateQueries({ queryKey: ['computer', event.assistantId] });
    return;
  }
  if (event.type === 'message' && event.message.text && event.message.routine?.kind !== 'ask') {
    const { seq, role, text, createdAt } = event.message;
    learn(event.assistantId, { last: { seq, role, text: text.slice(0, LAST_TEXT), at: createdAt } });
  }
  if (event.type === 'read' || event.type === 'reset') {
    learn(event.assistantId, event);
    // A reset can leave a saved reply open in another tab as the only copy.
    if (event.type === 'reset') void queryClient.invalidateQueries({ queryKey: ['saved-replies'] });
  } else if (event.type === 'message' && event.message.routine?.kind === 'ask') {
    // Another assistant's answer to the main assistant: kept in its chat, never news.
  } else if (event.type === 'message' && event.message.routine) {
    const { id, routine, seq, text } = event.message;
    // Not when a snooze changes it: it is told when it is sent again.
    if (routine.kind === 'reminder' && !routine.revision && seq > (known.get(event.assistantId)?.routineSeq ?? 0))
      tellAbout(queryClient, event.assistantId, 'reminder', text, id);
    // A routine's task has something to report, or its failures paused the routine.
    if (seq > (known.get(event.assistantId)?.routineSeq ?? 0)) {
      if (routine.kind === 'work') tellAbout(queryClient, event.assistantId, 'result', text, id);
      if (routine.kind === 'failure' && routine.paused) tellAbout(queryClient, event.assistantId, 'couldnt-finish');
    }
    // An account of a plugin needs the person: the notice reads from the list whether it still does.
    if (routine.kind === 'account') {
      void queryClient.invalidateQueries({ queryKey: ['plugins'] });
      if (seq > (known.get(event.assistantId)?.routineSeq ?? 0)) tellAbout(queryClient, event.assistantId, 'needs-you');
    }
    // The assistant replied to job after job by itself, and goes on only when the person writes.
    if (routine.kind === 'job' && routine.waits && seq > (known.get(event.assistantId)?.routineSeq ?? 0))
      tellAbout(queryClient, event.assistantId, 'waiting');
    // A video that the assistant started is ready, or could not be made.
    if (routine.kind === 'video' && seq > (known.get(event.assistantId)?.routineSeq ?? 0)) {
      tellAbout(queryClient, event.assistantId, routine.failed ? 'couldnt-finish' : 'replied', event.message.text);
      void queryClient.invalidateQueries({ queryKey: ['assistant-counts', event.assistantId] });
    }
    // A routine's card came, or was answered: whether one still waits is in the list, read again.
    if (routine.kind === 'asks') {
      if (event.message.tools[0]?.status === 'waiting' && seq > (known.get(event.assistantId)?.routineSeq ?? 0))
        tellAbout(queryClient, event.assistantId, 'needs-you');
      void queryClient.invalidateQueries({ queryKey: ['assistants'] });
    }
    learn(event.assistantId, { chatId: event.chatId, routineSeq: event.message.seq });
    void queryClient.invalidateQueries({ queryKey: ['routines'] });
    void queryClient.invalidateQueries({ queryKey: ['routine-history'] });
  } else if (event.type === 'message' && event.message.role === 'assistant') {
    const { message } = event;
    // It may have written a file, or added to open work or routines.
    if (message.status !== 'streaming')
      void queryClient.invalidateQueries({ queryKey: ['assistant-counts', event.assistantId] });
    // Try again can replace a saved answer under the same message ID.
    if (message.attempt > 1 && message.status === 'streaming' && !message.text)
      void queryClient.invalidateQueries({ queryKey: ['saved-replies'] });
    const mark = markOf(message);
    const was = known.get(event.assistantId)?.newest ?? listed(queryClient, event.assistantId)?.newest ?? null;
    learn(event.assistantId, { chatId: event.chatId, newest: mark });
    const now = known.get(event.assistantId)?.newest;
    // Done plays only when this page saw the reply being written and then finish.
    if (was?.status === 'streaming' && now?.status === 'complete' && was.id === now.id && was.attempt === now.attempt)
      playDone(event.assistantId);
    const news = newsOf(was, now ?? null);
    if (news) tellAbout(queryClient, event.assistantId, news, message.text);
  } else if (event.type === 'tool') {
    const inGroup = groupReplies.get(event.messageId);
    if (inGroup) {
      const { mark } = inGroup;
      if (mark.attempt !== event.attempt || (event.call.status !== 'waiting' && !event.call.approval)) return;
      const { needsYou: _was, ...rest } = mark;
      followGroupReply(queryClient, {
        ...inGroup,
        mark: event.call.status === 'waiting' ? { ...rest, needsYou: true } : rest,
      });
      return;
    }
    // A call of the newest reply starts or stops waiting for the person's approval: Needs you follows it.
    const assistantId = assistantOfChat(queryClient, event.chatId);
    const newest = assistantId ? (known.get(assistantId)?.newest ?? listed(queryClient, assistantId)?.newest) : null;
    if (!assistantId || !newest || newest.id !== event.messageId || newest.attempt !== event.attempt) return;
    if (newest.status !== 'streaming' || (event.call.status !== 'waiting' && !event.call.approval)) return;
    const needsYou = event.call.status === 'waiting';
    if (Boolean(newest.needsYou) === needsYou) return;
    const { needsYou: _was, ...rest } = newest;
    learn(assistantId, { newest: needsYou ? { ...rest, needsYou } : rest });
    update(queryClient, assistantId);
    if (needsYou) tellAbout(queryClient, assistantId, 'needs-you');
    return;
  } else if (event.type !== 'message') return;
  update(queryClient, event.assistantId);
}

const markOf = (message: ChatMessage): ReplyMark => ({
  id: message.id,
  seq: message.seq,
  attempt: message.attempt,
  status: message.status,
  ...(needsYouOf(message) && { needsYou: true }),
});

// A message of a group's chat: a member's reply is followed until it ends, for Yana Desktop's notifications.
function heardInGroup(queryClient: QueryClient, groupId: string, message: ChatMessage) {
  if (message.role !== 'assistant') return;
  if (message.routine) {
    const news = newsOfRoutine(message);
    if (message.routine.kind === 'account') void queryClient.invalidateQueries({ queryKey: ['plugins'] });
    if (news) tellOfGroup(queryClient, groupId, message.assistantId ?? null, news, message);
    void queryClient.invalidateQueries({ queryKey: ['routines'] });
    void queryClient.invalidateQueries({ queryKey: ['routine-history'] });
    return;
  }
  followGroupReply(
    queryClient,
    { groupId, assistantId: message.assistantId ?? null, mark: markOf(message) },
    message.text,
  );
}

function followGroupReply(
  queryClient: QueryClient,
  reply: { groupId: string; assistantId: string | null; mark: ReplyMark },
  text?: string,
) {
  const { groupId, assistantId, mark } = reply;
  const news = newsOf(groupReplies.get(mark.id)?.mark ?? null, mark);
  if (mark.status === 'streaming') groupReplies.set(mark.id, reply);
  else groupReplies.delete(mark.id);
  if (news) tellOfGroup(queryClient, groupId, assistantId, news, { id: mark.id, text: text ?? '' });
}

// What a message that came by itself in a group is news of, as in a private chat. One that changes later, as a snoozed
// reminder or an answered card, is not told again.
function newsOfRoutine({ routine, tools }: ChatMessage): News | null {
  if (routine?.kind === 'reminder') return routine.revision ? null : 'reminder';
  if (routine?.kind === 'work') return 'result';
  if (routine?.kind === 'failure') return routine.paused ? 'couldnt-finish' : null;
  if (routine?.kind === 'job') return routine.waits ? 'waiting' : null;
  if (routine?.kind === 'account') return 'needs-you';
  if (routine?.kind === 'video') return routine.failed ? 'couldnt-finish' : 'replied';
  return routine?.kind === 'asks' && tools[0]?.status === 'waiting' ? 'needs-you' : null;
}

// As `tellAbout`, for a member's message in a group.
function tellOfGroup(
  queryClient: QueryClient,
  groupId: string,
  assistantId: string | null,
  news: News,
  { id, text }: { id: string; text: string },
) {
  const group = namedGroups.get(groupId);
  const writer = assistantId ? (listed(queryClient, assistantId) ?? named.get(assistantId)) : undefined;
  void tellNews(
    {
      assistantId,
      spaceId: group?.spaceId ?? writer?.spaceId ?? null,
      name: writer?.name ?? null,
      group: { id: groupId, name: group?.name ?? null },
      news,
      text,
      ...((news === 'reminder' || news === 'result') && { messageId: id }),
      picture: pictureOf(writer),
    },
    notificationsOff(queryClient),
  );
}

const pictureOf = (assistant?: Named) => assistant && (assistant.photo ?? smallKiteUrl(assistant.kite));

// The notifications the person turned off in Settings.
function notificationsOff(queryClient: QueryClient): News[] {
  for (const [, me] of queryClient.getQueriesData<Me | null>({ queryKey: ['me'] }))
    if (me) return me.user.notificationsOff;
  return [];
}

// A system notification in Yana Desktop, with the assistant's name and where its chat is.
function tellAbout(queryClient: QueryClient, assistantId: string, news: News, text?: string, messageId?: string) {
  const assistant = listed(queryClient, assistantId) ?? named.get(assistantId);
  void tellNews(
    {
      assistantId,
      spaceId: assistant?.spaceId ?? null,
      name: assistant?.name ?? null,
      news,
      text,
      ...(messageId && { messageId }),
      picture: pictureOf(assistant),
    },
    notificationsOff(queryClient),
  );
}

// The assistant of a chat, as the page knows it.
function assistantOfChat(queryClient: QueryClient, chatId: string): string | undefined {
  for (const [id, activity] of known) if (activity.chatId === chatId) return id;
  for (const [, list] of queryClient.getQueriesData<AssistantView[]>({ queryKey: ['assistants'] })) {
    const found = list?.find((assistant) => assistant.chatId === chatId);
    if (found) return found.id;
  }
  return undefined;
}

function listed(queryClient: QueryClient, assistantId: string): AssistantView | undefined {
  for (const [, list] of queryClient.getQueriesData<AssistantView[]>({ queryKey: ['assistants'] })) {
    const found = list?.find((assistant) => assistant.id === assistantId);
    if (found) return found;
  }
  return undefined;
}

// If the stream beats a list's first response, wait for that read before comparing revisions.
// Invalidating it immediately could share the in-flight request and miss a change in the gap.
export async function refreshActivity(client: QueryClient, revision?: string) {
  const lists = client.getQueryCache().findAll({
    predicate: ({ queryKey }) => queryKey[0] === 'assistants' || queryKey[0] === 'saved-replies',
  });
  await Promise.all(
    lists.map(async (query) => {
      if (query.state.fetchStatus === 'fetching') await query.promise?.catch(() => undefined);
      if (revision && query.state.status === 'success' && snapshotRevision(query.state.data) === revision) return;
      await client.invalidateQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false });
    }),
  );
}

// Keeps what each assistant is doing up to date from the events of the person's chats, without loading the lists
// (and their photos) again; only when the stream starts again, since events may have been missed. Rendered once, by
// the app's frame, once the person is let in.
export function ActivityFeed({ onPause }: { onPause: (pause: AccessPause | null) => void }) {
  const queryClient = useQueryClient();
  const { refetch } = useSession();
  useEffect(
    () =>
      listenToChats({
        onOpen: (revision) => {
          onPause(null);
          void refreshActivity(queryClient, revision);
        },
        onPause,
        onAuthRequired: () => {
          onPause(null);
          void refetch();
          void queryClient.invalidateQueries({ queryKey: ['me'] });
        },
        onEvent: (event) => heard(queryClient, event),
      }),
    [queryClient, onPause, refetch],
  );
  return null;
}
