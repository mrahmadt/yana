import type { ManagedInstallation, ManagedOverview } from '@app/contracts';
import { say } from '@app/text';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { EventsClientExtension } from '@modelcontextprotocol/client/ext/events';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { and, eq, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { Agent, fetch as undiciFetch } from 'undici';
import { type ComputerClient, ComputerServiceError, computerClient } from '../computers/client';
import type { Config } from '../config';
import type { Db } from '../db';
import { managedRevocations, plugins, managedPlugins as table } from '../db/schema';
import { noteError } from '../quiet-errors';
import { revokeEvents } from '../routines/plugin-events';
import { CONFIG, DB } from '../tokens';
import { PluginCatalogService } from './catalog';
import { connectOver, HELD_CALL_MS, type Headers, type Held, ServerProblem } from './mcp';

type Installation = typeof table.$inferSelect;
type Change =
  | { action: 'pause' | 'enable' }
  | { action: 'retry' }
  | { action: 'reset'; confirmDeleteData: boolean; revision: number }
  | { action: 'upgrade'; image: string }
  | { action: 'remove'; deleteData: boolean };
const reset = { state: 'pending' as const, failures: 0, retryAt: null, revision: sql`${table.revision}+1` };
const minute = 60_000;
const authorizationPaths = new Set([
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-authorization-server',
  '/register',
  '/par',
  '/authorize',
  '/continue',
  '/token',
  '/revoke',
]);

export function managedView({
  id,
  plugin,
  image,
  desired,
  state,
  revision,
  retryAt,
}: Installation): ManagedInstallation {
  return { id, plugin, image, desired, state, revision, retryAt: retryAt?.toISOString() ?? null };
}

function nextPreviousImage(row: Installation, change: Change) {
  const replaced = row.state === 'starting' || row.state === 'running';
  if (change.action === 'pause' && replaced) return null;
  if (change.action === 'upgrade' && change.image !== row.image)
    return replaced ? row.image : (row.previousImage ?? row.image);
  return row.previousImage;
}

export function serving(row: Installation) {
  if (row.desired !== 'running') return null;
  if (row.state === 'running') return row.image;
  return row.state === 'pending' || row.state === 'failed' || row.state === 'blocked' ? row.previousImage : null;
}

@Injectable()
export class ManagedService implements OnApplicationShutdown {
  readonly client: ComputerClient | null;
  private timer?: NodeJS.Timeout;
  private soon?: NodeJS.Timeout;
  private checking?: Promise<void>;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(PluginCatalogService) private readonly catalog: PluginCatalogService,
  ) {
    this.client = config.COMPUTERS_SECRET ? computerClient(config.COMPUTERS_URL, config.COMPUTERS_SECRET) : null;
  }

  start() {
    if (!this.client || this.timer) return;
    const check = () => void this.tick().catch((error) => noteError('plugins', error));
    this.timer = setInterval(check, minute);
    this.timer.unref();
    check();
  }
  async onApplicationShutdown() {
    clearInterval(this.timer);
    this.timer = undefined;
    clearTimeout(this.soon);
    await this.checking;
  }

  private wake(delay = 0) {
    if (!this.timer) return;
    if (this.soon && delay) return;
    clearTimeout(this.soon);
    this.soon = setTimeout(() => {
      this.soon = undefined;
      if (this.checking) this.wake(1000);
      else void this.tick().catch((error) => noteError('plugins', error));
    }, delay);
    this.soon.unref();
  }

  private approved(plugin: string, image: string) {
    return this.configured && !this.catalog.managedBlocked(image) && this.catalog.managedPackage(plugin, image);
  }

  private get configured() {
    return !!this.client && this.config.COMPUTERS_NETWORK === 'restricted';
  }

  async overview(owner: string): Promise<ManagedOverview> {
    if (this.configured) await this.catalog.read();
    const rows = await this.db.select().from(table).where(eq(table.userId, owner));
    return {
      configured: this.configured,
      catalog: this.configured
        ? this.catalog.managedListings().map(({ managed, ...listing }) => ({
            ...listing,
            version: managed.version,
            image: managed.packages[0].identifier,
          }))
        : [],
      installations: rows.map(managedView),
    };
  }

  async get(owner: string, id: string, db: Pick<Db, 'select'> = this.db) {
    const [row] = await db
      .select()
      .from(table)
      .where(and(eq(table.userId, owner), eq(table.id, id)));
    return row ?? null;
  }

  async install(owner: string, plugin: string, image: string) {
    if (!this.approved(plugin, image)) return null;
    const [made] = await this.db
      .insert(table)
      .values({ owner, userId: owner, plugin, image })
      .onConflictDoNothing()
      .returning();
    if (made) {
      this.wake();
      return made;
    }
    const [existing] = await this.db
      .select()
      .from(table)
      .where(and(eq(table.userId, owner), eq(table.plugin, plugin)));
    if (!existing || existing.desired === 'delete') return null;
    if (existing.state !== 'retained')
      return existing.image === image && existing.desired !== 'retain' ? existing : null;
    const [row] = await this.db
      .update(table)
      .set({ ...reset, desired: 'running', image, previousImage: null })
      .where(and(eq(table.id, existing.id), eq(table.userId, owner), eq(table.revision, existing.revision)))
      .returning();
    if (row) this.wake();
    return row ?? null;
  }

  async change(owner: string, id: string, change: Change & { revision?: number }) {
    const old = await this.get(owner, id);
    if (change.revision !== undefined && change.revision !== old?.revision) return null;
    if (!old || old.desired === 'delete' || (old.desired === 'retain' && change.action !== 'remove')) return null;
    if (change.action === 'retry' || change.action === 'reset') {
      const client = this.client;
      if (!client || old.state !== 'attention' || !this.approved(old.plugin, old.image)) return null;
      if (change.action === 'reset' && (change.confirmDeleteData !== true || change.revision !== old.revision))
        return null;
      // Never queue a destructive confirmation for replay. Serialize the owner's choice
      // against other actions and keep the failed release stopped until cleanup succeeds.
      const updated = await this.db.transaction(async (tx) => {
        const [claimed] = await tx
          .update(table)
          .set({ ...reset, desired: 'running', previousImage: change.action === 'reset' ? null : old.previousImage })
          .where(
            and(
              eq(table.id, id),
              eq(table.userId, owner),
              eq(table.revision, old.revision),
              eq(table.state, 'attention'),
            ),
          )
          .returning();
        if (!claimed) return null;
        await client.managed(id, {
          action: 'remove',
          owner,
          plugin: old.plugin,
          deleteData: change.action === 'reset',
        });
        if (change.action === 'reset') {
          await revokeEvents(tx, owner, id);
          await tx.delete(managedRevocations).where(eq(managedRevocations.installation, id));
          await tx
            .delete(plugins)
            .where(and(eq(plugins.id, id), eq(plugins.userId, owner), eq(plugins.source, `managed:${id}`)));
        }
        return claimed;
      });
      if (updated) this.wake();
      return updated;
    }
    // A corrected release can replace the stopped container using the same volume.
    if (
      old.state === 'attention' &&
      change.action !== 'remove' &&
      !(change.action === 'upgrade' && change.image !== old.image)
    )
      return null;
    const image = change.action === 'upgrade' ? change.image : old.image;
    const desired =
      change.action === 'remove'
        ? change.deleteData
          ? 'delete'
          : 'retain'
        : change.action === 'pause'
          ? 'paused'
          : change.action === 'enable'
            ? 'running'
            : old.desired;
    if (desired === old.desired && image === old.image && old.state !== 'failed' && old.state !== 'blocked') return old;
    if ((change.action === 'upgrade' || change.action === 'enable') && !this.approved(old.plugin, image)) return null;
    const [row] = await this.db
      .update(table)
      .set({
        ...reset,
        image,
        desired,
        previousImage: nextPreviousImage(old, change),
      })
      .where(and(eq(table.id, id), eq(table.userId, owner), eq(table.revision, old.revision)))
      .returning();
    if (row) this.wake();
    return row ?? null;
  }

  // Account credentials travel inside the tunnel. Only the outer upgrade carries the manager secret.
  authorization(owner: string, id: string, revision?: number, db?: Pick<Db, 'select'>) {
    return this.route(owner, id, true, revision, db);
  }

  monitoring(owner: string, id: string, revision: number) {
    return this.route(owner, id, false, revision);
  }

  private async route(owner: string, id: string, authorization: boolean, expected?: number, db?: Pick<Db, 'select'>) {
    const client = this.client;
    const row = await this.get(owner, id, db);
    const unavailable = () =>
      new ServerProblem('unreachable', row ? say('plugins.unreachable', { server: row.plugin }) : say('plugins.gone'));
    const image = row && serving(row);
    if (
      !client ||
      !row ||
      !image ||
      (expected !== undefined && (row.revision !== expected || row.state !== 'running')) ||
      this.catalog.managedBlocked(image) ||
      this.config.COMPUTERS_NETWORK !== 'restricted'
    )
      throw unavailable();
    const { plugin, revision } = row;
    const { port, state, image: actual } = await client.managed(id, { action: 'status', owner, plugin });
    if (
      state !== 'running' ||
      actual !== image ||
      !port ||
      !/^\d{4,5}$/.test(port) ||
      Number(port) < 1024 ||
      Number(port) > 65535
    )
      throw unavailable();
    const endpoint = new URL(`http://127.0.0.1:${port}/mcp`);
    const request: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const target = new URL(url);
      if (
        authorization
          ? target.origin !== endpoint.origin ||
            target.username ||
            target.password ||
            !authorizationPaths.has(target.pathname)
          : url !== endpoint.href
      )
        throw unavailable();
      const current = await this.get(owner, id, db);
      if (
        !this.configured ||
        current?.revision !== revision ||
        serving(current) !== image ||
        this.catalog.managedBlocked(image)
      )
        throw unavailable();
      const dispatcher = new Agent({
        bodyTimeout: HELD_CALL_MS,
        headersTimeout: HELD_CALL_MS,
        connect: (_options, done) => {
          void client.managedStream(id, { owner, plugin, image }).then(
            (socket) => done(null, socket),
            () => done(unavailable(), null),
          );
        },
      });
      try {
        const manual = authorization && (target.pathname === '/authorize' || target.pathname === '/continue');
        const response = await undiciFetch(url, {
          ...init,
          dispatcher,
          redirect: manual ? 'manual' : 'error',
          ...(authorization && { signal: AbortSignal.timeout(15000) }),
        } as never);
        return new Response(response.body as ConstructorParameters<typeof Response>[0], {
          status: response.status,
          headers: [...response.headers],
        });
      } finally {
        void dispatcher.close().catch(() => {});
      }
    };
    return { endpoint, request, revision, image, plugin };
  }

  async connect(
    owner: string,
    id: string,
    headers: Headers,
    signal?: AbortSignal,
    held?: Held,
    refused?: () => Promise<never>,
    events?: EventsClientExtension,
  ) {
    const { endpoint, request } = await this.route(owner, id, false);
    const authenticated: typeof fetch = async (input, init) => {
      const response = await request(input, init);
      if (response.status === 401 && refused) {
        await response.body?.cancel();
        return refused();
      }
      return response;
    };
    return connectOver(
      async () => new StreamableHTTPClientTransport(endpoint, { fetch: authenticated, requestInit: { headers } }),
      { signal, held, events },
    );
  }

  tick() {
    this.checking ??= this.check().finally(() => {
      this.checking = undefined;
    });
    return this.checking;
  }

  private async check() {
    if (!this.client) return;
    const rows = await this.db
      .select()
      .from(table)
      .where(
        and(
          or(isNull(table.retryAt), lte(table.retryAt, new Date())),
          or(
            isNull(table.userId),
            and(
              ne(table.state, 'retained'),
              ne(table.state, 'blocked'),
              ne(table.state, 'paused'),
              ne(table.state, 'attention'),
            ),
          ),
        ),
      );
    for (const row of rows) await this.reconcile(row, this.client);
  }

  private async reconcile(row: Installation, client: ComputerClient) {
    // Never let a slow manager reply overwrite a newer pause, deletion or release choice.
    const same = and(
      eq(table.id, row.id),
      eq(table.revision, row.revision),
      row.userId ? eq(table.userId, row.userId) : isNull(table.userId),
    );
    const { id, owner, plugin, image } = row;
    const call = client.managed;
    const desired = row.userId ? row.desired : 'delete';
    let state: Installation['state'];
    let previousImage = row.previousImage;
    try {
      if (desired === 'delete' || desired === 'retain') {
        await call(id, { action: 'remove', owner, plugin, deleteData: desired === 'delete' });
        if (desired === 'delete') {
          await this.db.transaction(async (tx) => {
            const [removed] = await tx.delete(table).where(same).returning({ id: table.id });
            if (removed) await revokeEvents(tx, owner, id);
            if (removed)
              await tx
                .delete(plugins)
                .where(and(eq(plugins.id, id), eq(plugins.userId, owner), eq(plugins.source, `managed:${id}`)));
          });
          return;
        }
        state = 'retained';
        previousImage = null;
      } else if (desired === 'paused') {
        await call(id, { action: 'stop', owner, plugin });
        state = 'paused';
      } else {
        const status = await call(id, { action: 'status', owner, plugin });
        if (this.catalog.managedBlocked(image)) {
          if (status.state === 'running' && status.image === image) await call(id, { action: 'stop', owner, plugin });
          throw new ComputerServiceError('blocked', 'blocked');
        }
        if (
          row.previousImage &&
          ((status.state === 'stopped' && status.image === image) ||
            ((row.state === 'starting' || row.state === 'running') && status.state === 'absent'))
        ) {
          state = 'attention';
        } else if (status.state === 'running' && status.image === image) {
          if (status.health === 'unhealthy') {
            await call(id, { action: 'stop', owner, plugin });
            if (!row.previousImage) throw new ComputerServiceError('not-ready', 'unhealthy');
            state = 'attention';
          } else {
            state = status.health === 'starting' ? 'starting' : 'running';
            // Without a health probe, an early status can precede a failed data migration.
            // Keep watching through the next check before treating an exit as an ordinary crash.
            if (status.health === 'healthy' || (state === 'running' && row.state === 'running')) previousImage = null;
          }
        } else {
          if (!this.approved(plugin, image)) throw new ComputerServiceError('image', 'unlisted');
          if (row.state === 'starting' || row.state === 'running') throw new ComputerServiceError('asleep', 'exited');
          if ((await this.get(owner, id))?.revision !== row.revision) return;
          try {
            await call(id, { action: 'ensure', owner, plugin, image });
          } catch (error) {
            if (!row.previousImage || !(error instanceof ComputerServiceError) || error.code !== 'docker') throw error;
            const after = await call(id, { action: 'status', owner, plugin });
            if (after.state === 'absent' || (after.state === 'stopped' && after.image === image)) {
              await this.db.update(table).set({ state: 'attention', retryAt: null }).where(same);
              return;
            }
            throw error;
          }
          // Only a later status can establish that the process stayed alive.
          state = 'starting';
          this.wake(2000);
        }
      }
    } catch (error) {
      // Losing contact is not evidence that an active process stopped. Pending owner
      // requests, however, need a visible failure and the ordinary retry delay.
      if (
        (row.state === 'running' || row.state === 'starting') &&
        error instanceof ComputerServiceError &&
        (error.code === 'unreachable' || error.code === 'secret')
      )
        return;
      const blocked = error instanceof ComputerServiceError && error.code === 'blocked' && desired === 'running';
      const delay = minute * Math.min(60, 2 ** row.failures);
      await this.db
        .update(table)
        .set({
          state: blocked ? 'blocked' : 'failed',
          failures: row.failures + 1,
          retryAt: blocked ? null : new Date(Date.now() + delay),
        })
        .where(same);
      return;
    }
    if (state !== row.state || previousImage !== row.previousImage)
      await this.db
        .update(table)
        .set({
          state,
          retryAt: null,
          failures: state === 'starting' ? row.failures : 0,
          previousImage,
        })
        .where(same);
  }
}
