import { randomUUID } from 'node:crypto';
import { type Reminder, ReminderInputSchema, ROUTINE_LIMIT, type RoutinesView, type ToolCall } from '@app/contracts';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, count, eq, inArray, sql } from 'drizzle-orm';
import type { ToolOutcome } from '../chat/tools';
import type { Db } from '../db';
import { assistants, chats, messages, routineChanges, routines, serverSettings, spaces, user } from '../db/schema';
import { parseBody } from '../http';
import { looksLikeSecret } from '../memory/secret-like';
import { DB } from '../tokens';
import { localMinute } from './clock';
import type { RoutineCommand } from './tool';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type RoutineOwner = { userId: string; assistantId: string };
export type ChatWrite = RoutineOwner & {
  replyId: string;
  workflowId: string;
  step: number;
  callId: string;
  sentAt: Date;
  signal: AbortSignal;
  listBudget?: () => number;
};
type Changes = Omit<Reminder, 'id' | 'enabled' | 'done'> | { enabled: boolean };
const fields = {
  id: routines.id,
  name: routines.name,
  message: routines.message,
  date: routines.date,
  time: routines.time,
  enabled: routines.enabled,
  done: routines.done,
};
export const mine = ({ userId, assistantId }: RoutineOwner) =>
  and(eq(routines.userId, userId), eq(routines.assistantId, assistantId));
export const missing = () => new NotFoundException('This reminder no longer exists.');
const stale = () => new ConflictException('This reminder has already run or changed. Check Routines.');
const match = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();
const sensitive = (row: Pick<Reminder, 'name' | 'message'>) => looksLikeSecret(`${row.name ?? ''} ${row.message}`);
const requireFuture = (input: Pick<Reminder, 'date' | 'time'>, now: string) => {
  if (`${input.date} ${input.time}` <= now) throw new BadRequestException('Choose a date and time in the future.');
};

// Keep a small, non-sensitive receipt, not the model's input. The receipt id never goes to the model.
function reported(change: typeof routineChanges.$inferSelect, assistantId: string): ToolOutcome {
  const summary = change.undone ? 'Reminder change undone.' : change.summary;
  return {
    status: 'done',
    summary,
    output: { id: change.routineId, result: summary },
    reminder: {
      id: change.routineId,
      assistantId,
      ...(change.occurrenceId && { receiptId: change.id }),
      ...(change.undone && { undone: true }),
    },
  };
}

@Injectable()
export class RoutinesService {
  constructor(@Inject(DB) private readonly db: Db) {}

  private async clock(db: Pick<Db, 'select'>, { userId, assistantId }: RoutineOwner) {
    const zone = sql<string>`coalesce(${spaces.timeZone}, ${user.timeZone}, ${serverSettings.timeZone})`;
    const [row] = await db
      .select({ timeZone: zone })
      .from(assistants)
      .innerJoin(spaces, eq(spaces.id, assistants.spaceId))
      .innerJoin(user, eq(user.id, assistants.userId))
      .innerJoin(serverSettings, eq(serverSettings.id, 1))
      .where(and(eq(assistants.id, assistantId), eq(assistants.userId, userId)));
    if (!row) throw new NotFoundException('This assistant no longer exists.');
    return { timeZone: row.timeZone, now: localMinute(new Date(), row.timeZone) };
  }

  async list(owner: RoutineOwner): Promise<RoutinesView> {
    const { timeZone } = await this.clock(this.db, owner);
    const rows = await this.db
      .select(fields)
      .from(routines)
      .where(mine(owner))
      .orderBy(routines.date, routines.time, routines.id);
    return { timeZone, routines: rows };
  }

  // Serialize duplicate checks and the last slot with all other writes for this assistant.
  private async lock(tx: Tx, owner: RoutineOwner) {
    const [assistant] = await tx
      .select({ id: assistants.id })
      .from(assistants)
      .where(and(eq(assistants.userId, owner.userId), eq(assistants.id, owner.assistantId)))
      .for('update');
    if (!assistant) throw new NotFoundException('This assistant no longer exists.');
  }

  private async find(tx: Tx, owner: RoutineOwner, id: string) {
    const [row] = await tx
      .select(fields)
      .from(routines)
      .where(and(mine(owner), eq(routines.id, id)))
      .for('update');
    if (!row) throw missing();
    return row;
  }

  async write(owner: RoutineOwner, id: string | null, change: Changes): Promise<Reminder> {
    return this.db.transaction(async (tx) => {
      await this.lock(tx, owner);
      const before = id ? await this.find(tx, owner, id) : null;
      const { now } = await this.clock(tx, owner);
      return this.apply(tx, owner, before, change, now, randomUUID());
    });
  }

  private async apply(
    tx: Tx,
    owner: RoutineOwner,
    row: Reminder | null,
    change: Changes,
    now: string,
    occurrenceId: string,
  ): Promise<Reminder> {
    if (!row) {
      if ('enabled' in change) throw missing();
      requireFuture(change, now);
      const [total] = await tx.select({ n: count() }).from(routines).where(mine(owner));
      if (total && total.n >= ROUTINE_LIMIT)
        throw new BadRequestException('Delete a reminder to make room for another.');
      const [added] = await tx
        .insert(routines)
        .values({ ...change, userId: owner.userId, assistantId: owner.assistantId, occurrenceId })
        .returning(fields);
      if (!added) throw missing();
      return added;
    }
    const moved = 'date' in change && (change.date !== row.date || change.time !== row.time);
    if ('enabled' in change) {
      if (row.done && change.enabled)
        throw new BadRequestException('Edit the date or time to set this reminder again.');
      if (change.enabled) requireFuture(row, now);
    } else if (moved) requireFuture(change, now);
    const [saved] = await tx
      .update(routines)
      .set({ ...change, occurrenceId, ...(moved && row.done && { done: false, enabled: true }) })
      .where(and(mine(owner), eq(routines.id, row.id)))
      .returning(fields);
    if (!saved) throw missing();
    return saved;
  }

  async remove(owner: RoutineOwner, id: string) {
    await this.db.transaction(async (tx) => {
      await this.lock(tx, owner);
      await this.erase(tx, owner, id);
    });
  }

  private async erase(tx: Tx, owner: RoutineOwner, id: string) {
    const [deleted] = await tx
      .delete(routines)
      .where(and(mine(owner), eq(routines.id, id)))
      .returning({ id: routines.id });
    if (!deleted) throw missing();
    await tx.update(routineChanges).set({ before: null }).where(eq(routineChanges.routineId, id));
  }

  async fromChat(call: ChatWrite, input: RoutineCommand): Promise<ToolOutcome> {
    if (input.action === 'list') {
      const { timeZone, routines: rows } = await this.list(call);
      const offset = input.offset ?? 0;
      const visible = rows.filter((row) => !sensitive(row)).slice(offset);
      const reminders = [];
      let budget = Math.min(3200, call.listBudget?.() ?? 3200);
      for (const row of visible) {
        const preview = (row.name?.length ?? 0) > 100 || row.message.length > 300;
        const item = {
          ...row,
          name: row.name?.slice(0, 100),
          message: row.message.slice(0, 300),
          ...(preview && { preview }),
        };
        budget -= Buffer.byteLength(JSON.stringify(item)) + 1;
        if (budget < 0 && reminders.length) break;
        reminders.push(item);
      }
      return {
        status: 'done',
        summary: 'Checked reminders',
        output: {
          timeZone,
          reminders,
          ...(reminders.length < visible.length && { nextOffset: offset + reminders.length }),
        },
      };
    }
    return this.db.transaction(async (tx) => {
      await this.lock(tx, call);
      const key = { replyId: call.replyId, workflowId: call.workflowId, step: call.step, callId: call.callId };
      const [prior] = await tx
        .select()
        .from(routineChanges)
        .where(
          and(
            eq(routineChanges.replyId, key.replyId),
            eq(routineChanges.workflowId, key.workflowId),
            eq(routineChanges.step, key.step),
            eq(routineChanges.callId, key.callId),
          ),
        );
      if (prior) return reported(prior, call.assistantId);
      const { now, timeZone } = await this.clock(tx, call);
      let before: Reminder | null = input.id ? await this.find(tx, call, input.id) : null;
      const occurrenceId = randomUUID();
      let summary: string;
      let saved: Reminder;
      call.signal.throwIfAborted();
      if (input.action === 'save') {
        const stamp = input.minutes
          ? localMinute(new Date(call.sentAt.getTime() + input.minutes * 60000), timeZone)
          : null;
        if (stamp && (input.date || input.time))
          throw new BadRequestException('Choose either a date and time or a delay.');
        const draft = parseBody(ReminderInputSchema, {
          name: input.name,
          message: input.message ?? before?.message,
          date: stamp?.slice(0, 10) ?? input.date ?? before?.date,
          time: stamp?.slice(11) ?? input.time ?? before?.time,
        });
        if (!input.id) {
          const rows = await tx.select(fields).from(routines).where(mine(call)).for('update');
          const matches = rows.filter(
            (row) =>
              !row.done &&
              (draft.name && row.name
                ? match(row.name) === match(draft.name)
                : match(row.message) === match(draft.message)),
          );
          if (matches.length > 1)
            throw new BadRequestException('Several reminders match. Ask which one and use its ID.');
          before = matches[0] ?? null;
        }
        if (before && input.name === undefined) draft.name = before.name;
        if (sensitive(draft)) throw new BadRequestException('Keep passwords and codes out of reminders.');
        if (
          before &&
          before.date === draft.date &&
          before.time === draft.time &&
          before.name === draft.name &&
          before.message === draft.message
        ) {
          const same = `Reminder already ${before.enabled ? 'set' : 'paused'} for ${draft.date} ${draft.time} (${timeZone})`;
          return { status: 'done' as const, summary: same, output: { id: before.id, result: same } };
        }
        saved = await this.apply(tx, call, before, draft, now, occurrenceId);
        summary = `Reminder ${saved.enabled ? 'set' : 'paused'} for ${saved.date} ${saved.time} (${timeZone})`;
      } else {
        if (!before) throw new BadRequestException('List reminders first and provide the reminder ID.');
        if (input.action === 'delete') {
          await this.erase(tx, call, before.id);
          saved = before;
          summary = 'Deleted reminder';
        } else {
          const enabled = input.action === 'resume';
          if (before.enabled === enabled) {
            const same = `Reminder already ${before.done ? 'finished' : enabled ? 'on' : 'paused'}`;
            return { status: 'done' as const, summary: same, output: { id: before.id, result: same } };
          }
          saved = await this.apply(tx, call, before, { enabled }, now, occurrenceId);
          summary = saved.enabled
            ? `Resumed reminder for ${saved.date} ${saved.time} (${timeZone})`
            : 'Paused reminder';
        }
      }
      call.signal.throwIfAborted();
      const deleted = input.action === 'delete';
      const [receipt] = await tx
        .insert(routineChanges)
        .values({
          ...key,
          routineId: saved.id,
          occurrenceId: deleted ? null : occurrenceId,
          before: deleted ? null : before,
          summary,
        })
        .returning();
      if (!receipt) throw missing();
      return reported(receipt, call.assistantId);
    });
  }

  async undo(owner: RoutineOwner, receiptId: string) {
    return this.db.transaction(async (tx) => {
      await this.lock(tx, owner);
      const [found] = await tx
        .select({ change: routineChanges })
        .from(routineChanges)
        .innerJoin(messages, eq(messages.id, routineChanges.replyId))
        .innerJoin(chats, eq(chats.id, messages.chatId))
        .where(
          and(
            eq(routineChanges.id, receiptId),
            eq(chats.userId, owner.userId),
            eq(chats.assistantId, owner.assistantId),
          ),
        );
      if (!found) throw missing();
      const { change } = found;
      if (!change.occurrenceId || change.undone) throw stale();
      const target = and(
        mine(owner),
        eq(routines.id, change.routineId),
        eq(routines.occurrenceId, change.occurrenceId),
        eq(routines.done, false),
      );
      const [current] = await tx.select(fields).from(routines).where(target).for('update');
      if (!current) throw stale();
      if (!change.before) await this.erase(tx, owner, current.id);
      else {
        const { id: _, ...previous } = change.before;
        if (previous.enabled) requireFuture(previous, (await this.clock(tx, owner)).now);
        await tx
          .update(routines)
          .set({ ...previous, occurrenceId: randomUUID() })
          .where(target);
      }
      await tx.update(routineChanges).set({ undone: true, before: null }).where(eq(routineChanges.id, receiptId));
    });
  }

  // A replay or a late checkpoint can only carry the original receipt. Resolve Undo from the durable record.
  async undone(userId: string, assistantId: string, tools: ToolCall[]) {
    const ids = tools.flatMap((t) => (t.reminder?.receiptId ? [t.reminder.receiptId] : []));
    if (!ids.length) return new Set<string>();
    const rows = await this.db
      .select({ id: routineChanges.id })
      .from(routineChanges)
      .innerJoin(messages, eq(messages.id, routineChanges.replyId))
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(
        and(
          eq(chats.userId, userId),
          eq(chats.assistantId, assistantId),
          inArray(routineChanges.id, ids),
          eq(routineChanges.undone, true),
        ),
      );
    return new Set(rows.map((row) => row.id));
  }
}
