import { randomUUID } from 'node:crypto';
import { PLACE_LATE_MINUTES, type PlaceEventReport, type PlaceEventResult } from '@app/contracts';
import { untranslated } from '@app/text';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { enqueueWork } from '../chat/durable';
import { ChatEvents } from '../chat/events';
import type { Db } from '../db';
import { assistants, routineEvents, routineRuns, routines } from '../db/schema';
import { BadRequestException } from '../errors';
import { deliver, trimHistory } from '../routines/delivery';
import { RoutinesService } from '../routines/routines.service';
import { runTransaction } from '../routines/run-transaction';
import { DB } from '../tokens';

const MINUTE = 60_000;
// The phone's clock may be a little ahead of the server's.
const AHEAD_MS = 2 * MINUTE;
// Another start of the same routine within this is the phone wavering at the edge of the circle.
const BOUNCE_MS = 10 * MINUTE;

// Routines started when the person's phone arrives at or leaves a saved place.
@Injectable()
export class PlaceTriggers {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ChatEvents) private readonly events: ChatEvents,
    @Inject(RoutinesService) private readonly routines: RoutinesService,
  ) {}

  // What the phone saw. Each enabled routine of the person on that place and event starts once: a report sent again
  // starts nothing, one that comes more than ten minutes late is skipped, and a start within ten minutes of the last
  // one is the phone wavering at the edge.
  async report(userId: string, report: PlaceEventReport): Promise<PlaceEventResult> {
    const observedAt = new Date(report.observedAt);
    const now = Date.now();
    if (observedAt.getTime() > now + AHEAD_MS)
      throw new BadRequestException(untranslated('The report is from the future.'));
    const late = now - observedAt.getTime() > PLACE_LATE_MINUTES * MINUTE;
    const result: PlaceEventResult = { started: 0, late: 0, repeated: 0 };
    const delivered = await runTransaction(this.db, async (tx, client) => {
      const rows = await tx
        .select({ routine: routines })
        .from(routines)
        .innerJoin(assistants, and(eq(assistants.id, routines.assistantId), eq(assistants.userId, routines.userId)))
        .where(
          and(
            eq(routines.userId, userId),
            eq(routines.placeId, report.placeId),
            eq(routines.placeEvent, report.event),
            eq(routines.enabled, true),
            eq(routines.done, false),
            eq(assistants.routinesPaused, false),
          ),
        )
        .orderBy(routines.id)
        .for('update', { of: routines });
      const messages = [];
      for (const { routine: row } of rows) {
        const [fresh] = await tx
          .insert(routineEvents)
          .values({
            routineId: row.id,
            deliveryId: report.eventId,
            source: 'place',
            event: report.event,
            claimed: true,
          })
          .onConflictDoNothing()
          .returning({ id: routineEvents.id });
        if (!fresh) {
          result.repeated++;
          continue;
        }
        const lastAt = row.placeFiredAt?.getTime();
        if (!late && lastAt !== undefined && Math.abs(observedAt.getTime() - lastAt) < BOUNCE_MS) {
          result.repeated++;
          continue;
        }
        // The run is due now: the phone's time is when it saw the place, not a schedule the run could be late for.
        const { timeZone, now: dueAt } = await this.routines.clock(tx, row);
        const [running] =
          row.kind === 'work'
            ? await tx
                .select({ id: routineRuns.id })
                .from(routineRuns)
                .where(and(eq(routineRuns.routineId, row.id), eq(routineRuns.status, 'running')))
            : [];
        const status = late || running ? 'skipped' : row.kind === 'work' ? 'running' : 'complete';
        const [run] = await tx
          .insert(routineRuns)
          .values({
            id: randomUUID(),
            routineId: row.id,
            dueAt,
            firedAt: sql`clock_timestamp()`,
            timeZone,
            status,
            late,
          })
          .returning();
        if (!run) throw new Error('The run was not saved');
        await trimHistory(tx, row.id);
        if (late) {
          result.late++;
          continue;
        }
        // A start skipped because the last run is still working leaves the routine as it was, also when it is once.
        if (status === 'skipped') continue;
        await tx
          .update(routines)
          .set({ placeFiredAt: observedAt, ...(row.placeOnce && { enabled: false, done: true }) })
          .where(eq(routines.id, row.id));
        result.started++;
        if (row.kind === 'work') await enqueueWork(client, run.id);
        else
          messages.push(
            await deliver(tx, row, row.message, {
              kind: 'reminder',
              dueAt: dueAt.toISOString(),
              timeZone,
            }),
          );
      }
      return messages;
    });
    for (const event of delivered) this.events.publish(userId, event);
    return result;
  }
}
