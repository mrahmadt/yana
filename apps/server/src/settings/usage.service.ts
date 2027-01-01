import { PROVIDERS } from '@app/ai';
import {
  defaultKite,
  PLAN_PROVIDERS,
  type ServerUsage,
  type SpaceUsage,
  type UsageKind,
  type UsagePeriod,
  type UsageSeries,
  type UsageTotals,
  usageTokens,
} from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gte, inArray, lt, type SQL, type SQLWrapper, sql } from 'drizzle-orm';
import type { Db } from '../db';
import {
  aiConnections,
  aiUsage,
  assistants,
  type spaces,
  speechJobs,
  speechPolicy,
  user,
  voiceUsage,
} from '../db/schema';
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

  // The run IDs are from the owner's visible history. Use the same pricing and missing-count rules as Usage.
  async byRun(assistantId: string, ids: string[]) {
    const rows = ids.length
      ? await this.db
          .select({ runId: aiUsage.routineRunId, ...totals })
          .from(aiUsage)
          .where(and(eq(aiUsage.assistantId, assistantId), inArray(aiUsage.routineRunId, ids)))
          .groupBy(aiUsage.routineRunId)
      : [];
    return new Map(rows.map((row) => [row.runId, pick(row)]));
  }

  // A reply of the main assistant with the asks it made (their calls name the reply as their message), between `from`
  // and `to`: the reply's own window, read through the space's index.
  async byReply(spaceId: string, replyId: string, from: Date, to: Date) {
    const [row] = await this.db
      .select({
        asked: sql<number>`count(distinct ${aiUsage.assistantId}) filter (where ${aiUsage.kind} = 'ask')`.mapWith(
          Number,
        ),
        ...totals,
      })
      .from(aiUsage)
      .where(
        and(
          eq(aiUsage.spaceId, spaceId),
          gte(aiUsage.createdAt, from),
          lt(aiUsage.createdAt, to),
          eq(aiUsage.messageId, replyId),
          // Learning and summaries after the reply name it too: they are not what the reply took.
          inArray(aiUsage.kind, ['reply', 'ask']),
        ),
      );
    return { asked: row?.asked ?? 0, ...pick(row ?? EMPTY) };
  }

  async server(period: UsagePeriod): Promise<ServerUsage> {
    const timeZone = (await this.settings.get()).timeZone;
    return this.snapshot(async (tx) => {
      const report = await this.report(tx, period, timeZone, undefined);
      const where = report.where;
      const [activity, people, [speech], [policy], [voice]] = await Promise.all([
        tx
          .select({ kind: aiUsage.kind, ...totals })
          .from(aiUsage)
          .where(where)
          .groupBy(aiUsage.kind),
        tx
          .select({ userId: aiUsage.userId, ...totals })
          .from(aiUsage)
          .where(where)
          .groupBy(aiUsage.userId),
        tx
          .select({
            ms: sql<number>`coalesce(sum(${speechJobs.durationMs}) filter (where ${report.from ? gte(speechJobs.started, report.from) : sql`true`}), 0)`.mapWith(
              Number,
            ),
            monthMs:
              sql<number>`coalesce(sum(${speechJobs.durationMs}) filter (where ${speechJobs.month} = to_char(now() at time zone 'UTC', 'YYYY-MM')), 0)`.mapWith(
                Number,
              ),
          })
          .from(speechJobs),
        tx.select({ enabled: speechPolicy.enabled, minutes: speechPolicy.minutes }).from(speechPolicy),
        tx
          .select({
            dictationMs:
              sql<number>`coalesce(sum(${voiceUsage.amount}) filter (where ${voiceUsage.kind} = 'dictation'), 0)`.mapWith(
                Number,
              ),
            readAloudCharacters:
              sql<number>`coalesce(sum(${voiceUsage.amount}) filter (where ${voiceUsage.kind} = 'read-aloud'), 0)`.mapWith(
                Number,
              ),
          })
          .from(voiceUsage)
          .where(report.from ? gte(voiceUsage.createdAt, report.from) : undefined),
      ]);
      const limit = policy?.enabled ? policy.minutes : null;
      const plugins = speech && (speech.ms > 0 || limit !== null) ? { ...speech, minutes: limit } : null;
      // Names and photos once per person, never inside the grouping.
      const ids = people.flatMap((row) => (row.userId ? [row.userId] : []));
      const found = ids.length
        ? await tx.select({ id: user.id, name: user.name, photo: user.photo }).from(user).where(inArray(user.id, ids))
        : [];
      const byId = new Map(found.map((row) => [row.id, row]));
      return {
        ...report.body,
        voice:
          voice && (voice.dictationMs > 0 || voice.readAloudCharacters > 0 || plugins) ? { ...voice, plugins } : null,
        activity: ordered(
          activity.map((row) => ({ ...pick(row), kind: row.kind as UsageKind })),
          (row) => row.kind,
          (row) => row.kind,
        ),
        people: ordered(
          people.map((row) => {
            const person = row.userId ? byId.get(row.userId) : undefined;
            return {
              ...pick(row),
              userId: person ? row.userId : null,
              name: person?.name ?? null,
              photo: person?.photo ?? null,
            };
          }),
          (row) => row.name ?? '',
          (row) => row.userId ?? '',
        ),
      };
    });
  }

  // The space must be the person's own; the caller checks that.
  async space(space: SpaceRow, period: UsagePeriod): Promise<SpaceUsage> {
    const [owner] = await this.db.select({ timeZone: user.timeZone }).from(user).where(eq(user.id, space.userId));
    const timeZone = space.timeZone ?? owner?.timeZone ?? (await this.settings.get()).timeZone;
    return this.snapshot(async (tx) => {
      const report = await this.report(tx, period, timeZone, eq(aiUsage.spaceId, space.id));
      const rows = await tx
        .select({ assistantId: aiUsage.assistantId, ideas: sql<boolean>`${aiUsage.kind} = 'ideas'`, ...totals })
        .from(aiUsage)
        .where(report.where)
        .groupBy(aiUsage.assistantId, sql`${aiUsage.kind} = 'ideas'`);
      const ids = rows.flatMap((row) => (row.assistantId ? [row.assistantId] : []));
      const found = ids.length
        ? await tx
            .select({ id: assistants.id, name: assistants.name, kite: assistants.kite, photo: assistants.photo })
            .from(assistants)
            .where(and(inArray(assistants.id, ids), eq(assistants.spaceId, space.id)))
        : [];
      const byId = new Map(found.map((row) => [row.id, row]));
      // A deleted assistant's calls stay in the space, together, as deleted assistants. The ideas of the space are a line
      // of their own: no assistant makes them.
      const merged = new Map<string | null, UsageTotals & { assistantId: string | null; ideas: boolean }>();
      for (const row of rows) {
        const id = row.assistantId && byId.has(row.assistantId) ? row.assistantId : null;
        const ideas = row.ideas && id === null;
        const key = ideas ? 'ideas' : id;
        const before = merged.get(key);
        merged.set(key, { ...(before ? add(before, pick(row)) : pick(row)), assistantId: id, ideas });
      }
      return {
        ...report.body,
        assistants: ordered(
          [...merged.values()].map((row) => {
            const assistant = row.assistantId ? byId.get(row.assistantId) : undefined;
            return {
              ...pick(row),
              assistantId: row.assistantId,
              ideas: row.ideas,
              name: assistant?.name ?? null,
              kite: row.assistantId ? (assistant?.kite ?? defaultKite(row.assistantId)) : null,
              photo: assistant?.photo ?? null,
            };
          }),
          (row) => row.name ?? '\uffff',
          (row) => row.assistantId ?? '',
        ),
      };
    });
  }

  // Every query of a report reads the same rows, also while calls are written or priced.
  private snapshot<T>(read: (tx: Db) => Promise<T>): Promise<T> {
    return this.db.transaction((tx) => read(tx as unknown as Db), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  }

  // What both pages share: the period in the time zone, the totals and the models.
  private async report(db: Db, period: UsagePeriod, timeZone: string, scope: SQL | undefined) {
    const day = sql`(now() at time zone ${timeZone})::date`;
    const start =
      period === 'today'
        ? localMidnight(timeZone, day)
        : period === '30d'
          ? localMidnight(timeZone, sql`${day} - 29`)
          : sql`null::timestamptz`;
    const [bounds] = await db
      .execute<{ from: Date | string | null; to: Date | string }>(sql`select ${start} as "from", now() as "to"`)
      .then((result) => result.rows);
    if (!bounds) throw new Error('The period could not be read');
    const to = new Date(bounds.to);
    const from = bounds.from === null ? null : new Date(bounds.from);
    const where = and(scope, from ? gte(aiUsage.createdAt, from) : undefined, lt(aiUsage.createdAt, to));
    // Written into the query, not passed as values: the same expression must group and select.
    const plan = sql<boolean>`coalesce(${provider} in (${sql.raw(PLAN_PROVIDERS.map((id) => `'${id}'`).join(', '))}), false)`;
    const [total, split, models, names, first, earlier] = await Promise.all([
      db.select(totals).from(aiUsage).where(where),
      db
        .select({ plan, ...totals })
        .from(aiUsage)
        .where(where)
        .groupBy(plan),
      db
        .select({ provider, model: aiUsage.model, ...totals })
        .from(aiUsage)
        .where(where)
        .groupBy(provider, aiUsage.model),
      db.select({ provider: aiConnections.provider, models: aiConnections.models }).from(aiConnections),
      from
        ? Promise.resolve([])
        : db
            .select({ at: sql<Date | null>`min(${aiUsage.createdAt})` })
            .from(aiUsage)
            .where(where),
      db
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
    const series = await this.series(db, where, timeZone, period === 'today' ? null : (from ?? firstCall), to);
    return {
      where,
      from,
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
        series,
        earlierEstimates: (earlier[0]?.found ?? 0) > 0,
      },
    };
  }

  private async series(
    db: Db,
    where: SQL | undefined,
    timeZone: string,
    from: Date | null,
    to: Date,
  ): Promise<UsageSeries> {
    if (!from) return { step: 'day', bars: [] };
    const step = to.getTime() - from.getTime() > LONG ? 'month' : 'day';
    const local = sql<string>`to_char(${aiUsage.createdAt} at time zone ${timeZone}, ${step === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM-"01"'})`;
    // By its place in the select: the time zone is a value, so the expression cannot be written twice.
    const rows = await db
      .select({ date: local, ...totals })
      .from(aiUsage)
      .where(where)
      .groupBy(sql`1`);
    const found = new Map(rows.map((row) => [row.date, row]));
    return {
      step,
      bars: datesBetween(localDate(from, timeZone), localDate(to, timeZone), step).map((date) => {
        const row = found.get(date);
        return { date, usd: row?.usd ?? null, tokens: row ? usageTokens(row) : 0 };
      }),
    };
  }
}

// All time longer than this is shown by month.
const LONG = 62 * 86_400_000;

const localDate = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

// The days from one to another, or the first of each month.
export function datesBetween(from: string, to: string, step: 'day' | 'month'): string[] {
  const at = new Date(`${step === 'day' ? from : `${from.slice(0, 7)}-01`}T00:00:00Z`);
  const dates: string[] = [];
  for (let date = at.toISOString().slice(0, 10); date <= to; date = at.toISOString().slice(0, 10)) {
    dates.push(date);
    if (step === 'day') at.setUTCDate(at.getUTCDate() + 1);
    else at.setUTCMonth(at.getUTCMonth() + 1);
  }
  return dates;
}

// The first instant of a local date: where midnight comes twice (a clock set back an hour), the earlier one.
export const localMidnight = (timeZone: string, date: SQL) =>
  sql`(select case when ((m - interval '1 hour') at time zone ${timeZone})::date = ${date} then m - interval '1 hour' else m end from (select (${date})::timestamp at time zone ${timeZone} as m) as midnight)`;

// Two groups' totals together; amounts are added as exact decimals.
function add(a: UsageTotals, b: UsageTotals): UsageTotals {
  const plus = (x: number | null, y: number | null) => (x === null && y === null ? null : (x ?? 0) + (y ?? 0));
  return {
    calls: a.calls + b.calls,
    input: plus(a.input, b.input),
    output: plus(a.output, b.output),
    cacheRead: plus(a.cacheRead, b.cacheRead),
    cacheWrite: plus(a.cacheWrite, b.cacheWrite),
    usd: a.usd === null ? b.usd : b.usd === null ? a.usd : addDecimal(a.usd, b.usd),
    unpriced: a.unpriced + b.unpriced,
  };
}

// Two non-negative decimal numbers written as text, added without rounding.
function addDecimal(a: string, b: string): string {
  const [ai = '0', af = ''] = a.split('.');
  const [bi = '0', bf = ''] = b.split('.');
  const places = Math.max(af.length, bf.length);
  const sum = BigInt(ai + af.padEnd(places, '0')) + BigInt(bi + bf.padEnd(places, '0'));
  const digits = sum.toString().padStart(places + 1, '0');
  const whole = digits.slice(0, digits.length - places);
  const fraction = digits.slice(digits.length - places).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}
