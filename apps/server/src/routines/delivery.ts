import type { ChatMessage, RoutineMessage } from '@app/contracts';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { messageEvent, messageView } from '../chat/message-view';
import type { Db } from '../db';
import {
  chats,
  groupMembers,
  messages,
  pluginSuggestions,
  routineEvents,
  routineRuns,
  routines,
  skillSuggestions,
} from '../db/schema';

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

// The group where an assistant's routine writes: null once the assistant is no longer a member, or the group is gone.
export async function groupToTell(
  db: Pick<Db, 'select'>,
  { assistantId, groupId }: { assistantId: string; groupId: string | null },
): Promise<string | null> {
  if (!groupId) return null;
  const [member] = await db
    .select({ groupId: groupMembers.groupId })
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.assistantId, assistantId)));
  return member?.groupId ?? null;
}

// The same in a query of `routines` with `groupMembers`.
export const writesThere = and(
  eq(groupMembers.groupId, routines.groupId),
  eq(groupMembers.assistantId, routines.assistantId),
);

// Called in the same transaction that records the run. Share the chat lock with Send and reset;
// only the caller, after commit, may tell the person's open pages.
export async function deliver(
  tx: Tx,
  owner: { userId: string; assistantId: string; groupId: string | null },
  text: string,
  routine: RoutineMessage,
  sources: ChatMessage['sources'] = [],
  tools: ChatMessage['tools'] = [],
) {
  const { userId, assistantId } = owner;
  const group = await groupToTell(tx, owner);
  if (!group) await tx.insert(chats).values({ userId, assistantId }).onConflictDoNothing();
  const [chat] = await tx
    .select({ id: chats.id, assistantId: chats.assistantId, groupId: chats.groupId })
    .from(chats)
    .where(and(group ? eq(chats.groupId, group) : eq(chats.assistantId, assistantId), eq(chats.userId, userId)))
    .for('update');
  if (!chat) throw new Error('No chat for this assistant');
  const [row] = await tx
    .insert(messages)
    .values({
      chatId: chat.id,
      role: 'assistant',
      ...(group && { assistantId }),
      text,
      routine,
      sources,
      tools,
      createdAt: sql`clock_timestamp()`,
    })
    .returning();
  if (!row) throw new Error('Could not deliver the message');
  // The report's card for a plugin waits for the person from now on.
  for (const { id, pluginSuggestion: card } of tools)
    if (card)
      await tx
        .insert(pluginSuggestions)
        .values({ id: card.id, assistantId, key: card.key, replyId: row.id, workflowId: '', callId: id });
  // The same for a skill that a review wrote.
  for (const { id, skillSuggestion: card } of tools)
    if (card) {
      const { id: cardId, changes, ...skill } = card;
      await tx
        .insert(skillSuggestions)
        .values({ id: cardId, assistantId, replyId: row.id, workflowId: '', callId: id, skill, changes });
    }
  await tx.update(chats).set({ routineSeq: row.seq }).where(eq(chats.id, chat.id));
  return messageEvent(chat, messageView(row));
}
