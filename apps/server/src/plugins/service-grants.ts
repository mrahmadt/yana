import { randomUUID } from 'node:crypto';
import {
  SPEECH_SERVICE,
  type SpeechAccount,
  type SpeechConsent,
  type SpeechModel,
  type SpeechOverview,
  type SpeechSettings,
} from '@app/contracts';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import type { Db } from '../db';
import {
  speechGrants as grants,
  speechJobs as jobs,
  pluginAccounts,
  speechPolicy as policy,
  speechOutbox,
} from '../db/schema';
import { ConflictException, NotFoundException } from '../errors';
import type { SecretBox } from '../secret-box';
import { DB, SECRET_BOX } from '../tokens';
import { ManagedService } from './managed.service';
import { ServiceClient, type ServiceKey, type Target } from './service-client';
import { processSpeech } from './service-jobs';

export type Grant = typeof grants.$inferSelect;
export type Policy = typeof policy.$inferSelect;
const changed = () => new ConflictException('plugins.managedChanged');
const unavailable = () => new ConflictException('plugins.managedUnavailable');

// The admin's dictation model. Tests replace it.
@Injectable()
export class SpeechProvider {
  constructor(@Inject(AiService) private readonly ai: AiService) {}
  model(): Promise<SpeechModel | null> {
    return this.ai.speechModel();
  }
  // Refuses when the admin chose another model meanwhile: the person allowed this one.
  transcribe(model: SpeechModel, bytes: Buffer, signal: AbortSignal): Promise<string> {
    return this.ai.dictate(new Uint8Array(bytes), { id: model.id, signal });
  }
}
const same = (a?: SpeechModel | null, b?: SpeechModel | null) =>
  !!a && !!b && a.id === b.id && a.destination === b.destination;

export async function usage(db: Pick<Db, 'select'>, month: string, account?: string) {
  const [totals] = await db
    .select({
      usedMs: sql<number>`coalesce(sum(${jobs.durationMs}),0)`.mapWith(Number),
      uncertain: sql<number>`count(*) filter(where ${jobs.state}='uncertain')`.mapWith(Number),
    })
    .from(jobs)
    .where(and(eq(jobs.month, month), account ? eq(jobs.account, account) : undefined));
  return totals ?? { usedMs: 0, uncertain: 0 };
}
export const month = () => new Date().toISOString().slice(0, 7);

@Injectable()
export class SpeechService implements OnApplicationShutdown {
  private active?: Promise<void>;
  private readonly abort = new AbortController();
  // After the provider refused: until then no recording is sent.
  pausedUntil = 0;
  private readonly running = new Map<string, AbortController>();
  private readonly timer = setInterval(() => void this.sweep().catch(() => {}), 60000).unref();
  constructor(
    @Inject(DB) readonly db: Db,
    @Inject(SECRET_BOX) readonly box: SecretBox,
    @Inject(ManagedService) readonly managed: ManagedService,
    @Inject(ServiceClient) readonly peer: ServiceClient,
    @Inject(SpeechProvider) readonly provider: SpeechProvider,
  ) {}
  async onApplicationShutdown() {
    clearInterval(this.timer);
    this.abort.abort();
    await this.active?.catch(() => {});
  }
  async config() {
    return (await this.db.select().from(policy).where(eq(policy.id, 1)))[0];
  }
  async enabled(p?: Policy) {
    return !!p?.enabled && same(p.model, await this.provider.model());
  }
  async overview(): Promise<SpeechOverview> {
    const p = await this.config();
    return {
      version: p?.version ?? null,
      enabled: await this.enabled(p),
      model: await this.provider.model(),
      minutes: p?.minutes ?? 60,
      ...(await usage(this.db, month())),
    };
  }
  async configure(input: SpeechSettings) {
    const model = await this.provider.model();
    if (input.enabled && !model) throw changed();
    // What people allowed holds for a new limit. Turning it off, or another destination, asks them again.
    const old = await this.config();
    const kept = input.enabled && !!old?.enabled && old.version === input.version && same(old.model, model);
    const values = { ...input, model, version: kept ? old.version : randomUUID() };
    await this.db.transaction(async (tx) => {
      const [saved] = input.version
        ? await tx
            .update(policy)
            .set(values)
            .where(and(eq(policy.id, 1), eq(policy.version, input.version)))
            .returning()
        : await tx.insert(policy).values(values).onConflictDoNothing().returning();
      if (!saved) throw changed();
      if (kept) return;
      await tx.update(grants).set({ revoking: true });
      await tx.delete(speechOutbox);
    });
    if (kept) return this.overview();
    for (const [version, controller] of this.running) if (version.startsWith(`${input.version}:`)) controller.abort();
    return this.overview();
  }
  private async source(t: Target) {
    const row = await this.managed.get(t.owner, t.installation);
    const [account] = await this.db
      .select({ signed: sql<boolean>`${pluginAccounts.signIn} is not null`, dead: pluginAccounts.needsSignIn })
      .from(pluginAccounts)
      .where(
        and(
          eq(pluginAccounts.pluginId, t.installation),
          eq(pluginAccounts.id, t.account),
          eq(pluginAccounts.installationOnly, false),
        ),
      );
    if (row?.policy.access !== 'linked' || !account) throw new NotFoundException('plugins.accountGone');
    const allowed =
      account.signed &&
      !account.dead &&
      row.desired === 'running' &&
      row.state === 'running' &&
      !!row.policy.hostServices?.optional?.includes(SPEECH_SERVICE);
    return { row, allowed };
  }
  async account(t: Target): Promise<SpeechAccount> {
    const { row, allowed } = await this.source(t);
    const p = await this.config();
    const [grant] = await this.db.select().from(grants).where(eq(grants.account, t.account));
    const available =
      allowed &&
      (await this.enabled(p)) &&
      !grant?.revoking &&
      (await this.peer.supports(t, row.revision).catch(() => false));
    return {
      available,
      mode: grant && !grant.revoking && grant.version === p?.version ? grant.selection.mode : 'off',
      version: p?.version ?? null,
      revision: row.revision,
      generation: grant?.generation ?? null,
      model: p?.model ?? null,
      minutes: p?.minutes ?? 0,
      // The limit is the server's, so are the minutes; the failures are the person's own.
      usedMs: (await usage(this.db, month())).usedMs,
      uncertain: (await usage(this.db, month(), t.account)).uncertain,
    };
  }
  async choices(t: Target, input: { kind: 'rooms' | 'notes'; cursor?: string }) {
    const state = await this.account(t);
    if (!state.available) throw changed();
    return this.peer.choices(t, state.revision, input).catch(() => {
      throw unavailable();
    });
  }
  async consent(t: Target, input: SpeechConsent) {
    const { row, allowed } = await this.source(t);
    const [old] = await this.db.select().from(grants).where(eq(grants.account, t.account));
    if ((old?.generation ?? null) !== input.generation) throw changed();
    const { selection } = input;
    if (selection.mode === 'off') {
      if (old) await this.stop(old);
      return this.account(t);
    }
    if (old || !allowed || input.revision !== row.revision) throw changed();
    const p = await this.config();
    if (
      !p ||
      !(await this.enabled(p)) ||
      input.version !== p.version ||
      !(await this.peer.supports(t, row.revision).catch(() => false))
    )
      throw changed();
    const since = new Date();
    // Record cleanup before the remote commit. An interrupted exchange leaves
    // a disabled row, which prevents replacement until cleanup succeeds.
    const generation = randomUUID();
    const [intent] = await this.db
      .insert(grants)
      .values({
        ...t,
        version: p.version,
        generation,
        since,
        selection,
        credential: this.box.sealJson(null),
        revoking: true,
      })
      .onConflictDoNothing()
      .returning();
    if (!intent) throw changed();
    const match = and(eq(grants.account, t.account), eq(grants.generation, generation));
    const [saved] = await this.db.transaction(async (tx) => {
      const [current] = await tx.select().from(policy).where(eq(policy.id, 1)).for('share');
      if (current?.version !== p.version || !(await tx.select().from(grants).where(match).for('update')).length)
        throw changed();
      const key = await this.peer.issue(t, row.revision, { selection, since: since.getTime() }).catch(() => {
        throw unavailable();
      });
      return tx
        .update(grants)
        .set({ credential: this.box.sealJson(key), revoking: false })
        .where(match)
        .returning();
    });
    if (!saved || saved.revoking) throw changed();
    if (selection.mode === 'manual') void this.sweep().catch(() => {});
    return this.account(t);
  }
  async stop(g: Grant) {
    const match = and(eq(grants.account, g.account), eq(grants.generation, g.generation));
    const [row] = await this.db.transaction(async (tx) => {
      const result = await tx
        .update(grants)
        .set({ revoking: true })
        .where(g.revoking ? and(match, eq(grants.revoking, true)) : match)
        .returning();
      if (result.length) await tx.delete(speechOutbox).where(eq(speechOutbox.account, g.account));
      return result;
    });
    if (!row) return;
    this.running.get(`${g.version}:${g.generation}`)?.abort();
    const install = await this.managed.get(g.owner, g.installation);
    if (install?.state !== 'running') return;
    try {
      const key = this.box.openJson<ServiceKey | null>(row.credential);
      if (!key) {
        // Serialize cancellation with any new activation, including when two
        // workers concurrently recover the same abandoned exchange.
        await this.db.transaction(async (tx) => {
          if (!(await tx.select().from(grants).where(match).for('update')).length) return;
          await this.peer.cancel(g, install.revision);
          await tx.delete(grants).where(match);
        });
        return;
      }
      await this.peer.revoke({ ...g, revision: install.revision, key });
    } catch {
      return;
    }
    await this.db.delete(grants).where(match);
  }
  async authorized(g: Grant, revision: number) {
    if (this.abort.signal.aborted) return false;
    const { row, allowed } = await this.source(g);
    const p = await this.config();
    if (!allowed || row.revision !== revision || !(await this.enabled(p)) || p?.version !== g.version) return false;
    const [current] = await this.db
      .select({ id: grants.account })
      .from(grants)
      .where(and(eq(grants.account, g.account), eq(grants.generation, g.generation), eq(grants.revoking, false)));
    return !!current;
  }
  sweep() {
    this.active ??= this.run().finally(() => {
      this.active = undefined;
    });
    return this.active;
  }
  private async run() {
    const rows = await this.db.select().from(grants);
    for (const g of rows) {
      if (this.abort.signal.aborted) return;
      try {
        const { row } = await this.source(g);
        const p = await this.config();
        if (g.revoking || !p || p.version !== g.version) {
          await this.stop(g);
          continue;
        }
        if (!(await this.authorized(g, row.revision))) continue;
        const credential = this.box.openJson<ServiceKey & { cursor?: string }>(g.credential);
        const access = {
          owner: g.owner,
          installation: g.installation,
          account: g.account,
          revision: row.revision,
          key: credential,
        };
        // Finish acknowledgements can be lost after removal from the peer's queue.
        const out = await this.db.select().from(speechOutbox).where(eq(speechOutbox.account, g.account)).limit(25);
        const retries = out.map(
          (item) => this.box.openJson<{ job: import('./service-client').SpeechJob }>(item.sealed).job,
        );
        const controller = new AbortController();
        const key = `${g.version}:${g.generation}`;
        this.running.set(key, controller);
        try {
          const signal = AbortSignal.any([this.abort.signal, controller.signal]);
          const process = async (job: import('./service-client').SpeechJob) => {
            if (!signal.aborted && (await this.authorized(g, row.revision)))
              await processSpeech(this, g, p, access, job, signal).catch(() => {});
          };
          for (const job of retries) await process(job);
          if (signal.aborted) continue;
          const { jobs: queued, hasMore } = await this.peer.pending(access, credential.cursor);
          const cursor = hasMore ? queued.at(-1)?.id : undefined;
          if (cursor !== credential.cursor)
            await this.db
              .update(grants)
              .set({ credential: this.box.sealJson({ ...credential, cursor }) })
              .where(
                and(eq(grants.account, g.account), eq(grants.generation, g.generation), eq(grants.revoking, false)),
              );
          if (!queued.length && !retries.length && g.selection.mode === 'manual') await this.stop(g);
          for (const job of queued)
            if (!retries.some((r) => r.id === job.id && r.revision === job.revision)) await process(job);
        } finally {
          this.running.delete(key);
        }
      } catch {
        /* An offline account must not block other accounts. */
      }
    }
  }
}
