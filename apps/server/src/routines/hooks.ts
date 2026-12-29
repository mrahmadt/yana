import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  HOOK_GITHUB_MAX_BYTES,
  HOOK_MAX_BYTES,
  HOOK_RUNS_PER_HOUR,
  type HookFilter,
  type RoutineHook,
} from '@app/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, count, eq, gt, inArray, isNotNull, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { enqueueWork } from '../chat/durable';
import type { Db } from '../db';
import { assistants, routineEvents, routineRuns, routines } from '../db/schema';
import { ConflictException } from '../errors';
import { noteError } from '../quiet-errors';
import { RemoteAccessService } from '../remote/remote.service';
import type { SecretBox } from '../secret-box';
import { DB, SECRET_BOX } from '../tokens';
import { trimHistory } from './delivery';
import { filterOrNull, matchesFilter } from './filter';
import { assigned } from './plugin-events';
import { mine, missing, type RoutineOwner, RoutinesService } from './routines.service';
import { runTransaction } from './run-transaction';
import { bodyDigest, githubEvent, githubPing, githubSigned, standardSigned } from './signatures';

type Tx = Pick<Db, 'select' | 'insert' | 'update' | 'delete'>;
type Row = typeof routines.$inferSelect;
export const HOOK_PATH = '/api/hooks/:routineId';
const BATCH_MAX = 25;
const BATCH_BYTES = 32 * 1024;
const PER_MINUTE = 30;
const KEEP_HOURS = 24;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const digest = (key: string) => createHash('sha256').update(key).digest();
type Header = (name: string) => string | undefined;
type Answer = { status: number; body: Record<string, string>; retryAfter?: number };
const answer = (status: number, error: string, retryAfter?: number): Answer => ({
  status,
  body: { error },
  ...(retryAfter && { retryAfter }),
});
const refused = answer(401, 'unauthorized');

// Splits waiting deliveries, oldest first, into the batches that runs take: 25 at most, and 32 KiB unless one alone is
// larger.
export function batches(sizes: number[]) {
  let total = 0;
  let open = { items: 0, bytes: 0 };
  for (const size of sizes) {
    if (open.items && (open.items >= BATCH_MAX || open.bytes + size > BATCH_BYTES)) open = { items: 0, bytes: 0 };
    if (!open.items) total++;
    open.items++;
    open.bytes += size;
  }
  return total;
}

function keyMatches(stored: string | null, header: string | undefined) {
  const key = /^Bearer\s+(yrk_[A-Za-z0-9_-]{1,200})$/i.exec(header?.trim() ?? '')?.[1];
  if (!stored || !key) return false;
  const expected = Buffer.from(stored, 'hex');
  const given = digest(key);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

// Requests to a routine's own address: the only address of Yana that needs no sign-in. The key is the sign-in.
@Injectable()
export class RoutineHooks {
  private readonly logger = new Logger('Routine webhooks');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RoutinesService) private readonly definitions: RoutinesService,
    @Inject(RemoteAccessService) private readonly remote: RemoteAccessService,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
  ) {}

  async address(owner: RoutineOwner, routineId: string): Promise<RoutineHook> {
    const { hasKey, hasGithub, hasStandard, filter } = await this.owned(this.db, owner, routineId);
    const { url, reach } = await this.remote.publicAddress();
    return { url: new URL(`/api/hooks/${routineId}`, url).href, reach, hasKey, hasGithub, hasStandard, filter };
  }

  // Saving the filter starts its count of ignored requests again. Nothing set removes it.
  async setFilter(owner: RoutineOwner, routineId: string, filter: HookFilter | null) {
    const saved = filterOrNull(filter);
    await this.db.transaction(async (tx) => {
      await this.owned(tx, owner, routineId, true, true);
      await tx
        .update(routines)
        .set({ hookFilter: saved, hookIgnored: 0, hookIgnoredAt: null })
        .where(eq(routines.id, routineId));
    });
    return { filter: saved };
  }

  // The secret for GitHub's Secret field, made by Yana and shown once. Kept sealed: checking a signature needs it.
  async github(owner: RoutineOwner, routineId: string, replace: boolean) {
    const secret = `ygh_${randomBytes(32).toString('base64url')}`;
    await this.db.transaction(async (tx) => {
      const { hasGithub } = await this.owned(tx, owner, routineId, true);
      if (hasGithub && !replace) throw new ConflictException('routines.hasGitHubSecret');
      await tx
        .update(routines)
        .set({ hookGithub: this.box.seal(secret) })
        .where(eq(routines.id, routineId));
    });
    return { secret };
  }

  // A Standard Webhooks sender's own secret, pasted by the owner; never shown again. `null` removes it, as does
  // `github: null` for Yana's GitHub secret.
  async signing(owner: RoutineOwner, routineId: string, change: { standard?: string | null; github?: null }) {
    await this.db.transaction(async (tx) => {
      await this.owned(tx, owner, routineId, true);
      await tx
        .update(routines)
        .set({
          ...(change.standard !== undefined && {
            hookStandard: change.standard === null ? null : this.box.seal(change.standard),
          }),
          ...(change.github === null && { hookGithub: null }),
        })
        .where(eq(routines.id, routineId));
    });
  }

  // A new key replaces the old one at once, and only when asked to. Only its digest is kept.
  async rotate(owner: RoutineOwner, routineId: string, replace: boolean) {
    const key = `yrk_${randomBytes(32).toString('base64url')}`;
    await this.db.transaction(async (tx) => {
      const { hasKey } = await this.owned(tx, owner, routineId, true);
      if (hasKey && !replace) throw new ConflictException('routines.hasKey');
      await tx
        .update(routines)
        .set({ hookKey: digest(key).toString('hex') })
        .where(eq(routines.id, routineId));
    });
    return { key };
  }

  // The filter alone, for a task with a plugin's check too.
  async filter(owner: RoutineOwner, routineId: string) {
    return { filter: (await this.owned(this.db, owner, routineId, false, true)).filter };
  }

  // `checked`: also a task with a plugin's check, which has a filter but no address.
  private async owned(db: Pick<Db, 'select'>, owner: RoutineOwner, routineId: string, lock = false, checked = false) {
    const started = eq(routines.webhook, true);
    const query = db
      .select({
        hasKey: sql<boolean>`${routines.hookKey} is not null`,
        hasGithub: sql<boolean>`${routines.hookGithub} is not null`,
        hasStandard: sql<boolean>`${routines.hookStandard} is not null`,
        filter: routines.hookFilter,
      })
      .from(routines)
      .where(
        and(
          mine(owner),
          eq(routines.id, routineId),
          eq(routines.kind, 'work'),
          checked ? or(started, isNotNull(routines.pluginCheck)) : started,
        ),
      );
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw missing();
    return row;
  }

  // Which proof the request carries, and the delivery ID that the proof covers. A bearer key keeps the caller's ID.
  private proof(row: Row, header: Header, raw: Buffer) {
    if (keyMatches(row.hookKey, header('authorization'))) {
      const delivery = (header('idempotency-key') ?? header('x-delivery-id'))?.trim().slice(0, 200) || null;
      return { by: 'key' as const, deliveryId: delivery };
    }
    const github = header('x-hub-signature-256');
    if (github !== undefined) {
      if (!row.hookGithub || !githubSigned(this.box.open(row.hookGithub), github, raw)) return null;
      // GitHub signs only the body: its delivery header could be changed on a copy.
      return { by: 'github' as const, deliveryId: `github:${bodyDigest(raw)}` };
    }
    if (row.hookStandard && (header('webhook-signature') !== undefined || header('svix-signature') !== undefined)) {
      const id = standardSigned(this.box.open(row.hookStandard), header, raw);
      return id ? { by: 'standard' as const, deliveryId: `standard:${id}` } : null;
    }
    return null;
  }

  async receive(routineId: string, header: Header, raw: Buffer) {
    if (!uuid.test(routineId)) return refused;
    let body: string | null;
    try {
      body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
    } catch {
      body = null;
    }
    return runTransaction(this.db, async (tx, client): Promise<Answer> => {
      const [row] = await tx
        .select()
        .from(routines)
        .where(and(eq(routines.id, routineId), eq(routines.kind, 'work')))
        .for('update');
      const proof = row?.webhook ? this.proof(row, header, raw) : null;
      if (!row || !proof) return refused;
      if (proof.by !== 'github' && raw.length > HOOK_MAX_BYTES) return answer(413, 'too_large');
      if (body === null) return answer(415, 'not_text');
      const event = proof.by === 'github' ? githubEvent(header('x-github-event')) : null;
      if (proof.by === 'github' && githubPing(event, body)) return { status: 200, body: { status: 'ping' } };
      const { deliveryId } = proof;
      if (!row.enabled || (await this.pausedAll(tx, row))) return answer(409, 'paused');
      if (deliveryId) {
        const [seen] = await tx
          .select({ id: routineEvents.id })
          .from(routineEvents)
          .where(and(eq(routineEvents.routineId, row.id), eq(routineEvents.deliveryId, deliveryId)));
        if (seen) return { status: 200, body: { status: 'duplicate' } };
      }
      // Answered and dropped before any limit: an ignored request stores nothing and starts nothing.
      if (!matchesFilter(row.hookFilter, body, proof.by === 'github', event)) {
        await tx
          .update(routines)
          .set({ hookIgnored: sql`${routines.hookIgnored} + 1`, hookIgnoredAt: sql`clock_timestamp()` })
          .where(eq(routines.id, row.id));
        return { status: 200, body: { status: 'ignored' } };
      }
      const [recent] = await tx
        .select({ n: count() })
        .from(routineEvents)
        .where(
          and(
            eq(routineEvents.routineId, row.id),
            gt(routineEvents.receivedAt, sql`clock_timestamp() - interval '1 minute'`),
          ),
        );
      if ((recent?.n ?? 0) >= PER_MINUTE) return answer(429, 'too_many_requests', 60);
      const hour = await this.startsThisHour(tx, row.id);
      if (hour.count + (await this.waitingBatches(tx, row.id, raw.length)) > HOOK_RUNS_PER_HOUR) {
        await tx
          .update(routines)
          .set({ hookRefused: sql`${routines.hookRefused} + 1`, hookRefusedAt: sql`clock_timestamp()` })
          .where(eq(routines.id, row.id));
        return answer(429, 'too_many_runs', hour.retryAfter);
      }
      // Stamped after the lock, so the waiting line keeps the order in which its requests were counted.
      await tx.insert(routineEvents).values({
        routineId: row.id,
        deliveryId,
        source: proof.by === 'github' ? 'github' : null,
        event,
        body,
        receivedAt: sql`clock_timestamp()`,
      });
      if (row.hookRefused || row.hookRefusedAt)
        await tx.update(routines).set({ hookRefused: 0, hookRefusedAt: null }).where(eq(routines.id, row.id));
      await this.startNext(tx, client, row);
      return { status: 202, body: { status: 'accepted' } };
    });
  }

  // The runs that the waiting requests (and one more of `extra` bytes) still need, in the order runs take them.
  private async waitingBatches(tx: Pick<Db, 'select'>, routineId: string, extra?: number) {
    const waiting = await tx
      .select({ size: sql<number>`coalesce(octet_length(${routineEvents.body}), 0)` })
      .from(routineEvents)
      .where(and(eq(routineEvents.routineId, routineId), eq(routineEvents.claimed, false)))
      .orderBy(asc(routineEvents.receivedAt), asc(routineEvents.id));
    const sizes = waiting.map((w) => Number(w.size));
    return batches(extra === undefined ? sizes : [...sizes, extra]);
  }

  // Every start counts: by request, by hand or a retry's first attempt.
  async startsThisHour(tx: Pick<Db, 'select'>, routineId: string) {
    const rows = await tx
      .select({ firedAt: routineRuns.firedAt })
      .from(routineRuns)
      .where(
        and(eq(routineRuns.routineId, routineId), gt(routineRuns.firedAt, sql`clock_timestamp() - interval '1 hour'`)),
      )
      .orderBy(asc(routineRuns.firedAt));
    const oldest = rows[0]?.firedAt.getTime() ?? Date.now();
    return { count: rows.length, retryAfter: Math.max(1, Math.ceil((oldest + 3_600_000 - Date.now()) / 1000)) };
  }

  // One waiting poll page, or one batch filled incrementally by a stream.
  // Leave the next event at the source until there is room for it.
  async eventDelay(tx: Pick<Db, 'select'>, routineId: string, incomingBytes?: number) {
    const hour = await this.startsThisHour(tx, routineId);
    if (hour.count >= HOOK_RUNS_PER_HOUR) return hour.retryAfter;
    const needed = await this.waitingBatches(tx, routineId, incomingBytes);
    return needed > (incomingBytes === undefined ? 0 : 1) ? 5 : 0;
  }

  // Pause all is on for the routine's assistant.
  private async pausedAll(tx: Tx, row: Row) {
    const [owner] = await tx
      .select({ paused: assistants.routinesPaused })
      .from(assistants)
      .where(eq(assistants.id, row.assistantId));
    return !!owner?.paused;
  }

  // With the routine's row locked: when nothing runs, start a run with the oldest waiting deliveries. The batch is
  // the run's from here on, so Stop before it starts, a retry and a restart all see the same deliveries.
  async startNext(tx: Tx, client: Parameters<typeof enqueueWork>[0], row: Row) {
    if (!(row.webhook || row.nextCheckAt) || !row.enabled || row.done || (await this.pausedAll(tx, row))) return;
    const waiting = await tx
      .select({ id: routineEvents.id, size: sql<number>`coalesce(octet_length(${routineEvents.body}), 0)` })
      .from(routineEvents)
      .where(and(eq(routineEvents.routineId, row.id), eq(routineEvents.claimed, false)))
      .orderBy(asc(routineEvents.receivedAt), asc(routineEvents.id))
      .limit(BATCH_MAX);
    if (!waiting.length) return;
    if (row.pluginCheck?.delivery) {
      if (!(await assigned(tx, row, row.pluginCheck))) return;
      if ((await this.startsThisHour(tx, row.id)).count >= HOOK_RUNS_PER_HOUR) return;
    }
    const batch: string[] = [];
    let bytes = 0;
    for (const { id, size } of waiting) {
      if (batch.length && bytes + Number(size) > BATCH_BYTES) break;
      batch.push(id);
      bytes += Number(size);
    }
    const { timeZone } = await this.definitions.clock(tx, row);
    const [run] = await tx
      .insert(routineRuns)
      .values({
        id: randomUUID(),
        routineId: row.id,
        dueAt: sql`clock_timestamp()`,
        firedAt: sql`clock_timestamp()`,
        timeZone,
        status: 'running',
        events: row.webhook ? batch.length : 0,
      })
      .onConflictDoNothing()
      .returning({ id: routineRuns.id });
    if (!run) return;
    await tx.update(routineEvents).set({ claimed: true, runId: run.id }).where(inArray(routineEvents.id, batch));
    await enqueueWork(client, run.id);
    await trimHistory(tx, row.id);
  }

  // After a run ends, and from the timer: start the next batch when one waits.
  async next(routineId: string) {
    await runTransaction(this.db, async (tx, client) => {
      const [row] = await tx.select().from(routines).where(eq(routines.id, routineId)).for('update');
      if (row) await this.startNext(tx, client, row);
    });
  }

  // Erase bodies after the run. MCP replay can cross the one-day webhook
  // window: keep its hashed delivery IDs for the life of the subscription.
  async sweep() {
    const running = this.db.select({ id: routineRuns.id }).from(routineRuns).where(eq(routineRuns.status, 'running'));
    const ended = and(
      eq(routineEvents.claimed, true),
      or(isNull(routineEvents.runId), notInArray(routineEvents.runId, running)),
    );
    await this.db
      .update(routineEvents)
      .set({ body: null })
      .where(and(ended, sql`${routineEvents.body} is not null`));
    await this.db
      .delete(routineEvents)
      .where(
        and(
          ended,
          sql`${routineEvents.source} is distinct from 'mcp'`,
          lt(routineEvents.receivedAt, sql`now() - make_interval(hours => ${KEEP_HOURS})`),
        ),
      );
    const waiting = await this.db
      .selectDistinct({ id: routineEvents.routineId })
      .from(routineEvents)
      .where(eq(routineEvents.claimed, false));
    for (const { id } of waiting) {
      await this.next(id).catch((error) =>
        this.logger.warn(`Could not start routine: ${noteError('routines', error)}`),
      );
    }
  }

  // Run now counts toward the same hourly limit.
  async checkManual(tx: Pick<Db, 'select'>, row: Row) {
    if (!row.webhook && !row.pluginCheck?.delivery) return;
    // The runs already promised to waiting requests come first. The caller holds the routine's lock.
    const promised = (await this.startsThisHour(tx, row.id)).count + (await this.waitingBatches(tx, row.id));
    if (promised >= HOOK_RUNS_PER_HOUR) throw new ConflictException('routines.hourlyLimit');
  }
}

// The address takes any text up to 64 KiB (1 MiB when GitHub signed it), read as raw bytes in a scope of its own: the app's JSON and upload
// parsers do not apply here.
export async function acceptHooks(fastify: FastifyInstance, hooks: () => RoutineHooks) {
  const logger = new Logger('Routine webhooks');
  await fastify.register(async (scope) => {
    // Callers are not signed in: they get a status and a short code, never what went wrong inside.
    scope.setErrorHandler((error: { statusCode?: number }, _request, reply) => {
      const status = error.statusCode;
      if (status === 413) return reply.status(413).send({ error: 'too_large' });
      if (status === 415) return reply.status(415).send({ error: 'not_text' });
      if (status && status >= 400 && status < 500) return reply.status(400).send({ error: 'bad_request' });
      logger.warn(`Request failed: ${noteError('routines', error)}`);
      return reply.status(503).header('retry-after', '60').send({ error: 'unavailable' });
    });
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: HOOK_GITHUB_MAX_BYTES }, (_request, body, done) =>
      done(null, body),
    );
    const options = { bodyLimit: HOOK_GITHUB_MAX_BYTES };
    scope.post<{ Params: { routineId: string } }>(HOOK_PATH, options, async (request, reply) => {
      const header = (name: string) => {
        const value = request.headers[name];
        return Array.isArray(value) ? value[0] : value;
      };
      const raw = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
      const result = await hooks().receive(request.params.routineId, header, raw);
      reply.status(result.status).header('cache-control', 'no-store');
      if (result.retryAfter) reply.header('retry-after', String(result.retryAfter));
      return reply.send(result.body);
    });
  });
}
