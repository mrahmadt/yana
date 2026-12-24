import type { ChatEvent, ChatMessage, RoutineMessage } from '@app/contracts';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { messageView } from '../chat/message-view';
import type { Db } from '../db';
import { chats, messages, routineEvents, routineRuns } from '../db/schema';

type Tx = Pick<Db, 'insert' | 'select' | 'update' | 'delete'>;

export async function trimHistory(tx: Tx, routineId: string) {
  const older = tx
    .select({ id: routineRuns.id })
    .from(routineRuns)
    .where(eq(routineRuns.routineId, routineId))
    // Skips can outnumber the history window during a long task. Keep its active slot.
    .orderBy(desc(sql`${routineRuns.status} = 'running'`), desc(routineRuns.firedAt))
    .offset(20);
  await tx.delete(routineRuns).where(inArray(routineRuns.id, older));
}

// Requests waiting at an address do not survive a pause, a new instruction or another trigger.
export async function dropWaiting(tx: Pick<Db, 'delete'>, routineId: string) {
  await tx.delete(routineEvents).where(and(eq(routineEvents.routineId, routineId), eq(routineEvents.claimed, false)));
}

// Called in the same transaction that records the run. Share the chat lock with Send and reset;
// only the caller, after commit, may tell the person's open pages.
export async function deliver(
  tx: Tx,
  owner: { userId: string; assistantId: string },
  text: string,
  routine: RoutineMessage,
  sources: ChatMessage['sources'] = [],
  tools: ChatMessage['tools'] = [],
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
    .values({ chatId: chat.id, role: 'assistant', text, routine, sources, tools, createdAt: sql`clock_timestamp()` })
    .returning();
  if (!row) throw new Error('Could not deliver the message');
  await tx.update(chats).set({ routineSeq: row.seq }).where(eq(chats.id, chat.id));
  return { type: 'message', chatId: chat.id, assistantId, message: messageView(row) };
}
