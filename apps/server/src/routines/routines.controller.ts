import {
  type AssistantWork,
  HookKeySchema,
  HookStandardSchema,
  type ModelRef,
  type Reminder,
  RoutineDecisionSchema,
  RoutineInputSchema,
  RoutinePreviewSchema,
  type RoutineRun,
  RoutineSwitchSchema,
} from '@app/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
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
import { AiService } from '../ai/ai.service';
import type { Db } from '../db';
import { routineRuns, routines } from '../db/schema';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { UsageService } from '../settings/usage.service';
import { DB } from '../tokens';
import { RoutineHooks } from './hooks';
import { mine, missing, RoutinesService } from './routines.service';
import { ManualRuns } from './run';

const scope = (request: AuthedRequest, assistantId: string) => ({ userId: request.user?.id ?? '', assistantId });

@Controller('api/assistants/:id/routines')
@UseGuards(SignedInGuard)
export class RoutinesController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RoutinesService) private readonly service: RoutinesService,
    @Inject(ManualRuns) private readonly runs: ManualRuns,
    @Inject(UsageService) private readonly usage: UsageService,
    @Inject(RoutineHooks) private readonly hooks: RoutineHooks,
    @Inject(AiService) private readonly ai: AiService,
  ) {}

  @Get(':routineId/hook')
  hook(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
  ) {
    return this.hooks.address(scope(request, id), routineId);
  }

  // The key is in this answer only.
  @Post(':routineId/hook/key')
  @Header('cache-control', 'no-store')
  rotate(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
    @Body() body: unknown,
  ) {
    return this.hooks.rotate(scope(request, id), routineId, parseBody(HookKeySchema, body ?? {}).replace);
  }

  // The GitHub secret is in this answer only.
  @Post(':routineId/hook/github')
  @Header('cache-control', 'no-store')
  github(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
    @Body() body: unknown,
  ) {
    return this.hooks.github(scope(request, id), routineId, parseBody(HookKeySchema, body ?? {}).replace);
  }

  @Delete(':routineId/hook/github')
  @HttpCode(204)
  async forgetGithub(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
  ) {
    await this.hooks.signing(scope(request, id), routineId, { github: null });
  }

  @Put(':routineId/hook/standard')
  @HttpCode(204)
  async standard(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
    @Body() body: unknown,
  ) {
    const { secret } = parseBody(HookStandardSchema, body);
    await this.hooks.signing(scope(request, id), routineId, { standard: secret });
  }

  @Delete(':routineId/hook/standard')
  @HttpCode(204)
  async forgetStandard(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
  ) {
    await this.hooks.signing(scope(request, id), routineId, { standard: null });
  }

  @Get()
  async list(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const view = await this.service.list(scope(request, id));
    return { ...view, routines: await Promise.all(view.routines.map((item) => this.withModel(item))) };
  }

  // A task's own model that no connection offers any more: its runs fail until another is chosen.
  private async withModel<T extends Reminder | AssistantWork>(item: T): Promise<T> {
    if (item.kind !== 'work' || !item.model) return item;
    return { ...item, modelMissing: !(await this.ai.offersModel(item.model)) };
  }

  private readonly check = (ref: ModelRef) => this.ai.requireModel(ref, 'models');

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
    const usage = await this.usage.byRun(
      id,
      rows.map(({ run }) => run.id),
    );
    return rows.map(({ run }) => ({
      id: run.id,
      dueAt: run.dueAt.toISOString(),
      firedAt: run.firedAt.toISOString(),
      startedAt: run.startedAt?.toISOString(),
      retryAt: run.retryAt?.toISOString() ?? null,
      retried: run.retried,
      failure: run.failure,
      timeZone: run.timeZone,
      missed: run.missed,
      manual: run.manual,
      events: run.events,
      status: run.status,
      usage: usage.get(run.id),
    }));
  }

  @Post(':routineId/runs')
  start(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
  ) {
    return this.runs.start(scope(request, id), routineId);
  }

  @Post(':routineId/runs/:runId/stop')
  @HttpCode(204)
  stop(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
  ) {
    return this.runs.stop(scope(request, id), routineId, runId);
  }

  @Post('preview')
  preview(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.preview(scope(request, id), parseBody(RoutinePreviewSchema, body));
  }

  @Post('proposals/:replyId/:proposalId')
  @HttpCode(204)
  decide(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('replyId', ParseUUIDPipe) replyId: string,
    @Param('proposalId', ParseUUIDPipe) proposalId: string,
    @Body() body: unknown,
  ) {
    const { decision } = parseBody(RoutineDecisionSchema, body);
    return this.service.decide(scope(request, id), replyId, proposalId, decision);
  }

  @Post()
  add(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service
      .write(scope(request, id), null, parseBody(RoutineInputSchema, body), this.check)
      .then((item) => this.withModel(item));
  }

  @Put(':routineId')
  edit(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
    @Body() body: unknown,
  ) {
    return this.service
      .write(scope(request, id), routineId, parseBody(RoutineInputSchema, body), this.check)
      .then((item) => this.withModel(item));
  }

  @Patch(':routineId')
  switch(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
    @Body() body: unknown,
  ) {
    return this.service
      .write(scope(request, id), routineId, parseBody(RoutineSwitchSchema, body))
      .then((item) => this.withModel(item));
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
