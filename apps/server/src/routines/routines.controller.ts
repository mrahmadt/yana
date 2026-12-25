import {
  type AssistantWork,
  type Connection,
  HookFilterInputSchema,
  HookKeySchema,
  HookStandardSchema,
  type Reminder,
  RoutineDecisionSchema,
  RoutineInputSchema,
  RoutinePreviewSchema,
  type RoutineRun,
  RoutineSwitchSchema,
  RoutinesPauseSchema,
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
import { askingRuns } from './asks';
import { RoutineHooks } from './hooks';
import { mine, missing, RoutinesService } from './routines.service';
import { ManualRuns } from './run';
import { runView } from './run-view';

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
  @Get(':routineId/hook/filter')
  savedFilter(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
  ) {
    return this.hooks.filter(scope(request, id), routineId);
  }

  @Put(':routineId/hook/filter')
  filter(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
    @Body() body: unknown,
  ) {
    return this.hooks.setFilter(scope(request, id), routineId, parseBody(HookFilterInputSchema, body).filter);
  }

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
    if (!view.routines.some((item) => item.kind === 'work' && item.model)) return view;
    const connections = await this.ai.list();
    return { ...view, routines: view.routines.map((item) => this.marked(item, connections)) };
  }

  // A task's own model that no connection offers any more: its runs fail until another is chosen.
  private marked<T extends Reminder | AssistantWork>(item: T, connections: Connection[]): T {
    if (item.kind !== 'work' || !item.model) return item;
    return { ...item, modelMissing: !this.ai.offeredIn(connections, item.model) };
  }

  // The connections are read before the write's transaction, on a database connection of their own, and never after
  // it: a failed read after the save would report a saved task as failed. A chosen model is checked once the task or
  // assistant is known to be the person's.
  private async writeWork(
    owner: ReturnType<typeof scope>,
    routineId: string | null,
    change:
      | ReturnType<typeof parseBody<typeof RoutineInputSchema>>
      | ReturnType<typeof parseBody<typeof RoutineSwitchSchema>>,
  ) {
    const model = 'kind' in change && change.kind === 'work' ? change.model : undefined;
    if (model) await this.service.ensureOwned(owner, routineId);
    // A reminder, or a new task without a model of its own, has no model to check or mark.
    const plain = 'message' in change && (change.kind !== 'work' || (!routineId && !model));
    if (plain) return this.service.write(owner, routineId, change);
    const connections = await this.ai.list();
    if (model) await this.ai.requireModel(model, 'models', connections);
    return this.marked(await this.service.write(owner, routineId, change), connections);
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
    const usage = await this.usage.byRun(
      id,
      rows.map(({ run }) => run.id),
    );
    const asking = await askingRuns(
      this.db,
      rows.map(({ run }) => run.id),
    );
    return rows.map(({ run }) => runView(run, usage.get(run.id), asking.has(run.id)));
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
    return this.writeWork(scope(request, id), null, parseBody(RoutineInputSchema, body));
  }

  // Pause all for this assistant, or end it. Declared before Put(':routineId'), which would take this path.
  @Put('paused')
  pauseAll(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.pauseAll(scope(request, id), parseBody(RoutinesPauseSchema, body).paused);
  }

  @Put(':routineId')
  edit(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
    @Body() body: unknown,
  ) {
    return this.writeWork(scope(request, id), routineId, parseBody(RoutineInputSchema, body));
  }

  @Patch(':routineId')
  switch(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('routineId', ParseUUIDPipe) routineId: string,
    @Body() body: unknown,
  ) {
    return this.writeWork(scope(request, id), routineId, parseBody(RoutineSwitchSchema, body));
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
