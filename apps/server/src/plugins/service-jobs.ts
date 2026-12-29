import { createHash } from 'node:crypto';
import { AiError } from '@app/ai';
import { and, eq, sql } from 'drizzle-orm';
import { speechJobs as jobs, speechOutbox as outbox, speechGrants, speechPolicy } from '../db/schema';
import type { ServiceAccess, SpeechJob } from './service-client';
import { type Grant, month, type Policy, type SpeechService, usage } from './service-grants';

// The provider answered that it did not take the recording: a wrong key, no credit, too many requests, no such model.
const REFUSALS: readonly string[] = ['auth', 'rate_limited', 'not_found'];
const PAUSE_MS = 10 * 60_000;

function eligible(g: Grant, job: SpeechJob) {
  const s = g.selection;
  if (s.mode === 'manual')
    return job.sourceId === s.sourceId && job.revision === s.revision && job.durationMs === s.durationMs;
  return (
    job.sentAt >= g.since.getTime() &&
    (s.mode === 'all' || (s.mode === 'selected' && s.rooms.includes(job.conversationId)))
  );
}

// A unique source revision and the policy row lock serialize the minutes
// across processes. A crash after dispatch may have used them.
export async function processSpeech(
  host: SpeechService,
  g: Grant,
  p: Policy,
  access: ServiceAccess,
  job: SpeechJob,
  signal: AbortSignal,
) {
  if (!eligible(g, job) || !p.model) return;
  const { account, installation, owner, generation } = g;
  const key = createHash('sha256')
    .update(JSON.stringify([owner, installation, account, job.service, job.sourceId, job.revision]))
    .digest('hex');
  const { db, peer } = host;
  const valid = () => !signal.aborted && host.authorized(g, access.revision);
  const terminal = async (status: 'uncertain' | 'invalid' | 'unavailable' | 'cancelled') => {
    if (!(await valid())) return;
    await peer.finish(access, job, status);
    if (g.selection.mode === 'manual') await host.stop(g);
  };
  const [prior] = await db.select().from(jobs).where(eq(jobs.key, key));
  if (prior) {
    if (prior.state === 'done') return;
    if (prior.state === 'cancelled' || (prior.state === 'ready' && prior.generation !== generation))
      return terminal('cancelled');
    if (prior.state === 'dispatching') {
      if (Date.now() - prior.started.getTime() < 120000) return;
      const [changed] = await db
        .update(jobs)
        .set({ state: 'uncertain' })
        .where(and(eq(jobs.key, key), eq(jobs.state, 'dispatching')))
        .returning();
      if (!changed) return;
    }
    if (prior.state !== 'ready') {
      return terminal('uncertain');
    }
  } else {
    if (Date.now() < host.pausedUntil) return;
    const model = p.model;
    const room = async (reader: Pick<typeof db, 'select'>, period: string, minutes: number) => {
      const { usedMs } = await usage(reader, period);
      return usedMs + job.durationMs <= minutes * 60000;
    };
    if (!(await room(db, month(), p.minutes)) || !(await valid())) return;
    // Hold only the installation lock during conversion. Other installations
    // can convert concurrently. A dead process releases its claim automatically.
    const claim = await db.transaction(async (tx) => {
      const lock = await tx.execute(
        sql`select pg_try_advisory_xact_lock(hashtext(${`speech-input:${installation}`})) as held`,
      );
      if (!lock.rows[0]?.held || (await tx.select().from(jobs).where(eq(jobs.key, key))).length || !(await valid()))
        return;
      const bytes = await peer.audio(access, job);
      if (!(await valid())) return;
      if (typeof bytes === 'string') return bytes;
      const [policy] = await tx.select().from(speechPolicy).where(eq(speechPolicy.id, 1)).for('update');
      if (!policy?.enabled || policy.version !== p.version) return;
      const period = month();
      if (!(await room(tx, period, policy.minutes))) return;
      const [saved] = await tx
        .insert(jobs)
        .values({
          key,
          generation,
          owner,
          installation,
          account,
          model: model.id,
          month: period,
          durationMs: job.durationMs,
          state: 'dispatching',
        })
        .onConflictDoNothing()
        .returning();
      return saved ? bytes : undefined;
    });
    if (!claim) return;
    if (typeof claim === 'string') return terminal(claim);
    if (!(await valid())) {
      await db.delete(jobs).where(and(eq(jobs.key, key), eq(jobs.state, 'dispatching')));
      return;
    }
    const revoked = new AbortController();
    const watch = setInterval(() => {
      void Promise.resolve(valid())
        .then((ok) => {
          if (!ok) revoked.abort();
        })
        .catch(() => revoked.abort());
    }, 1000).unref();
    try {
      const text = await host.provider.transcribe(
        model,
        claim,
        AbortSignal.any([signal, revoked.signal, AbortSignal.timeout(60000)]),
      );
      if (!text.trim() || Buffer.byteLength(text) > 65536) throw Error('plugins.managedUnavailable');
      await db.transaction(async (tx) => {
        const [active] = await tx
          .select()
          .from(speechGrants)
          .where(
            and(
              eq(speechGrants.account, account),
              eq(speechGrants.generation, generation),
              eq(speechGrants.revoking, false),
            ),
          )
          .for('share');
        const [saved] = await tx
          .update(jobs)
          .set({ state: active ? 'ready' : 'cancelled' })
          .where(and(eq(jobs.key, key), eq(jobs.state, 'dispatching')))
          .returning();
        if (active && saved) await tx.insert(outbox).values({ key, account, sealed: host.box.sealJson({ text, job }) });
      });
    } catch (error) {
      // Nothing was transcribed, so it takes no minutes. All voice notes wait a little and are then tried again.
      if (error instanceof AiError && REFUSALS.includes(error.code)) {
        host.pausedUntil = Date.now() + PAUSE_MS;
        await db.delete(jobs).where(and(eq(jobs.key, key), eq(jobs.state, 'dispatching')));
        return;
      }
      await db
        .update(jobs)
        .set({ state: 'uncertain' })
        .where(and(eq(jobs.key, key), eq(jobs.state, 'dispatching')));
      return terminal('uncertain');
    } finally {
      clearInterval(watch);
    }
  }
  const [result] = await db.select().from(outbox).where(eq(outbox.key, key));
  if (!result || !(await valid())) return;
  const saved = host.box.openJson<{ job: SpeechJob; text: string }>(result.sealed);
  const accepted = await peer.finish(access, saved.job, 'completed', saved.text);
  await db.transaction(async (tx) => {
    await tx
      .update(jobs)
      .set({ state: accepted ? 'done' : 'cancelled' })
      .where(eq(jobs.key, key));
    await tx.delete(outbox).where(eq(outbox.key, key));
  });
  if (g.selection.mode === 'manual') await host.stop(g);
}
