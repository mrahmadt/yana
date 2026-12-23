import { ACTIVITY_PAGE, type ActivityPage, ActivityQuerySchema, type RoutineRun } from '@app/contracts';
import {
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, desc, eq, gt, ilike, inArray, isNull, or, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { assistants, routineRuns, routines, spaces } from '../db/schema';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { UsageService } from '../settings/usage.service';
import { DB } from '../tokens';
import { askingRuns } from './asks';
import { runView } from './run-view';

const STATUSES: Record<string, RoutineRun['status'][]> = {
  failed: ['failed'],
  active: ['running'],
  reported: ['complete'],
  quiet: ['quiet'],
  other: ['skipped', 'stopped'],
};
// `%` and `_` are searched as themselves.
const like = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

// Your routine runs across a space's assistants. Runs come from each routine's history, which keeps its last 20.
@Controller('api/spaces/:spaceId/routine-runs')
@UseGuards(SignedInGuard)
export class RoutineActivityController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(UsageService) private readonly usage: UsageService,
  ) {}

  @Get()
  async list(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Query() query: unknown,
  ): Promise<ActivityPage> {
    const userId = request.user?.id ?? '';
    const { status, days, q, offset } = parseBody(ActivityQuerySchema, query);
    const [space] = await this.db
      .select({ id: spaces.id })
      .from(spaces)
      .where(and(eq(spaces.id, spaceId), eq(spaces.userId, userId)));
    if (!space) throw new NotFoundException('This space no longer exists');
    const where: (SQL | undefined)[] = [
      eq(assistants.spaceId, spaceId),
      eq(routines.userId, userId),
      // Arrive and leave routines stay hidden until the phone app can report them.
      isNull(routines.placeEvent),
      gt(routineRuns.firedAt, sql`now() - make_interval(days => ${days})`),
    ];
    if (status !== 'all') where.push(inArray(routineRuns.status, STATUSES[status] ?? []));
    if (q)
      where.push(or(ilike(routines.name, like(q)), ilike(routines.message, like(q)), ilike(assistants.name, like(q))));
    const rows = await this.db
      .select({
        run: routineRuns,
        kind: routines.kind,
        name: routines.name,
        message: sql<string>`left(${routines.message}, 200)`,
        assistantId: assistants.id,
        assistantName: assistants.name,
      })
      .from(routineRuns)
      .innerJoin(routines, eq(routines.id, routineRuns.routineId))
      .innerJoin(assistants, eq(assistants.id, routines.assistantId))
      .where(and(...where))
      .orderBy(desc(routineRuns.firedAt), desc(routineRuns.id))
      .limit(ACTIVITY_PAGE + 1)
      .offset(offset);
    const page = rows.slice(0, ACTIVITY_PAGE);
    const usage = new Map<string, RoutineRun['usage']>();
    for (const assistantId of new Set(page.map((row) => row.assistantId))) {
      const ids = page.filter((row) => row.assistantId === assistantId).map((row) => row.run.id);
      for (const [id, totals] of await this.usage.byRun(assistantId, ids)) if (id) usage.set(id, totals);
    }
    const asking = await askingRuns(
      this.db,
      page.map((row) => row.run.id),
    );
    return {
      runs: page.map((row) => ({
        ...runView(row.run, usage.get(row.run.id), asking.has(row.run.id)),
        routineId: row.run.routineId,
        kind: row.kind,
        name: row.name,
        message: row.message,
        assistantId: row.assistantId,
        assistantName: row.assistantName,
      })),
      more: rows.length > ACTIVITY_PAGE,
    };
  }
}
