import { ReminderInputSchema, RoutinePreviewSchema, type RoutineRun, RoutineSwitchSchema } from '@app/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import type { Db } from '../db';
import { routineRuns, routines } from '../db/schema';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { DB } from '../tokens';
import { mine, missing, RoutinesService } from './routines.service';

const scope = (request: AuthedRequest, assistantId: string) => ({ userId: request.user?.id ?? '', assistantId });

@Controller('api/assistants/:id/routines')
@UseGuards(SignedInGuard)
export class RoutinesController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RoutinesService) private readonly service: RoutinesService,
  ) {}

  @Get()
  list(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.list(scope(request, id));
  }

  @Get(':routineId/runs')
  async history(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
  ): Promise<RoutineRun[]> {
    const target = and(mine(scope(request, id)), eq(routines.id, routineId));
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
      missed: run.missed,
    }));
  }

  @Post('preview')
  preview(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.preview(scope(request, id), parseBody(RoutinePreviewSchema, body));
  }

  @Post()
  add(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.write(scope(request, id), null, parseBody(ReminderInputSchema, body));
  }

  @Put(':routineId')
  edit(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
    @Body() body: unknown,
  ) {
    return this.service.write(scope(request, id), routineId, parseBody(ReminderInputSchema, body));
  }

  @Patch(':routineId')
  switch(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
    @Body() body: unknown,
  ) {
    return this.service.write(scope(request, id), routineId, parseBody(RoutineSwitchSchema, body));
  }

  @Delete(':routineId')
  @HttpCode(204)
  remove(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
  ) {
    return this.service.remove(scope(request, id), routineId);
  }

  @Post('undo/:receiptId')
  @HttpCode(204)
  undo(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('receiptId', ParseUUIDPipe) receiptId: string,
  ) {
    return this.service.undo(scope(request, id), receiptId);
  }
}
