import type { PlaceRoutine, PlaceRoutineInputSchema } from '@app/contracts';
import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Db } from '../db';
import { groupMembers, groups, places, routineRuns, routines } from '../db/schema';
import { BadRequestException, NotFoundException } from '../errors';
import { looksLikeSecret } from '../memory/secret-like';
import { askingRuns } from './asks';
import { writesThere } from './delivery';

type Owner = { userId: string; assistantId: string };
type Tx = Pick<Db, 'select'>;
type Row = typeof routines.$inferSelect;
export type PlaceDraft = z.output<typeof PlaceRoutineInputSchema>;

// The assistant's routines that start at a saved place, by the place's name.
export async function atPlaces(db: Tx, owner: Owner, id?: string): Promise<PlaceRoutine[]> {
  const rows = await db
    .select({
      routine: routines,
      placeName: places.name,
      runId: routineRuns.id,
      group: { id: groups.id, name: groups.name },
    })
    .from(routines)
    .leftJoin(groupMembers, writesThere)
    .leftJoin(groups, eq(groups.id, groupMembers.groupId))
    .leftJoin(places, eq(places.id, routines.placeId))
    .leftJoin(routineRuns, and(eq(routineRuns.routineId, routines.id), eq(routineRuns.status, 'running')))
    .where(
      and(
        eq(routines.userId, owner.userId),
        eq(routines.assistantId, owner.assistantId),
        isNotNull(routines.placeEvent),
        id ? eq(routines.id, id) : undefined,
      ),
    )
    .orderBy(sql`lower(${places.name})`, asc(routines.id));
  const asking = await askingRuns(
    db,
    rows.flatMap(({ runId }) => (runId ? [runId] : [])),
  );
  return rows.map(({ routine: row, placeName, runId, group }) => ({
    id: row.id,
    kind: row.kind,
    ...(group && { group }),
    name: row.name,
    message: row.message,
    place: row.placeId && placeName !== null ? { id: row.placeId, name: placeName } : null,
    event: row.placeEvent ?? 'arrive',
    once: row.placeOnce,
    onlyWhenNeeded: row.onlyWhenNeeded,
    enabled: row.enabled,
    done: row.done,
    running: runId,
    ...(runId && asking.has(runId) && { asks: true as const }),
    failure: row.causes[0] ?? null,
    autoPaused: row.autoPaused,
  }));
}

// What a write to one changes. `row`: the routine as it is, or null for a new one.
export async function placeValues(
  tx: Tx,
  { userId }: Owner,
  row: Row | null,
  change: PlaceDraft | { enabled: boolean },
): Promise<Partial<typeof routines.$inferInsert>> {
  const restarted = { enabled: true, done: false, failures: 0, causes: [], autoPaused: false };
  if ('enabled' in change) {
    if (!change.enabled) return { enabled: false };
    if (!row || row.done || !row.placeId) throw new BadRequestException('routines.placeAgain');
    return row.enabled ? {} : restarted;
  }
  if (looksLikeSecret(`${change.name ?? ''} ${change.message}`))
    throw new BadRequestException('routines.secretInRoutine');
  const [place] = await tx
    .select({ id: places.id })
    .from(places)
    .where(and(eq(places.id, change.placeId), eq(places.userId, userId)));
  if (!place) throw new NotFoundException('routines.placeGone');
  const moved = row?.placeId !== change.placeId || row.placeEvent !== change.event;
  return {
    name: change.name,
    message: change.message,
    placeId: change.placeId,
    placeEvent: change.event,
    placeOnce: change.once,
    onlyWhenNeeded: change.kind === 'work' && change.onlyWhenNeeded,
    // Another place or event is another start: nothing of the last one counts for it.
    ...(moved && { placeFiredAt: null }),
    // One that the person paused stays paused.
    ...((!row || row.done || row.autoPaused) && restarted),
  };
}

export const placeWords = ({ place, event, once }: Pick<PlaceRoutine, 'place' | 'event' | 'once'>) =>
  `${event === 'arrive' ? 'on arrival at' : 'on leaving'} ${place ? `“${place.name}”` : 'a deleted place'}, ${once ? 'once' : 'every time'}`;
