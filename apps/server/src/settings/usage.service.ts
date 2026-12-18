import { PROVIDERS } from '@app/ai';
import {
  defaultKite,
  PLAN_PROVIDERS,
  type ServerUsage,
  type SpaceUsage,
  type UsageKind,
  type UsagePeriod,
  type UsageTotals,
  usageTokens,
} from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gte, lt, type SQL, type SQLWrapper, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { aiConnections, aiUsage, assistants, type spaces, user } from '../db/schema';
import { DB } from '../tokens';
import { SettingsStore } from './settings-store';

type SpaceRow = typeof spaces.$inferSelect;

const provider = sql<string | null>`${aiUsage.cost}->>'provider'`;
const priced = sql`${aiUsage.cost}->>'status' = 'priced'`;
const sum = (column: SQLWrapper) =>
  sql<number | null>`sum(${column})`.mapWith((value) => (value === null ? null : Number(value)));

// The totals of a group of calls, read the same way for every group.
const totals = {
  calls: sql<number>`count(*)`.mapWith(Number),
  input: sum(aiUsage.input),
  output: sum(aiUsage.output),
  cacheRead: sum(aiUsage.cacheRead),
  cacheWrite: sum(aiUsage.cacheWrite),
  usd: sql<string | null>`trim_scale(sum((${aiUsage.cost}->>'usd')::numeric) filter (where ${priced}))::text`,
  unpriced: sql<number>`count(*) filter (where ${aiUsage.cost} is null or not (${priced}))`.mapWith(Number),
};

const EMPTY: UsageTotals = {
  calls: 0,
  input: null,
  output: null,
  cacheRead: null,
  cacheWrite: null,
  usd: null,
  unpriced: 0,
};
const pick = (row: UsageTotals): UsageTotals => ({
  calls: row.calls,
  input: row.input,
  output: row.output,
  cacheRead: row.cacheRead,
  cacheWrite: row.cacheWrite,
  usd: row.usd,
  unpriced: row.unpriced,
});

// Most tokens first; then by name, then by key, so the order never changes between two reads.
function ordered<T extends UsageTotals>(rows: T[], label: (row: T) => string, key: (row: T) => string): T[] {
  return rows.sort(
    (a, b) => usageTokens(b) - usageTokens(a) || label(a).localeCompare(label(b)) || key(a).localeCompare(key(b)),
  );
}

// The Usage pages: what the recorded model calls of the server, or of one space, took in a period, in tokens and at
// the catalog's prices. Read only; nothing here calls a model or prices a call.
@Injectable()
export class UsageService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
  ) {}

  async server(period: UsagePeriod): Promise<ServerUsage> {
    const timeZone = (await this.settings.get()).timeZone;
    const report = await this.report(period, timeZone, undefined);
    const where = report.where;
    const [activity, people] = await Promise.all([
      this.db
        .select({ kind: aiUsage.kind, ...totals })
        .from(aiUsage)
        .where(where)
        .groupBy(aiUsage.kind),
      this.db
        .select({ userId: aiUsage.userId, name: user.name, photo: user.photo, ...totals })
        .from(aiUsage)
        .leftJoin(user, eq(user.id, aiUsage.userId))
        .where(where)
        .groupBy(aiUsage.userId, user.name, user.photo),
    ]);
    return {
      ...report.body,
      activity: ordered(
        activity.map((row) => ({ ...pick(row), kind: row.kind as UsageKind })),
        (row) => row.kind,
        (row) => row.kind,
      ),
      people: ordered(
        people.map((row) => ({ ...pick(row), userId: row.userId, name: row.name, photo: row.photo })),
        (row) => row.name ?? '',
        (row) => row.userId ?? '',
      ),
    };
  }

  // The space must be the person's own; the caller checks that.
  async space(space: SpaceRow, period: UsagePeriod): Promise<SpaceUsage> {
    const [owner] = await this.db.select({ timeZone: user.timeZone }).from(user).where(eq(user.id, space.userId));
    const timeZone = space.timeZone ?? owner?.timeZone ?? (await this.settings.get()).timeZone;
    const report = await this.report(period, timeZone, eq(aiUsage.spaceId, space.id));
    // A deleted assistant's calls stay in the space, together, as deleted assistants.
    const kept = sql<string | null>`case when ${assistants.id} is null then null else ${aiUsage.assistantId} end`;
    const rows = await this.db
      .select({ assistantId: kept, name: assistants.name, kite: assistants.kite, photo: assistants.photo, ...totals })
      .from(aiUsage)
      .leftJoin(assistants, and(eq(assistants.id, aiUsage.assistantId), eq(assistants.spaceId, space.id)))
      .where(report.where)
      .groupBy(kept, assistants.name, assistants.kite, assistants.photo);
    return {
      ...report.body,
      assistants: ordered(
        rows.map((row) => ({
          ...pick(row),
          assistantId: row.assistantId,
          name: row.name,
          kite: row.assistantId ? (row.kite ?? defaultKite(row.assistantId)) : null,
          photo: row.photo,
        })),
        (row) => row.name ?? '\uffff',
        (row) => row.assistantId ?? '',
      ),
    };
  }

  // What both pages share: the period in the time zone, the totals and the models.
  private async report(period: UsagePeriod, timeZone: string, scope: SQL | undefined) {
    const day = sql`(now() at time zone ${timeZone})::date`;
    const start =
      period === 'today'
        ? sql`(${day})::timestamp at time zone ${timeZone}`
        : period === '30d'
          ? sql`(${day} - 29)::timestamp at time zone ${timeZone}`
          : sql`null::timestamptz`;
    const [bounds] = await this.db
      .execute<{ from: Date | string | null; to: Date | string }>(sql`select ${start} as "from", now() as "to"`)
      .then((result) => result.rows);
    if (!bounds) throw new Error('The period could not be read');
    const to = new Date(bounds.to);
    const from = bounds.from === null ? null : new Date(bounds.from);
    const where = and(scope, from ? gte(aiUsage.createdAt, from) : undefined, lt(aiUsage.createdAt, to));
    // Written into the query, not passed as values: the same expression must group and select.
    const plan = sql<boolean>`coalesce(${provider} in (${sql.raw(PLAN_PROVIDERS.map((id) => `'${id}'`).join(', '))}), false)`;
    const [total, split, models, names, first, earlier] = await Promise.all([
      this.db.select(totals).from(aiUsage).where(where),
      this.db
        .select({ plan, ...totals })
        .from(aiUsage)
        .where(where)
        .groupBy(plan),
      this.db
        .select({ provider, model: aiUsage.model, ...totals })
        .from(aiUsage)
        .where(where)
        .groupBy(provider, aiUsage.model),
      this.db.select({ provider: aiConnections.provider, models: aiConnections.models }).from(aiConnections),
      from
        ? Promise.resolve([])
        : this.db
            .select({ at: sql<Date | null>`min(${aiUsage.createdAt})` })
            .from(aiUsage)
            .where(where),
      this.db
        .select({ found: sql<number>`count(*)`.mapWith(Number) })
        .from(aiUsage)
        .where(and(where, priced, sql`(${aiUsage.cost}->>'earlier')::boolean`)),
    ]);
    // A model's name as a connection of its kind lists it.
    const named = new Map<string, string>();
    for (const connection of names)
      for (const model of connection.models as { id: string; name?: string }[])
        if (model.name) named.set(`${connection.provider}\n${model.id}`, model.name);
    const firstCall = first[0]?.at ? new Date(first[0].at) : null;
    return {
      where,
      body: {
        period,
        timeZone,
        from: (from ?? firstCall)?.toISOString() ?? null,
        to: to.toISOString(),
        total: total[0] ? pick(total[0]) : EMPTY,
        api: pick(split.find((row) => !row.plan) ?? EMPTY),
        plans: pick(split.find((row) => row.plan) ?? EMPTY),
        models: ordered(
          models.map((row) => ({
            ...pick(row),
            provider: row.provider,
            providerLabel: PROVIDERS.find((item) => item.id === row.provider)?.label ?? null,
            model: row.model,
            name: named.get(`${row.provider}\n${row.model}`) ?? row.model,
          })),
          (row) => row.name,
          (row) => `${row.provider}\n${row.model}`,
        ),
        earlierEstimates: (earlier[0]?.found ?? 0) > 0,
      },
    };
  }
}
