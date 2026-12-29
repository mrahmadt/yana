import { createHash } from 'node:crypto';
import type { PluginEventCheck } from '@app/contracts';
import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import type { Db } from '../db';
import {
  assistantPluginAccounts as grants,
  pluginAccounts,
  plugins,
  routineEvents,
  routineRuns,
  routines,
} from '../db/schema';
import { matchesFilter } from './filter';
import { shown } from './plugin-check';
import type { PluginChecks } from './plugin-checks';

type Tx = Pick<Db, 'select' | 'insert' | 'update'>;
type Row = typeof routines.$inferSelect;
export type EventPage = Awaited<ReturnType<PluginChecks['poll']>>;

// In the same transaction as the revocation. Reassigning the account later
// cannot restart an old run or expose a page received before the revocation.
export async function revokeEvents(
  tx: Tx,
  userId: string,
  pluginId: string,
  scope: { assistantId?: string; accountId?: string; keep?: string[] } = {},
) {
  const account = sql<string>`${routines.pluginCheck}->>'accountId'`;
  const revoked = await tx
    .update(routines)
    .set({
      enabled: false,
      autoPaused: true,
      causes: ['tool_gone'],
      occurrenceId: sql`gen_random_uuid()`,
      watchText: null,
    })
    .where(
      and(
        eq(routines.userId, userId),
        sql`${routines.pluginCheck}->>'pluginId' = ${pluginId}`,
        sql`${routines.pluginCheck}->>'delivery' is not null`,
        scope.assistantId ? eq(routines.assistantId, scope.assistantId) : undefined,
        scope.accountId ? eq(account, scope.accountId) : undefined,
        scope.keep?.length ? notInArray(account, scope.keep) : undefined,
      ),
    )
    .returning({ id: routines.id });
  if (!revoked.length) return;
  const ids = revoked.map((r) => r.id);
  await tx
    .update(routineRuns)
    .set({ status: 'stopped', finishedAt: sql`clock_timestamp()`, retryAt: null, failure: null })
    .where(and(inArray(routineRuns.routineId, ids), eq(routineRuns.status, 'running')));
  await tx
    .update(routineEvents)
    .set({ claimed: true, body: null })
    .where(and(inArray(routineEvents.routineId, ids), sql`${routineEvents.body} is not null`));
}

// watchText is private to the server. The revision survives ordinary edits and
// changes only when a new subscription starts.
export function position(text: string | null) {
  if (!text) throw new Error('Missing event position');
  const { revision, cursor } = JSON.parse(text);
  if (typeof revision !== 'string' || !revision || typeof cursor !== 'string')
    throw new Error('Invalid event position');
  return { revision, cursor };
}

export async function assigned(
  tx: Pick<Db, 'select'>,
  row: Pick<Row, 'userId' | 'assistantId'>,
  check: PluginEventCheck,
) {
  const [grant] = await tx
    .select({ id: grants.accountId })
    .from(grants)
    .innerJoin(plugins, eq(plugins.id, grants.pluginId))
    .innerJoin(pluginAccounts, eq(pluginAccounts.id, grants.accountId))
    .where(
      and(
        eq(plugins.userId, row.userId),
        eq(grants.assistantId, row.assistantId),
        eq(grants.pluginId, check.pluginId),
        eq(grants.accountId, check.accountId),
        eq(pluginAccounts.needsSignIn, false),
      ),
    )
    .for('share', { of: grants });
  return !!grant;
}

// Called under the routine lock in the transaction that creates the durable run.
export async function admitPage(tx: Tx, row: Row, page: EventPage, at: Date, next: Date) {
  const { revision, cursor } = position(row.watchText);
  const accepted = page.events.filter((e) => matchesFilter(row.hookFilter, JSON.stringify(e.data), false, null));
  const ignored = page.events.length - accepted.length;
  const inserted = accepted.length
    ? await tx
        .insert(routineEvents)
        .values(
          accepted.map((event, index) => ({
            routineId: row.id,
            source: 'mcp',
            deliveryId: createHash('sha256')
              .update(JSON.stringify([revision, event.eventId]))
              .digest('hex'),
            body: shown({ timestamp: event.timestamp, data: event.data }),
            receivedAt: new Date(at.getTime() + index),
          })),
        )
        .onConflictDoNothing({ target: [routineEvents.routineId, routineEvents.deliveryId] })
        .returning({ id: routineEvents.id })
    : [];
  const gapAt = page.truncated ? at.toISOString() : row.watchState?.gapAt;
  const repeated =
    page.events.length && !inserted.length && cursor === page.cursor && row.pluginCheck?.delivery === 'push';
  const after = Math.min(86_400_000, page.nextPollMs ?? 0);
  await tx
    .update(routines)
    .set({
      watchText: JSON.stringify({ revision, cursor: page.cursor }),
      nextCheckAt: page.hasMore ? at : new Date(Math.max(next.getTime(), at.getTime() + after)),
      ...(ignored && { hookIgnored: sql`${routines.hookIgnored} + ${ignored}`, hookIgnoredAt: at }),
      watchState: {
        at: at.toISOString(),
        found: inserted.length ? 'changed' : 'same',
        says: false,
        failures: repeated ? (row.watchState?.failures ?? 0) : 0,
        failingSince: repeated ? (row.watchState?.failingSince ?? null) : null,
        gapAt,
      },
    })
    .where(eq(routines.id, row.id));
  return inserted.length;
}
