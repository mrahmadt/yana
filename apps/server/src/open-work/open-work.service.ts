import type { OpenWorkItem } from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { assistants, openWork, routineChanges, routines } from '../db/schema';
import { describeSecret } from '../files/secrets';
import { DB } from '../tokens';

// How many items may be open at once in one assistant's open work, how long a title and its notes may be, and how long
// a done item stays (it is deleted when the list is read or added to, with no timer).
export const OPEN_WORK_MAX = 20;
export const OPEN_WORK_TITLE_MAX = 120;
export const OPEN_WORK_NOTES_MAX = 400;
const DONE_KEPT_DAYS = 30;
// The smallest context window with which a reply keeps open work. Below it, a reply is as without open work: no guide,
// no tools, no list, so that a small model keeps its room for the conversation and its files.
export const OPEN_WORK_MIN_WINDOW = 32_000;

type Row = typeof openWork.$inferSelect;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

// The item's id as the model reads and gives it: the first eight characters of its uuid.
export const shortId = (id: string) => id.slice(0, 8);
// A title as the duplicate check compares it: whitespace collapsed, case folded.
const sameTitle = (title: string) => title.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
// An item that holds a secret: in its title, in its notes, or split between them, the title naming it ("Gate PIN",
// "Router password") and the notes beginning with its value: a lone word, or four or more digits.
const holdsSecret = (title: string, notes: string) => {
  if (describeSecret(title) || describeSecret(notes)) return true;
  const value = /^(?:\S+$|[\d\u0660-\u0669\u06f0-\u06f9]{4,})/u.exec(notes)?.[0];
  return value !== undefined && Boolean(describeSecret(`${title}: ${value}`));
};
// The id as the model gives it: exactly eight hexadecimal characters, or the same inside square brackets.
export const itemIdOf = (id: string) =>
  /^(?:\[([0-9a-f]{8})\]|([0-9a-f]{8}))$/i.exec(id.trim())?.slice(1).find(Boolean)?.toLowerCase();

export type AddResult = { error: 'secret' | 'full' } | { item: Row; change: 'added' | 'existing'; notesKept?: boolean };
export type UpdateResult =
  | { error: 'secret' | 'full' }
  | { error: 'unknown'; open: Row[] }
  | { error: 'shared'; items: Row[] }
  | { item: Row; change: 'done' | 'opened' | 'changed' | 'unchanged'; reminderDeleted?: boolean };

export const itemView = (row: Row): OpenWorkItem => ({
  id: row.id,
  title: row.title,
  notes: row.notes,
  status: row.status,
  createdAt: row.createdAt.toISOString(),
  doneAt: row.doneAt?.toISOString() ?? null,
});

// Every change of an assistant's open work, for the model's tools and for the page alike. Adding and opening again run
// under the assistant's row lock, so that the limit of open items holds when the model and the page change the list
// at once.
@Injectable()
export class OpenWorkService {
  constructor(@Inject(DB) private readonly db: Db) {}

  // The whole list: open items oldest first, then done items newest first.
  async list(assistantId: string): Promise<Row[]> {
    await this.forgetOldDone(this.db, assistantId);
    return this.db
      .select()
      .from(openWork)
      .where(eq(openWork.assistantId, assistantId))
      .orderBy(
        sql`case when ${openWork.status} = 'open' then 0 else 1 end`,
        sql`case when ${openWork.status} = 'open' then ${openWork.createdAt} end asc`,
        desc(openWork.doneAt),
      );
  }

  // The open items, oldest first: what goes with the person's newest message.
  async open(assistantId: string): Promise<Row[]> {
    await this.forgetOldDone(this.db, assistantId);
    return this.openIn(this.db, assistantId);
  }

  async add(assistantId: string, userId: string, input: { title: string; notes?: string }): Promise<AddResult> {
    const title = input.title.trim();
    const notes = (input.notes ?? '').trim();
    if (holdsSecret(title, notes)) return { error: 'secret' };
    return this.db.transaction(async (tx) => {
      await this.lock(tx, assistantId);
      await this.forgetOldDone(tx, assistantId);
      const open = await this.openIn(tx, assistantId);
      const same = open.find((row) => sameTitle(row.title) === sameTitle(title));
      if (same) return { item: same, change: 'existing' as const, ...(notes !== same.notes && { notesKept: true }) };
      if (open.length >= OPEN_WORK_MAX) return { error: 'full' as const };
      const [item] = await tx.insert(openWork).values({ assistantId, userId, title, notes }).returning();
      if (!item) throw new Error('The item was not saved');
      return { item, change: 'added' as const };
    });
  }

  // The model's change of an item that it names by the first eight characters of its id.
  async update(
    assistantId: string,
    id: string,
    input: { title?: string; notes?: string; status?: 'open' | 'done' },
  ): Promise<UpdateResult> {
    const title = input.title?.trim() || undefined;
    const notes = input.notes?.trim();
    // A secret in what is given is refused before the item is looked for.
    if (holdsSecret(title ?? '', notes ?? '')) return { error: 'secret' };
    const prefix = itemIdOf(id);
    return this.db.transaction(async (tx) => {
      await this.lock(tx, assistantId);
      const found = prefix
        ? await tx
            .select()
            .from(openWork)
            .where(and(eq(openWork.assistantId, assistantId), sql`${openWork.id}::text like ${`${prefix}%`}`))
            .for('update')
        : [];
      if (found.length > 1) return { error: 'shared' as const, items: found };
      const row = found[0];
      if (!row) return { error: 'unknown' as const, open: await this.openIn(tx, assistantId) };
      // The item as it would be after the change.
      if (holdsSecret(title ?? row.title, notes ?? row.notes)) return { error: 'secret' as const };
      return this.change(tx, row, { title, notes, status: input.status });
    });
  }

  // The page's tick: done, or open again.
  async setStatus(assistantId: string, itemId: string, status: 'open' | 'done'): Promise<UpdateResult | null> {
    return this.db.transaction(async (tx) => {
      await this.lock(tx, assistantId);
      const [row] = await tx
        .select()
        .from(openWork)
        .where(and(eq(openWork.assistantId, assistantId), eq(openWork.id, itemId)))
        .for('update');
      if (!row) return null;
      const result = await this.change(tx, row, { status });
      return 'error' in result && result.error === 'unknown' ? null : result;
    });
  }

  async remove(assistantId: string, itemId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await this.lock(tx, assistantId);
      await dropReminders(tx, assistantId, itemId);
      const deleted = await tx
        .delete(openWork)
        .where(and(eq(openWork.assistantId, assistantId), eq(openWork.id, itemId)))
        .returning({ id: openWork.id });
      return deleted.length > 0;
    });
  }

  async clearDone(assistantId: string): Promise<number> {
    const deleted = await this.db
      .delete(openWork)
      .where(and(eq(openWork.assistantId, assistantId), eq(openWork.status, 'done')))
      .returning({ id: openWork.id });
    return deleted.length;
  }

  private async change(
    tx: Tx,
    row: Row,
    input: { title?: string; notes?: string; status?: 'open' | 'done' },
  ): Promise<UpdateResult> {
    const opening = input.status === 'open' && row.status === 'done';
    const closing = input.status === 'done' && row.status === 'open';
    if (opening && (await this.openIn(tx, row.assistantId)).length >= OPEN_WORK_MAX) return { error: 'full' };
    const title = input.title !== undefined && input.title !== row.title ? input.title : undefined;
    const notes = input.notes !== undefined && input.notes !== row.notes ? input.notes : undefined;
    if (!opening && !closing && title === undefined && notes === undefined) return { item: row, change: 'unchanged' };
    const [item] = await tx
      .update(openWork)
      .set({
        ...(title !== undefined && { title }),
        ...(notes !== undefined && { notes }),
        ...(opening && { status: 'open' as const, doneAt: null }),
        ...(closing && { status: 'done' as const, doneAt: new Date() }),
        updatedAt: new Date(),
      })
      .where(eq(openWork.id, row.id))
      .returning();
    // Deleted meanwhile: as an item that is not there.
    if (!item) return { error: 'unknown', open: await this.openIn(tx, row.assistantId) };
    // A done item's reminder goes with it, and does not come back when the item is opened again.
    const reminderDeleted = closing && (await dropReminders(tx, item.assistantId, item.id));
    return {
      item,
      change: closing ? 'done' : opening ? 'opened' : 'changed',
      ...(reminderDeleted && { reminderDeleted }),
    };
  }

  // The open items, oldest first, read through the caller's connection or transaction, with nothing removed: as a sent
  // message's files are fitted, under the send's own transaction.
  openThrough(db: Pick<Db, 'select'>, assistantId: string): Promise<Row[]> {
    return this.openIn(db, assistantId);
  }

  // The reminders of the open items, by item: what each reply's list shows. Finished ones are left out.
  remindersThrough(db: Pick<Db, 'select'>, assistantId: string) {
    return db
      .select({
        item: openWork.id,
        date: routines.date,
        time: routines.time,
        start: routines.start,
        repeat: routines.repeat,
        enabled: routines.enabled,
      })
      .from(routines)
      .innerJoin(openWork, eq(openWork.id, routines.openWorkId))
      .where(
        and(
          eq(openWork.assistantId, assistantId),
          eq(openWork.status, 'open'),
          eq(routines.kind, 'reminder'),
          eq(routines.done, false),
          isNotNull(routines.date),
        ),
      );
  }

  private openIn(db: Pick<Db, 'select'>, assistantId: string): Promise<Row[]> {
    return db
      .select()
      .from(openWork)
      .where(and(eq(openWork.assistantId, assistantId), eq(openWork.status, 'open')))
      .orderBy(asc(openWork.createdAt));
  }

  private async lock(tx: Tx, assistantId: string): Promise<void> {
    await tx.select({ id: assistants.id }).from(assistants).where(eq(assistants.id, assistantId)).for('update');
  }

  private async forgetOldDone(db: Db | Tx, assistantId: string): Promise<void> {
    await db
      .delete(openWork)
      .where(
        and(
          eq(openWork.assistantId, assistantId),
          eq(openWork.status, 'done'),
          lt(openWork.doneAt, sql`now() - make_interval(days => ${DONE_KEPT_DAYS})`),
        ),
      );
  }
}

// Delete an item's reminders, and the copies of them that their chat receipts keep for Undo, as deleting a reminder
// does. Called under the assistant's lock, which saving a reminder takes too.
// True when there was one.
async function dropReminders(tx: Tx, assistantId: string, itemId: string): Promise<boolean> {
  const dropped = await tx
    .delete(routines)
    .where(and(eq(routines.assistantId, assistantId), eq(routines.openWorkId, itemId)))
    .returning({ id: routines.id });
  if (dropped.length)
    await tx
      .update(routineChanges)
      .set({ before: null })
      .where(
        inArray(
          routineChanges.routineId,
          dropped.map((row) => row.id),
        ),
      );
  return dropped.length > 0;
}
