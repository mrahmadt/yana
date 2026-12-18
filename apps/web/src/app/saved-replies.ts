import { type ChatMessage, type SavedReply, type SavedReplyMark, speakable } from '@app/contracts';
import { type QueryClient, useQuery } from '@tanstack/react-query';
import { ApiError, api } from '../api';

const path = (spaceId: string) => `/api/spaces/${spaceId}/saved-replies`;
const marksKey = (spaceId: string) => ['saved-replies', spaceId, 'marks'];
const copiesKey = (spaceId: string) => ['saved-replies', spaceId, 'copies'];

// The sidebar, the assistant menu and chat share just the IDs, including saves older than the visible chat.
export function useSavedMarks(spaceId: string) {
  return useQuery({
    queryKey: marksKey(spaceId),
    queryFn: () => api<SavedReplyMark[]>('GET', `${path(spaceId)}/marks`),
    enabled: Boolean(spaceId),
    refetchOnWindowFocus: true,
  });
}

export function useSavedReplies(spaceId: string) {
  return useQuery({
    queryKey: copiesKey(spaceId),
    queryFn: () => api<SavedReply[]>('GET', path(spaceId)),
    enabled: Boolean(spaceId),
    refetchOnWindowFocus: true,
  });
}

export async function saveReply(client: QueryClient, spaceId: string, message: ChatMessage) {
  const mark = await api<SavedReplyMark>('POST', path(spaceId), { messageId: message.id, attempt: message.attempt });
  await client.cancelQueries({ queryKey: marksKey(spaceId) });
  client.setQueryData<SavedReplyMark[]>(marksKey(spaceId), (rows = []) => [
    mark,
    ...rows.filter((row) => row.id !== mark.id),
  ]);
  void client.invalidateQueries({ queryKey: copiesKey(spaceId) });
}

export async function removeSavedReply(client: QueryClient, spaceId: string, id: string, confirm = false) {
  try {
    await api('DELETE', `${path(spaceId)}/${id}${confirm ? '?confirm=true' : ''}`);
  } catch (error) {
    // A different page may already have removed this copy.
    if (!(error instanceof ApiError && error.status === 404)) throw error;
  }
  // An older response in flight must not put the bookmark back.
  await client.cancelQueries({ queryKey: ['saved-replies', spaceId] });
  client.setQueryData<SavedReplyMark[]>(marksKey(spaceId), (rows) => rows?.filter((row) => row.id !== id));
  client.setQueryData<SavedReply[]>(copiesKey(spaceId), (rows) => rows?.filter((row) => row.id !== id));
}

export function matchingReplies(replies: SavedReply[], assistantId: string | null, search: string) {
  const query = search.trim().toLowerCase();
  return replies.filter(
    (reply) =>
      (!assistantId || reply.assistantId === assistantId) &&
      (!query || [reply.title, reply.assistantName, reply.text].some((value) => value.toLowerCase().includes(query))),
  );
}

// The reader already shows the title. Don't repeat the first heading if it supplied exactly those words.
export function replyBody(reply: SavedReply): string {
  const heading = reply.text.match(/^\s*#{1,6}[ \t]+(.+)(?:\r?\n|$)/);
  return heading && heading[1]?.trim() === reply.title ? reply.text.slice(heading[0].length).trimStart() : reply.text;
}

export function replyExcerpt(reply: SavedReply, search: string): string {
  const body = replyBody(reply);
  const match = search.trim() ? body.toLowerCase().indexOf(search.trim().toLowerCase()) : 0;
  const start = Math.max(0, match - 35);
  const piece = body.slice(start, start + 320);
  const plain = speakable(piece).replace(/\s+/g, ' ');
  return start > 0 ? `…${plain}` : plain;
}
