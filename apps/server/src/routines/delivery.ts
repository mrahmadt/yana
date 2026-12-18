import type { ChatEvent, RoutineMessage } from '@app/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { messageView } from '../chat/message-view';
import type { Db } from '../db';
import { chats, messages } from '../db/schema';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

// Called in the same transaction that records the run. Share the chat lock with Send and reset;
// only the caller, after commit, may tell the person's open pages.
export async function deliver(
  tx: Tx,
  owner: { userId: string; assistantId: string },
  text: string,
  routine: RoutineMessage,
): Promise<Extract<ChatEvent, { type: 'message' }>> {
  const { userId, assistantId } = owner;
  await tx.insert(chats).values({ userId, assistantId }).onConflictDoNothing();
  const [chat] = await tx
    .select({ id: chats.id })
    .from(chats)
    .where(and(eq(chats.assistantId, assistantId), eq(chats.userId, userId)))
    .for('update');
  if (!chat) throw new Error('No chat for this assistant');
  const [row] = await tx
    .insert(messages)
    .values({ chatId: chat.id, role: 'assistant', text, routine, createdAt: sql`clock_timestamp()` })
    .returning();
  if (!row) throw new Error('Could not deliver the message');
  await tx.update(chats).set({ routineSeq: row.seq }).where(eq(chats.id, chat.id));
  return { type: 'message', chatId: chat.id, assistantId, message: messageView(row) };
}
