import { randomUUID } from 'node:crypto';
import {
  type AssistantWork,
  type LocalMinute,
  type Reminder,
  type ReminderDraft,
  ReminderInputSchema,
  type Repeat,
  RepeatSchema,
  ROUTINE_LIMIT,
  type RoutinePreview,
  RoutinePreviewSchema,
  type RoutineSchedule,
  type RoutinesView,
  routineOrder,
  type ToolCall,
  type WorkDraft,
} from '@app/contracts';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, count, eq, inArray, sql } from 'drizzle-orm';
import type { ToolOutcome } from '../chat/tools';
import type { Db } from '../db';
import {
  assistants,
  chats,
  messages,
  routineChanges,
  routineRuns,
  routines,
  serverSettings,
  spaces,
  user,
} from '../db/schema';
import { parseBody } from '../http';
import { looksLikeSecret } from '../memory/secret-like';
import { DB } from '../tokens';
import { dueInstant, localMinute } from './clock';
import { intervalStart, pattern, schedule } from './schedule';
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
type Changes = ReminderDraft | { enabled: boolean };
type Clock = { timeZone: string; now: Date };
const fields = {
  id: routines.id,
  name: routines.name,
  message: routines.message,
  // Only scheduled rows have a date and time.
  date: sql<string>`${routines.date}`,
  time: sql<string>`${routines.time}`,
  start: routines.start,
  repeat: routines.repeat,
  occurrenceId: routines.occurrenceId,
  enabled: routines.enabled,
  done: routines.done,
};
export const mine = ({ userId, assistantId }: RoutineOwner) =>
  and(eq(routines.userId, userId), eq(routines.assistantId, assistantId));
const remindersOf = (owner: RoutineOwner) => and(mine(owner), eq(routines.kind, 'reminder'));
export const missing = () => new NotFoundException('This routine no longer exists.');
const stale = () => new ConflictException('This routine has already run or changed. Check Routines.');
const match = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();
const sensitive = (row: Pick<Reminder, 'name' | 'message'>) => looksLikeSecret(`${row.name ?? ''} ${row.message}`);

function upcoming(start: LocalMinute, repeat: Repeat, { timeZone, now }: Clock) {
  return schedule(start, repeat, timeZone, now).next.map((slot) => slot.at.toISOString());
}

// If the space moved west, a minute already delivered can look like it is still ahead. Never go
// backwards from the stored next minute for the same pattern, even on resume.
function fromPending(row: LocalMinute, clock: Clock): Clock {
  const earliest = dueInstant(row.date, row.time, clock.timeZone).getTime() - 1;
  return { ...clock, now: new Date(Math.max(earliest, clock.now.getTime())) };
}

function view<T extends RoutineSchedule>(row: T, clock: Clock): T & { next?: string[] } {
  return row.start && row.repeat ? { ...row, next: upcoming(row.start, row.repeat, fromPending(row, clock)) } : row;
}

function nextTime(start: LocalMinute, repeat: Repeat | null | undefined, { timeZone, now }: Clock) {
  if (!repeat) {
    if (dueInstant(start.date, start.time, timeZone) <= now)
      throw new BadRequestException('Choose a date and time in the future.');
    return { date: start.date, time: start.time };
  }
  const [next] = schedule(start, repeat, timeZone, now).next;
  if (!next) throw new BadRequestException('Choose another start time.');
  return { date: next.date, time: next.time };
}

// JSONB can reorder keys. Weekdays are sorted before storing, so their selection order doesn't count as an edit.
const ruleKey = (r?: Repeat | null) => (r ? JSON.stringify(r, Object.keys(r).sort()) : null);
function sameSchedule(row: RoutineSchedule, start: LocalMinute, repeat?: Repeat | null) {
  const previous = row.start ?? row;
  return previous.date === start.date && previous.time === start.time && ruleKey(row.repeat) === ruleKey(repeat);
}

function definition(row: RoutineSchedule | null, draft: ReminderDraft, clock: Clock) {
  const repeat = draft.repeat === undefined ? (row?.repeat ?? null) : draft.repeat;
  if (repeat && 'days' in repeat) repeat.days?.sort((a, b) => a - b);
  const start = { date: draft.date, time: draft.time };
  const same = row && sameSchedule(row, start, repeat);
  if (!same && draft.version && draft.version !== row?.occurrenceId) throw stale();
  if (repeat) parseBody(RoutinePreviewSchema, { ...start, repeat });
  const when = same && row ? { date: row.date, time: row.time } : nextTime(start, repeat, clock);
  if (
    !same &&
    repeat &&
    draft.expectedNext &&
    Date.parse(draft.expectedNext) !== dueInstant(when.date, when.time, clock.timeZone).getTime()
  )
    throw new ConflictException('The next time changed. Check the new dates and save again.');
  return {
    ...when,
    repeat,
    start: repeat ? start : null,
    message: draft.message,
    name: draft.name,
    ...(!same && row?.done && { done: false, enabled: true }),
  };
}

function timing(row: typeof routines.$inferSelect): RoutineSchedule | null {
  const { date, time, start, repeat, enabled, done, occurrenceId } = row;
  return date && time ? { date, time, start, repeat, enabled, done, occurrenceId } : null;
}

function switched(row: RoutineSchedule, enabled: boolean, clock: Clock) {
  if (row.done && enabled) throw new BadRequestException('Edit the date or time to set this routine again.');
  return {
    enabled,
    ...(enabled && nextTime(row.start ?? row, row.repeat, row.repeat ? fromPending(row, clock) : clock)),
  };
}

function whenSaved(row: Reminder, clock: Clock) {
  if (!row.repeat || !row.start) return `${row.date} ${row.time} (${clock.timeZone})`;
  const dates = upcoming(row.start, row.repeat, fromPending(row, clock)).map((at) =>
    localMinute(new Date(at), clock.timeZone),
  );
  return `${pattern(row.repeat, row.start.time)}. ${row.enabled ? 'Next' : 'If resumed'}: ${dates.join(', ')} (${clock.timeZone})`;
}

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

  async clock(db: Pick<Db, 'select'>, { userId, assistantId }: RoutineOwner) {
    const zone = sql<string>`coalesce(${spaces.timeZone}, ${user.timeZone}, ${serverSettings.timeZone})`;
    const [row] = await db
      .select({ timeZone: zone })
      .from(assistants)
      .innerJoin(spaces, eq(spaces.id, assistants.spaceId))
      .innerJoin(user, eq(user.id, assistants.userId))
      .innerJoin(serverSettings, eq(serverSettings.id, 1))
      .where(and(eq(assistants.id, assistantId), eq(assistants.userId, userId)));
    if (!row) throw new NotFoundException('This assistant no longer exists.');
    return { timeZone: row.timeZone, now: new Date() };
  }

  async preview(
    owner: RoutineOwner,
    input: LocalMinute & { repeat?: Repeat | null; version?: string },
  ): Promise<RoutinePreview> {
    const clock = await this.clock(this.db, owner);
    if (input.version && input.repeat) {
      const [row] = await this.db
        .select(fields)
        .from(routines)
        .where(and(mine(owner), eq(routines.occurrenceId, input.version)));
      if (row?.date && row.time && sameSchedule(row, input, input.repeat))
        return { timeZone: clock.timeZone, next: upcoming(input, input.repeat, fromPending(row, clock)) };
    }
    const next = input.repeat
      ? upcoming(input, input.repeat, clock)
      : [dueInstant(input.date, input.time, clock.timeZone).toISOString()];
    return { timeZone: clock.timeZone, next };
  }

  async list(owner: RoutineOwner): Promise<RoutinesView> {
    const clock = await this.clock(this.db, owner);
    const reminders = await this.reminders(owner, clock);
    const tasks = await this.tasks(this.db, owner, clock);
    return { timeZone: clock.timeZone, routines: [...reminders.routines, ...tasks].sort(routineOrder) };
  }

  private async tasks(
    db: Pick<Db, 'select'>,
    owner: RoutineOwner,
    clock: Clock,
    id?: string,
  ): Promise<AssistantWork[]> {
    const tasks = await db
      .select({
        task: routines,
        running: sql<
          string | null
        >`(select id from ${routineRuns} active where active.routine_id=${routines.id} and active.status='running')`,
        lastStatus: routineRuns.status,
      })
      .from(routines)
      .leftJoin(
        routineRuns,
        eq(
          routineRuns.id,
          sql`(select id from ${routineRuns} latest where latest.routine_id=${routines.id} order by latest.fired_at desc limit 1)`,
        ),
      )
      .where(and(mine(owner), eq(routines.kind, 'work'), id ? eq(routines.id, id) : undefined));
    return tasks.map(({ task, running, lastStatus }) => {
      const { id, name, message, onlyWhenNeeded, occurrenceId } = task;
      const when = timing(task);
      return {
        id,
        name,
        message,
        onlyWhenNeeded,
        occurrenceId,
        kind: 'work',
        running,
        lastStatus,
        schedule: when ? view(when, clock) : null,
      };
    });
  }

  private async reminders(owner: RoutineOwner, clock: Clock) {
    const rows = await this.db
      .select(fields)
      .from(routines)
      .where(remindersOf(owner))
      .orderBy(routines.date, routines.time, routines.id);
    return { timeZone: clock.timeZone, routines: rows.map((row) => view(row, clock)) };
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
      .where(and(remindersOf(owner), eq(routines.id, id)))
      .for('update');
    if (!row) throw missing();
    return row;
  }

  private async room(tx: Tx, owner: RoutineOwner) {
    const [total] = await tx.select({ n: count() }).from(routines).where(mine(owner));
    if (total && total.n >= ROUTINE_LIMIT) throw new BadRequestException('Delete a routine to make room for another.');
  }

  // Run now takes the same row lock before creating a running row. A saved instruction cannot change
  // while it is being used, including during recovery after a restart.
  private async idle(tx: Tx, owner: RoutineOwner, id: string) {
    const [item] = await tx
      .select()
      .from(routines)
      .where(and(mine(owner), eq(routines.id, id)))
      .for('update');
    if (!item) throw missing();
    const [active] = await tx
      .select({ id: routineRuns.id })
      .from(routineRuns)
      .where(and(eq(routineRuns.routineId, id), eq(routineRuns.status, 'running')));
    if (active) throw new ConflictException('Stop this run before changing the routine.');
    return item;
  }

  private async work(
    tx: Tx,
    owner: RoutineOwner,
    row: typeof routines.$inferSelect | null,
    draft: WorkDraft | { enabled: boolean },
    clock: Clock,
  ): Promise<AssistantWork> {
    if (row && row.kind !== 'work') throw missing();
    const prior = row && timing(row);
    let values: Partial<typeof routines.$inferInsert>;
    if ('enabled' in draft) {
      if (!prior) throw missing();
      values = prior.enabled === draft.enabled ? {} : switched(prior, draft.enabled, clock);
    } else {
      if (draft.version && draft.version !== row?.occurrenceId) throw stale();
      const { name, message, schedule, onlyWhenNeeded } = draft;
      values = { name, message, onlyWhenNeeded };
      if (schedule) {
        const next = definition(prior, { ...schedule, name, message }, clock);
        values = { ...values, ...next, ...(!prior && { enabled: true, done: false }) };
      } else if (schedule === null || !row) {
        values = { ...values, date: null, time: null, repeat: null, start: null, enabled: false, done: false };
      }
    }
    let id = row?.id;
    if (row) {
      if (Object.keys(values).length)
        await tx
          .update(routines)
          .set({ ...values, occurrenceId: randomUUID() })
          .where(and(mine(owner), eq(routines.id, row.id)));
    } else {
      if ('enabled' in draft) throw missing();
      await this.room(tx, owner);
      id = randomUUID();
      await tx.insert(routines).values({ ...owner, id, kind: 'work', message: draft.message, ...values });
    }
    const [task] = await this.tasks(tx, owner, clock, id);
    if (!task) throw missing();
    return task;
  }

  async write(owner: RoutineOwner, id: string | null, change: Changes | WorkDraft): Promise<Reminder | AssistantWork> {
    return this.db.transaction(async (tx) => {
      await this.lock(tx, owner);
      const clock = await this.clock(tx, owner);
      if ('kind' in change && change.kind === 'work')
        return this.work(tx, owner, id ? await this.idle(tx, owner, id) : null, change, clock);
      if (id && 'enabled' in change) {
        const item = await this.idle(tx, owner, id);
        if (item.kind === 'work') return this.work(tx, owner, item, change, clock);
      }
      const before = id ? await this.find(tx, owner, id) : null;
      return view(await this.apply(tx, owner, before, change, clock, randomUUID()), clock);
    });
  }

  private async apply(
    tx: Tx,
    owner: RoutineOwner,
    row: Reminder | null,
    change: Changes,
    clock: Clock,
    occurrenceId: string,
  ): Promise<Reminder> {
    if (!row) {
      if ('enabled' in change) throw missing();
      const draft = definition(null, change, clock);
      await this.room(tx, owner);
      const [added] = await tx
        .insert(routines)
        .values({ ...draft, userId: owner.userId, assistantId: owner.assistantId, occurrenceId })
        .returning(fields);
      if (!added) throw missing();
      return added;
    }
    let values: Partial<typeof routines.$inferInsert>;
    if ('enabled' in change) {
      if (row.enabled === change.enabled) return row;
      values = switched(row, change.enabled, clock);
    } else {
      const draft = definition(row, change, clock);
      if (
        row.name === draft.name &&
        row.message === draft.message &&
        row.date === draft.date &&
        row.time === draft.time &&
        row.start?.date === draft.start?.date &&
        row.start?.time === draft.start?.time &&
        ruleKey(row.repeat) === ruleKey(draft.repeat)
      )
        return row;
      values = draft;
    }
    const [saved] = await tx
      .update(routines)
      .set({ ...values, occurrenceId })
      .where(and(mine(owner), eq(routines.id, row.id)))
      .returning(fields);
    if (!saved) throw missing();
    return saved;
  }

  async remove(owner: RoutineOwner, id: string) {
    await this.db.transaction(async (tx) => {
      await this.lock(tx, owner);
      await this.idle(tx, owner, id);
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
      const { timeZone, routines: rows } = await this.reminders(call, await this.clock(this.db, call));
      const offset = input.offset ?? 0;
      const visible = rows.filter((row) => !sensitive(row)).slice(offset);
      const reminders = [];
      let budget = Math.min(3200, call.listBudget?.() ?? 3200);
      for (const { occurrenceId: _, ...row } of visible) {
        const preview = (row.name?.length ?? 0) > 100 || row.message.length > 300;
        const item = {
          ...row,
          name: row.name?.slice(0, 100),
          message: row.message.slice(0, 300),
          ...(row.repeat &&
            row.start && {
              schedule: pattern(row.repeat, row.start.time),
              next: row.next?.map((at) => localMinute(new Date(at), timeZone)),
            }),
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
      const clock = await this.clock(tx, call);
      const { timeZone } = clock;
      let before: Reminder | null = input.id ? await this.find(tx, call, input.id) : null;
      const occurrenceId = randomUUID();
      let summary: string;
      let saved: Reminder;
      call.signal.throwIfAborted();
      if (input.action === 'save') {
        if (!input.id) {
          const rows = await tx.select(fields).from(routines).where(remindersOf(call)).for('update');
          const matches = rows.filter(
            (row) =>
              !row.done &&
              (input.name && row.name
                ? match(row.name) === match(input.name)
                : input.message && match(row.message) === match(input.message)),
          );
          if (matches.length > 1)
            throw new BadRequestException('Several reminders match. Ask which one and use its ID.');
          before = matches[0] ?? null;
        }
        const repeat =
          input.repeat === undefined ? (before?.repeat ?? null) : parseBody(RepeatSchema.nullable(), input.repeat);
        const previous = repeat ? (before?.start ?? before) : before;
        if (repeat?.kind === 'interval' && repeat.until && !input.time && !previous)
          throw new BadRequestException('Ask what time the repeating window starts.');
        if (input.minutes && (input.date || input.time || repeat))
          throw new BadRequestException('Choose either a date and time, a repeat or a one-time delay.');
        const initial =
          repeat?.kind === 'interval' && !repeat.until && !previous && !input.time
            ? intervalStart(call.sentAt, repeat, timeZone)
            : previous;
        const stamp = localMinute(new Date(call.sentAt.getTime() + (input.minutes ?? 0) * 60000), timeZone);
        const draft = parseBody(ReminderInputSchema, {
          name: input.name ?? before?.name,
          message: input.message ?? before?.message,
          date: input.minutes
            ? stamp.slice(0, 10)
            : (input.date ?? initial?.date ?? (repeat ? stamp.slice(0, 10) : undefined)),
          time: input.minutes ? stamp.slice(11) : (input.time ?? initial?.time ?? (repeat ? '09:00' : undefined)),
          repeat,
        });
        if (sensitive(draft)) throw new BadRequestException('Keep passwords and codes out of reminders.');
        saved = await this.apply(tx, call, before, draft, clock, occurrenceId);
        const same = saved.occurrenceId !== occurrenceId;
        summary = `Reminder ${same ? 'already ' : ''}${saved.enabled ? 'set' : 'paused'}${saved.repeat ? ' · ' : ' for '}${whenSaved(saved, clock)}`;
        if (same) {
          return { status: 'done' as const, summary, output: { id: saved.id, result: summary } };
        }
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
          saved = await this.apply(tx, call, before, { enabled }, clock, occurrenceId);
          summary = saved.enabled ? `Resumed reminder · ${whenSaved(saved, clock)}` : 'Paused reminder';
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
        const clock = await this.clock(tx, owner);
        const when = previous.enabled
          ? nextTime(
              previous.start ?? previous,
              previous.repeat,
              previous.repeat ? fromPending(previous, clock) : clock,
            )
          : {};
        await tx
          .update(routines)
          .set({
            ...previous,
            ...when,
            start: previous.start ?? null,
            repeat: previous.repeat ?? null,
            occurrenceId: randomUUID(),
          })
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
