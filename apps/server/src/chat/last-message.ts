import type { LastMessage } from '@app/contracts';
import { and, desc, inArray, ne, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { messages } from '../db/schema';

// Enough for one line of the side menu, before its Markdown is taken out.
const LAST_MESSAGE_CHARS = 300;

// The start of each chat's newest message with words, for the side menu. An answer that another assistant asked for is
// left out: it is not said to the person.
export async function lastMessages(db: Db, chatIds: string[]): Promise<Map<string, LastMessage>> {
  if (chatIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([messages.chatId], {
      chatId: messages.chatId,
      seq: messages.seq,
      role: messages.role,
      assistantId: messages.assistantId,
      text: sql<string>`left(${messages.text}, ${sql.raw(String(LAST_MESSAGE_CHARS))})`,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(
      and(
        inArray(messages.chatId, chatIds),
        ne(messages.text, ''),
        sql`${messages.routine}->>'kind' is distinct from 'ask'`,
      ),
    )
    .orderBy(messages.chatId, desc(messages.seq));
  return new Map(
    rows.map(({ chatId, assistantId, createdAt, ...row }) => [
      chatId,
      { ...row, at: createdAt.toISOString(), ...(assistantId && { assistantId }) },
    ]),
  );
}
