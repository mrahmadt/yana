import type { ChatMessage, MessageFile, ToolCall } from '@app/contracts';
import type { messages } from '../db/schema';

// A message as the pages see it, with its file's card when that is known.
export const messageView = (row: typeof messages.$inferSelect, files?: MessageFile[]): ChatMessage => ({
  id: row.id,
  seq: row.seq,
  role: row.role,
  text: row.text,
  ...(row.routine && { routine: row.routine }),
  status: row.status,
  attempt: row.attempt,
  error: row.error,
  ...(row.errorKey && { errorKey: row.errorKey, errorValues: row.errorValues ?? undefined }),
  tools: row.tools as ToolCall[],
  sources: row.sources as ChatMessage['sources'],
  continuable: row.continuable,
  delivery: row.delivery ?? null,
  ...(row.assistantId && { assistantId: row.assistantId }),
  ...(row.quote && { quote: row.quote }),
  ...(row.chosen && row.speakers && { chosen: row.speakers }),
  createdAt: row.createdAt.toISOString(),
  ...(files && { files }),
});
