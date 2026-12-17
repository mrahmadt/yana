import type { ChatMessage, ToolCall } from '@app/contracts';
import type { messages } from '../db/schema';

// A message as the pages see it.
export const messageView = (row: typeof messages.$inferSelect): ChatMessage => ({
  id: row.id,
  seq: row.seq,
  role: row.role,
  text: row.text,
  status: row.status,
  attempt: row.attempt,
  error: row.error,
  tools: row.tools as ToolCall[],
  sources: row.sources as ChatMessage['sources'],
  continuable: row.continuable,
  delivery: row.delivery ?? null,
  createdAt: row.createdAt.toISOString(),
});
