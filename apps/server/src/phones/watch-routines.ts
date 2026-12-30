import { defaultKite, type WatchChoice, type WatchHome, type WatchRoutine, type WatchRun } from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { assistants, routines, user } from '../db/schema';
import { ConflictException } from '../errors';
import { missing } from '../routines/routines.service';
import { ManualRuns } from '../routines/run';
import { DB } from '../tokens';

// Manual-only work has no trigger to enable. Keep it available when filtering out paused triggers.
const manual = and(
  eq(routines.kind, 'work'),
  isNull(routines.date),
  eq(routines.webhook, false),
  isNull(routines.nextCheckAt),
  isNull(routines.placeEvent),
);
const active = and(eq(assistants.routinesPaused, false), or(eq(routines.enabled, true), manual));
const owned = (userId: string) =>
  and(eq(routines.userId, userId), eq(assistants.userId, userId), eq(routines.done, false));

@Injectable()
export class WatchRoutines {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ManualRuns) private readonly runs: ManualRuns,
  ) {}

  private async choices(userId: string) {
    const [saved] = await this.db.select({ buttons: user.watchButtons }).from(user).where(eq(user.id, userId));
    return saved?.buttons ?? [];
  }

  private list(userId: string, choices?: WatchChoice[]) {
    const name = sql<string>`coalesce(${routines.name}, ${routines.message})`;
    const ids = choices?.map((button) => button.id);
    return this.db
      .select({ id: routines.id, name, assistant: assistants.name, assistantId: assistants.id, kite: assistants.kite })
      .from(routines)
      .innerJoin(assistants, eq(assistants.id, routines.assistantId))
      .where(and(owned(userId), active, ids && inArray(routines.id, ids)))
      .orderBy(assistants.name, name, routines.id);
  }

  async settings(userId: string): Promise<{ buttons: WatchChoice[]; routines: WatchRoutine[] }> {
    const [buttons, rows] = await Promise.all([this.choices(userId), this.list(userId)]);
    const routines = rows.map(({ id, name, assistant }) => ({ id, name, assistant }));
    const ids = new Set(routines.map((row) => row.id));
    return { buttons: buttons.filter((button) => ids.has(button.id)), routines };
  }

  async save(userId: string, buttons: WatchChoice[]): Promise<void> {
    // The chooser hides paused routines. Editing another button must not remove them.
    const saved = await this.choices(userId);
    const ids = [...saved, ...buttons].map((button) => button.id);
    const rows = await this.db
      .select({ id: routines.id, active: sql<boolean>`${active}` })
      .from(routines)
      .innerJoin(assistants, eq(assistants.id, routines.assistantId))
      .where(and(owned(userId), inArray(routines.id, ids)));
    const status = new Map(rows.map((row) => [row.id, row.active]));
    if (buttons.some((button) => !status.get(button.id))) throw missing();
    const next = [...buttons];
    saved.forEach((button, index) => {
      if (status.get(button.id) === false) next.splice(index, 0, button);
    });
    await this.db.update(user).set({ watchButtons: next }).where(eq(user.id, userId));
  }

  async buttons(userId: string): Promise<WatchHome['buttons']> {
    const choices = await this.choices(userId);
    if (!choices.length) return [];
    const rows = await this.list(userId, choices);
    const byId = new Map(rows.map((row) => [row.id, row]));
    return choices.flatMap(({ id, confirm }) => {
      const row = byId.get(id);
      if (!row) return [];
      const { name, assistant, assistantId, kite } = row;
      return [{ id, name, assistant, confirm, kite: kite ?? defaultKite(assistantId) }];
    });
  }

  async run(userId: string, { id, requestId, confirmed }: WatchRun): Promise<{ id: string; status: string }> {
    const [owner] = await this.db
      .select({ assistantId: routines.assistantId })
      .from(routines)
      .where(and(eq(routines.userId, userId), eq(routines.id, id)));
    if (!owner) throw missing();
    return this.runs.start({ userId, assistantId: owner.assistantId }, id, {
      requestId,
      async check(tx) {
        // Run now holds the routine lock. Keep the phone's selection stable until that same transaction commits.
        const [saved] = await tx
          .select({ buttons: user.watchButtons })
          .from(routines)
          .innerJoin(assistants, eq(assistants.id, routines.assistantId))
          .innerJoin(user, eq(user.id, routines.userId))
          .where(and(owned(userId), active, eq(routines.id, id)))
          .for('share', { of: user });
        const button = saved?.buttons.find((choice) => choice.id === id);
        if (!button) throw missing();
        if (button.confirm && !confirmed) throw new ConflictException('routines.stale');
      },
    });
  }
}
