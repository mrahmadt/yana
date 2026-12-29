import type { StoredOAuthClientInformation } from '@modelcontextprotocol/client';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { and, asc, eq, lte, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { pluginAccounts, managedRevocations as queue } from '../db/schema';
import { ConflictException, NotFoundException } from '../errors';
import { noteError } from '../quiet-errors';
import type { SecretBox } from '../secret-box';
import { DB, SECRET_BOX } from '../tokens';
import { ManagedService } from './managed.service';
import type { SignedIn } from './sign-in';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Route = Awaited<ReturnType<ManagedService['authorization']>>;
const changed = () => new ConflictException('plugins.managedChanged');
const minute = 60_000;
const recordFailure = () => noteError('plugins', new Error('Managed credential cleanup failed'));

export async function submit(
  route: Route,
  path: '/par' | '/revoke' | '/token',
  client: StoredOAuthClientInformation,
  body: URLSearchParams,
) {
  if (!client.client_secret) throw new NotFoundException('plugins.signInEnded');
  const basic = Buffer.from(
    `${encodeURIComponent(client.client_id)}:${encodeURIComponent(client.client_secret)}`,
  ).toString('base64');
  const response = await route.request(new URL(path, route.endpoint), {
    method: 'POST',
    body,
    headers: { authorization: `Basic ${basic}` },
  });
  if (!response.ok) throw new NotFoundException('plugins.signInEnded');
  return response;
}

async function revoke(route: Route, saved: SignedIn, keep?: SignedIn) {
  const tokens = new Set([saved.tokens.refresh_token, saved.tokens.access_token]);
  // A connector can reuse a refresh token across authorizations.
  if (keep) {
    tokens.delete(keep.tokens.refresh_token);
    tokens.delete(keep.tokens.access_token);
  }
  for (const token of tokens)
    if (token) {
      const response = await submit(route, '/revoke', saved.client, new URLSearchParams({ token }));
      await response.body?.cancel();
      if (response.status !== 200 && response.status !== 204) throw changed();
    }
}

@Injectable()
export class ManagedRevocations implements OnApplicationShutdown {
  private timer?: NodeJS.Timeout;
  private checking?: Promise<void>;
  private stopping = false;
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
    @Inject(ManagedService) private readonly managed: ManagedService,
  ) {}

  start() {
    if (!this.managed.client || this.timer) return;
    this.stopping = false;
    const check = () => void this.tick().catch(recordFailure);
    this.timer = setInterval(check, minute);
    this.timer.unref();
    check();
  }
  async onApplicationShutdown() {
    this.stopping = true;
    clearInterval(this.timer);
    this.timer = undefined;
    await this.checking?.catch(() => undefined);
  }
  tick() {
    this.checking ??= this.check().finally(() => {
      this.checking = undefined;
    });
    return this.checking;
  }
  private async check() {
    const rows = await this.db
      .select({ id: queue.id })
      .from(queue)
      .where(lte(queue.retryAt, new Date()))
      .orderBy(asc(queue.retryAt))
      .limit(50);
    for (const { id } of rows) {
      if (this.stopping) break;
      await this.attempt(id);
    }
  }

  // Once persisted, an unclaimed grant is retired even after a restart.
  async track(installation: string, accountId: string | null, route: Route, exchange: (tx: Tx) => Promise<SignedIn>) {
    let issued: SignedIn | undefined;
    let keep: SignedIn | undefined;
    try {
      return await this.db.transaction(async (tx) => {
        if (accountId) {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`plugin-account:${accountId}`}))`);
          const [account] = await tx
            .select({ signIn: pluginAccounts.signIn })
            .from(pluginAccounts)
            .where(and(eq(pluginAccounts.id, accountId), eq(pluginAccounts.pluginId, installation)));
          if (!account?.signIn) throw changed();
          keep = this.box.openJson<SignedIn>(account.signIn);
        }
        // New accounts register distinct clients and cannot share tokens.
        const saved = await exchange(tx);
        issued = saved;
        const [row] = await tx
          .insert(queue)
          .values({
            installation,
            accountId,
            credential: this.box.sealJson(saved),
            retryAt: new Date(Date.now() + 2 * minute),
          })
          .returning({ id: queue.id });
        if (!row) throw changed();
        return { cleanup: row.id, signIn: saved };
      });
    } catch (error) {
      // The connector may have issued a token just before the database failed.
      if (issued) await revoke(route, issued, keep).catch(recordFailure);
      throw error;
    }
  }

  // Atomically replace the provisional cleanup with the old credential. A slow
  // handoff cannot adopt a grant the worker has already revoked.
  async accept(tx: Tx, id: string, previous?: SignedIn) {
    const unclaimed = and(eq(queue.id, id), eq(queue.failures, 0));
    const [claimed] = previous
      ? await tx
          .update(queue)
          .set({ credential: this.box.sealJson(previous), retryAt: new Date() })
          .where(unclaimed)
          .returning({ id: queue.id })
      : await tx.delete(queue).where(unclaimed).returning({ id: queue.id });
    if (!claimed) throw changed();
  }

  async attempt(id: string) {
    try {
      await this.db.transaction(async (tx) => {
        const [job] = await tx.select({ accountId: queue.accountId }).from(queue).where(eq(queue.id, id));
        if (job?.accountId)
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`plugin-account:${job.accountId}`}))`);
        const [row] = await tx.select().from(queue).where(eq(queue.id, id)).for('update');
        if (!row) return;
        try {
          const saved = this.box.openJson<SignedIn>(row.credential);
          if (saved.managed?.id !== row.installation) throw changed();
          let keep: SignedIn | undefined;
          if (row.accountId) {
            const [current] = await tx
              .select({ signIn: pluginAccounts.signIn })
              .from(pluginAccounts)
              .where(and(eq(pluginAccounts.id, row.accountId), eq(pluginAccounts.pluginId, row.installation)));
            if (current?.signIn) keep = this.box.openJson<SignedIn>(current.signIn);
          }
          const route = await this.managed.authorization(saved.managed.owner, row.installation, undefined, tx);
          await revoke(route, saved, keep);
        } catch {
          recordFailure();
          const delay = Math.min(30, 2 ** row.failures) * minute;
          await tx
            .update(queue)
            .set({ failures: row.failures + 1, retryAt: new Date(Date.now() + delay) })
            .where(eq(queue.id, id));
          return;
        }
        await tx.delete(queue).where(eq(queue.id, id));
      });
    } catch {
      // The record remains sealed. Never log a response, token or upstream error.
      recordFailure();
    }
  }

  async disconnect(tx: Tx, owner: string, installation: string, accountId: string, current: SignedIn) {
    const rows = await tx
      .select()
      .from(queue)
      .where(and(eq(queue.installation, installation), eq(queue.accountId, accountId)));
    try {
      const route = await this.managed.authorization(owner, installation, undefined, tx);
      for (const row of rows) {
        await revoke(route, this.box.openJson<SignedIn>(row.credential), current);
        await tx.delete(queue).where(eq(queue.id, row.id));
      }
      await revoke(route, current);
    } catch {
      throw changed();
    }
  }
}
