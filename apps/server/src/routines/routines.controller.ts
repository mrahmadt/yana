import { randomUUID } from 'node:crypto';
import {
  type Reminder,
  ReminderInputSchema,
  ROUTINE_LIMIT,
  type RoutineRun,
  RoutineSwitchSchema,
  type RoutinesView,
} from '@app/contracts';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, count, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { assistants, routineRuns, routines, serverSettings, spaces, user } from '../db/schema';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { DB } from '../tokens';
import { localMinute } from './clock';

const fields = {
  id: routines.id,
  name: routines.name,
  message: routines.message,
  date: routines.date,
  time: routines.time,
  enabled: routines.enabled,
  done: routines.done,
};
const mine = (userId: string, assistantId: string) =>
  and(eq(routines.userId, userId), eq(routines.assistantId, assistantId));
const missing = () => new NotFoundException('This reminder no longer exists.');

// Compare wall times in the space, not the browser's or the server process's time zone.
function requireFuture(input: Pick<Reminder, 'date' | 'time'>, now: string) {
  if (`${input.date} ${input.time}` <= now) throw new BadRequestException('Choose a date and time in the future.');
}

@Controller('api/assistants/:id/routines')
@UseGuards(SignedInGuard)
export class RoutinesController {
  constructor(@Inject(DB) private readonly db: Db) {}

  private async clock(db: Pick<Db, 'select'>, userId: string, assistantId: string) {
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

  @Get()
  async list(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<RoutinesView> {
    const userId = request.user?.id ?? '';
    const { timeZone } = await this.clock(this.db, userId, id);
    const rows = await this.db
      .select(fields)
      .from(routines)
      .where(mine(userId, id))
      .orderBy(routines.date, routines.time, routines.id);
    return { timeZone, routines: rows };
  }

  @Get(':routineId/runs')
  async history(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
  ): Promise<RoutineRun[]> {
    const target = and(mine(request.user?.id ?? '', id), eq(routines.id, routineId));
    const [owned] = await this.db.select({ id: routines.id }).from(routines).where(target);
    if (!owned) throw missing();
    const rows = await this.db
      .select({ run: routineRuns })
      .from(routineRuns)
      .innerJoin(routines, eq(routines.id, routineRuns.routineId))
      .where(target)
      .orderBy(desc(routineRuns.firedAt))
      .limit(20);
    return rows.map(({ run }) => ({
      id: run.id,
      dueAt: run.dueAt.toISOString(),
      firedAt: run.firedAt.toISOString(),
      timeZone: run.timeZone,
    }));
  }

  @Post()
  async add(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<Reminder> {
    const userId = request.user?.id ?? '';
    const input = parseBody(ReminderInputSchema, body);
    return this.db.transaction(async (tx) => {
      // Serialize the last available slot with all other creates for this assistant.
      await tx
        .select({ id: assistants.id })
        .from(assistants)
        .where(and(eq(assistants.userId, userId), eq(assistants.id, id)))
        .for('update');
      requireFuture(input, (await this.clock(tx, userId, id)).now);
      const [total] = await tx.select({ n: count() }).from(routines).where(mine(userId, id));
      if (total && total.n >= ROUTINE_LIMIT)
        throw new BadRequestException('Delete a reminder to make room for another.');
      const [saved] = await tx
        .insert(routines)
        .values({ ...input, userId, assistantId: id })
        .returning(fields);
      if (!saved) throw missing();
      return saved;
    });
  }

  @Put(':routineId')
  edit(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
    @Body() body: unknown,
  ) {
    return this.change(request.user?.id ?? '', id, routineId, parseBody(ReminderInputSchema, body));
  }

  @Patch(':routineId')
  switch(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
    @Body() body: unknown,
  ) {
    return this.change(request.user?.id ?? '', id, routineId, parseBody(RoutineSwitchSchema, body));
  }

  private async change(
    userId: string,
    id: string,
    routineId: string,
    change: Omit<Reminder, 'enabled' | 'id' | 'done'> | { enabled: boolean },
  ): Promise<Reminder> {
    const target = and(mine(userId, id), eq(routines.id, routineId));
    return this.db.transaction(async (tx) => {
      const [row] = await tx.select(fields).from(routines).where(target).for('update');
      if (!row) throw missing();
      const { now } = await this.clock(tx, userId, id);
      const moved = 'date' in change && (change.date !== row.date || change.time !== row.time);
      if ('enabled' in change) {
        if (row.done && change.enabled)
          throw new BadRequestException('Edit the date or time to set this reminder again.');
        if (change.enabled) requireFuture(row, now);
      } else if (moved) requireFuture(change, now);
      const [saved] = await tx
        .update(routines)
        .set({ ...change, occurrenceId: randomUUID(), ...(moved && row.done && { done: false, enabled: true }) })
        .where(target)
        .returning(fields);
      if (!saved) throw missing();
      return saved;
    });
  }

  @Delete(':routineId')
  @HttpCode(204)
  async remove(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
  ) {
    const [removed] = await this.db
      .delete(routines)
      .where(and(mine(request.user?.id ?? '', id), eq(routines.id, routineId)))
      .returning({ id: routines.id });
    if (!removed) throw missing();
  }
}
