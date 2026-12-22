import type { LastMessage } from '@app/contracts';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { chats, messages } from '../db/schema';

// Enough for one line of the side menu, before its Markdown is taken out.
const LAST_MESSAGE_CHARS = 300;

// The start of each chat's newest message with words, for the side menu. An answer that another assistant asked for is
// left out: it is not said to the person.
export async function lastMessages(db: Db, chatIds: string[]): Promise<Map<string, LastMessage>> {
  if (chatIds.length === 0) return new Map();
  // One look at the newest end of each chat's own index: a long chat costs no more than a short one.
  const newest = db
    .select({
      seq: messages.seq,
      role: messages.role,
      assistantId: messages.assistantId,
      text: sql<string>`left(${messages.text}, ${sql.raw(String(LAST_MESSAGE_CHARS))})`.as('text'),
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.chatId, chats.id),
        ne(messages.text, ''),
        sql`${messages.routine}->>'kind' is distinct from 'ask'`,
      ),
    )
    .orderBy(desc(messages.seq))
    .limit(1)
    .as('newest');
  const rows = await db
    .select({
      chatId: chats.id,
      seq: newest.seq,
      role: newest.role,
      assistantId: newest.assistantId,
      text: newest.text,
      createdAt: newest.createdAt,
    })
    .from(chats)
    .innerJoinLateral(newest, sql`true`)
    .where(inArray(chats.id, chatIds));
  return new Map(
    rows.map(({ chatId, assistantId, createdAt, ...row }) => [
      chatId,
      { ...row, at: createdAt.toISOString(), ...(assistantId && { assistantId }) },
    ]),
  );
}
