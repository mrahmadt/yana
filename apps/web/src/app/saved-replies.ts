import { type ChatMessage, type SavedReply, type SavedReplyMark, speakable, withoutEmphasis } from '@app/contracts';
import { type QueryClient, useQuery } from '@tanstack/react-query';
import { ApiError, api, chatSnapshot } from '../api';
import { sidebarQuery } from './data';

export type SavedScope = { userId: string; spaceId: string };
const path = ({ spaceId }: SavedScope) => `/api/spaces/${spaceId}/saved-replies`;
const marksKey = (scope: SavedScope) => ['saved-replies', scope, 'marks'];
const copiesKey = (scope: SavedScope) => ['saved-replies', scope, 'copies'];

// The sidebar, the assistant menu and chat share just the IDs, including saves older than the visible chat.
export function useSavedMarks(scope: SavedScope) {
  return useQuery({
    queryKey: marksKey(scope),
    ...sidebarQuery(() => chatSnapshot<SavedReplyMark[]>(`${path(scope)}/marks`)),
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
  // A cancelled refresh can contain newer saves, even when the list already has cached rows.
  void client.invalidateQueries({ queryKey: ['saved-replies', scope] });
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

// Only discount inline formatting. A link, number or other content missing from the title must stay in the reader.
export function replyBody(reply: SavedReply): string {
  const heading = reply.text.match(/^(?:[ \t]*\r?\n)* {0,3}#{1,6}[ \t]+(.+)(?:\r?\n|$)/);
  return heading?.[1] && withoutEmphasis(heading[1].trim()) === reply.title
    ? reply.text.slice(heading[0].length)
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
