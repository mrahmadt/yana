import { type ChatMessage, type SavedReply, type SavedReplyMark, speakable } from '@app/contracts';
import { type QueryClient, useQuery } from '@tanstack/react-query';
import { ApiError, api } from '../api';

export type SavedScope = { userId: string; spaceId: string };
const path = ({ spaceId }: SavedScope) => `/api/spaces/${spaceId}/saved-replies`;
const marksKey = (scope: SavedScope) => ['saved-replies', scope, 'marks'];
const copiesKey = (scope: SavedScope) => ['saved-replies', scope, 'copies'];

// The sidebar, the assistant menu and chat share just the IDs, including saves older than the visible chat.
export function useSavedMarks(scope: SavedScope) {
  return useQuery({
    queryKey: marksKey(scope),
    queryFn: () => api<SavedReplyMark[]>('GET', `${path(scope)}/marks`),
    enabled: Boolean(scope.spaceId),
    refetchOnWindowFocus: true,
  });
}

export function useSavedReplies(scope: SavedScope) {
  return useQuery({
    queryKey: copiesKey(scope),
    queryFn: () => api<SavedReply[]>('GET', path(scope)),
    refetchOnWindowFocus: true,
  });
}

export async function saveReply(client: QueryClient, scope: SavedScope, message: ChatMessage) {
  const mark = await api<SavedReplyMark>('POST', path(scope), { messageId: message.id, attempt: message.attempt });
  await client.cancelQueries({ queryKey: ['saved-replies', scope] });
  client.setQueryData<SavedReplyMark[]>(marksKey(scope), (rows = []) => [
    mark,
    ...rows.filter((row) => row.id !== mark.id),
  ]);
  void client.invalidateQueries({ queryKey: copiesKey(scope) });
}

export async function removeSavedReply(client: QueryClient, scope: SavedScope, id: string, confirm = false) {
  try {
    await api('DELETE', `${path(scope)}/${id}${confirm ? '?confirm=true' : ''}`);
  } catch (error) {
    // A different page may already have removed this copy.
    if (!(error instanceof ApiError && error.status === 404)) throw error;
  }
  // An older response in flight must not put the bookmark back.
  await client.cancelQueries({ queryKey: ['saved-replies', scope] });
  client.setQueryData<SavedReplyMark[]>(marksKey(scope), (rows) => rows?.filter((row) => row.id !== id));
  client.setQueryData<SavedReply[]>(copiesKey(scope), (rows) => rows?.filter((row) => row.id !== id));
  // If this was a first load, there were no cached rows to update. Restart that load for any open page.
  void client.invalidateQueries({ queryKey: ['saved-replies', scope], predicate: (query) => !query.state.data });
}

export function matchingReplies(replies: SavedReply[], assistantId: string | null, search: string) {
  const query = search.trim().toLowerCase();
  return replies.filter(
    (reply) =>
      (!assistantId || reply.assistantId === assistantId) &&
      (!query ||
        reply.title.toLowerCase().includes(query) ||
        reply.assistantName.toLowerCase().includes(query) ||
        replyText(reply).toLowerCase().includes(query)),
  );
}

// The reader already shows the title. Don't repeat the first heading if it supplied exactly those words.
export function replyBody(reply: SavedReply): string {
  const heading = reply.text.match(/^(?:[ \t]*\r?\n)* {0,3}#{1,6}[ \t]+.+(?:\r?\n|$)/)?.[0];
  return heading && !heading.includes('](') && speakable(heading) === reply.title
    ? reply.text.slice(heading.length)
    : reply.text;
}

// Use the same words for the search and excerpt. In a fenced block the code itself is searchable.
function replyText(reply: SavedReply): string {
  return replyBody(reply)
    .split(/^ {0,3}(?:`{3,}|~{3,}).*$/gm)
    .map((part, index) => (index % 2 === 0 ? speakable(part) : part))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function replyExcerpt(reply: SavedReply, search: string): string {
  const body = replyText(reply);
  const match = search.trim() ? body.toLowerCase().indexOf(search.trim().toLowerCase()) : 0;
  const start = Math.max(0, match - 35);
  const piece = body.slice(start, start + 320);
  return start > 0 ? `…${piece}` : piece;
}
