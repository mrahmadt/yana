import { isDeepStrictEqual } from 'node:util';
import {
  type ManagedInstallation,
  type ManagedOverview,
  type ManagedPolicy,
  managedPolicy,
  type SkillInput,
  sameManagedPolicy,
} from '@app/contracts';
import { say } from '@app/text';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { EventsClientExtension } from '@modelcontextprotocol/client/ext/events';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { and, eq, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { Agent, fetch as undiciFetch } from 'undici';
import { type ComputerClient, ComputerServiceError, computerClient } from '../computers/client';
import type { Config } from '../config';
import type { Db } from '../db';
import { managedRevocations, pluginConfiguration, plugins, managedPlugins as table } from '../db/schema';
import { ServiceUnavailableException } from '../errors';
import { noteError } from '../quiet-errors';
import { revokeEvents } from '../routines/plugin-events';
import { CONFIG, DB } from '../tokens';
import { PluginCatalogService } from './catalog';
import { GitHubProblem } from './github';
import { clearKeyPermissions, sameCredentialBinding } from './managed-binding';
import { managedCompanion } from './managed-companion';
import { materializeInstallation } from './managed-materialization';
import { discoverStatus } from './managed-status';
import {
  type Access,
  connectOver,
  HELD_CALL_MS,
  type Headers,
  type Held,
  readManagedTools,
  ServerProblem,
} from './mcp';

type Installation = typeof table.$inferSelect;
type Change =
  | { action: 'pause' | 'enable' }
  | { action: 'retry' }
  | { action: 'reset'; confirmDeleteData: boolean; revision: number }
  | { action: 'upgrade'; image: string; reviewed?: SkillInput[] }
  | { action: 'remove'; deleteData: boolean };
const reset = {
  state: 'pending' as const,
  failures: 0,
  retryAt: null,
  revision: sql`${table.revision}+1`,
  statusSupport: null,
  statusCheckedAt: null,
};
const clearKey = {
  credential: null,
  credentialRejected: false,
  credentialRevision: sql`${table.credentialRevision}+1`,
};
const linked: ManagedPolicy = { access: 'linked' };
const discoveryMethods = new Set([
  'server/discover',
  'initialize',
  'notifications/initialized',
  'notifications/cancelled',
  'ping',
  'tools/list',
]);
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

export function managedView(row: Installation): ManagedInstallation {
  const { id, plugin, image, desired, state, revision, retryAt, credential, credentialRejected, credentialRevision } =
    row;
  const policy = servingPolicy(row) ?? row.previousPolicy ?? row.policy;
  return {
    id,
    plugin,
    image,
    desired,
    state,
    revision,
    retryAt: retryAt?.toISOString() ?? null,
    policy,
    ...(policy.settings && {
      credentialRevision,
      canSaveKey: (desired === 'running' || desired === 'paused') && sameCredentialBinding(policy, row.policy),
      keyState: !credential ? 'missing' : credentialRejected ? 'rejected' : 'saved',
    }),
  };
}

function nextPreviousImage(row: Installation, change: Change) {
  const replaced = row.state === 'starting' || row.state === 'running';
  if (change.action === 'pause' && replaced) return null;
  // Only a confirmed installation may serve with the stored grants. A
  // second upgrade cannot authorize a candidate still awaiting discovery.
  if (change.action === 'upgrade' && row.policy.access === 'installation' && row.state !== 'running')
    return row.previousImage;
  if (change.action === 'upgrade' && change.image !== row.image)
    return replaced ? row.image : (row.previousImage ?? row.image);
  return row.previousImage;
}

export function serving(row: Pick<Installation, 'desired' | 'state' | 'image' | 'previousImage'>) {
  if (row.desired !== 'running') return null;
  if (row.state === 'running') return row.image;
  return row.state === 'pending' || row.state === 'failed' || row.state === 'blocked' ? row.previousImage : null;
}

export function servingPolicy(row: Installation) {
  if (!serving(row)) return null;
  return row.state === 'running'
    ? row.policy
    : (row.previousPolicy ?? (row.policy.access === 'linked' ? linked : null));
}

function compatible(row: Installation, image: string, policy: ManagedPolicy) {
  return (
    row.policy.access === policy.access &&
    (image !== row.image || sameManagedPolicy(row.policy, policy)) &&
    (image !== row.previousImage || sameManagedPolicy(row.previousPolicy ?? row.policy, policy))
  );
}

@Injectable()
export class ManagedService implements OnApplicationShutdown {
  readonly client: ComputerClient | null;
  private timer?: NodeJS.Timeout;
  private soon?: NodeJS.Timeout;
  private checking?: Promise<void>;
  // Called after each check of the timer.
  checked?: () => void;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(PluginCatalogService) private readonly catalog: PluginCatalogService,
  ) {
    this.client = config.COMPUTERS_SECRET ? computerClient(config.COMPUTERS_URL, config.COMPUTERS_SECRET) : null;
  }

  start() {
    if (!this.client || this.timer) return;
    this.timer = setInterval(() => this.checkNow(), minute);
    this.timer.unref();
    this.checkNow();
  }
  async onApplicationShutdown() {
    clearInterval(this.timer);
    this.timer = undefined;
    clearTimeout(this.soon);
    await this.checking;
  }

  private checkNow() {
    void this.tick()
      .then(() => this.checked?.())
      .catch((error) => noteError('plugins', error));
  }

  private wake(delay = 0) {
    if (!this.timer) return;
    if (this.soon && delay) return;
    clearTimeout(this.soon);
    this.soon = setTimeout(() => {
      this.soon = undefined;
      if (this.checking) this.wake(1000);
      else this.checkNow();
    }, delay);
    this.soon.unref();
  }

  private approved(plugin: string, image: string, expected?: ManagedPolicy) {
    if (!this.configured || this.catalog.managedBlocked(image)) return null;
    const entry = this.catalog.managedPackage(plugin, image);
    if (!entry || entry.hostServices?.required?.length) return null;
    const policy =
      entry.access || entry.hostServices || entry.configuration || entry.pairingWarning ? managedPolicy(entry) : linked;
    return expected && !sameManagedPolicy(expected, policy) ? null : policy;
  }

  // A release that left the catalog, mostly for a newer one, stays usable where it is installed until it is blocked.
  private kept(plugin: string, image: string) {
    return this.configured && !this.catalog.managedBlocked(image) && !this.catalog.managedPackage(plugin, image);
  }

  async preview(plugin: string, image: string) {
    const policy = this.approved(plugin, image);
    if (!policy) return null;
    if (!policy.companion) return { policy, skills: [] };
    const skills = await managedCompanion(policy.companion).catch((error) => {
      if (!(error instanceof GitHubProblem)) throw error;
      if (error.message === 'plugins.managedUnavailable')
        throw new ServiceUnavailableException('plugins.managedUnavailable');
      return null;
    });
    return skills && this.approved(plugin, image, policy) ? { policy, skills } : null;
  }

  private async stage(plugin: string, image: string, reviewed?: SkillInput[]) {
    const preview = await this.preview(plugin, image);
    if (!preview || !isDeepStrictEqual(preview.skills, reviewed ?? [])) return null;
    return { policy: preview.policy, companionSkills: preview.policy.companion ? preview.skills : null };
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
            policy: managedPolicy({ ...listing, managed }),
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

  async install(owner: string, plugin: string, image: string, reviewed?: SkillInput[]) {
    const staged = await this.stage(plugin, image, reviewed);
    if (!staged) return null;
    const [made] = await this.db
      .insert(table)
      .values({ owner, userId: owner, plugin, image, ...staged })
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
    if (!existing || existing.desired === 'delete' || !compatible(existing, image, staged.policy)) return null;
    if (existing.state !== 'retained')
      return existing.image === image && existing.desired !== 'retain' ? existing : null;
    const [row] = await this.db
      .update(table)
      .set({ ...reset, desired: 'running', image, previousImage: null, previousPolicy: null, ...staged })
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
      if (!client || old.state !== 'attention' || !this.approved(old.plugin, old.image, old.policy)) return null;
      if (change.action === 'reset' && (change.confirmDeleteData !== true || change.revision !== old.revision))
        return null;
      // Never queue a destructive confirmation for replay. Serialize the owner's choice
      // against other actions and keep the failed release stopped until cleanup succeeds.
      const updated = await this.db.transaction(async (tx) => {
        const [claimed] = await tx
          .update(table)
          .set({
            ...reset,
            desired: 'running',
            ...(change.action === 'reset' && { previousImage: null, previousPolicy: null, ...clearKey }),
          })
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
          await tx.delete(pluginConfiguration).where(eq(pluginConfiguration.installation, id));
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
    const staged = change.action === 'upgrade' ? await this.stage(old.plugin, image, change.reviewed) : null;
    if (change.action === 'upgrade' && (!staged || !compatible(old, image, staged.policy))) return null;
    if (change.action === 'enable' && !this.approved(old.plugin, image, old.policy) && !this.kept(old.plugin, image))
      return null;
    if (desired === old.desired && image === old.image && old.state !== 'failed' && old.state !== 'blocked') return old;
    const previousImage = nextPreviousImage(old, change);
    // Restore can discard the old container pin. Keep its policy until we
    // compare the staged guidance and credential recipient on activation.
    const previousPolicy = image !== old.image ? (old.previousPolicy ?? old.policy) : old.previousPolicy;
    const [row] = await this.db
      .update(table)
      .set({
        ...reset,
        image,
        desired,
        previousImage,
        previousPolicy,
        ...staged,
        ...(change.action === 'remove' && { ...clearKey, companionSkills: null }),
      })
      .where(
        and(eq(table.id, id), eq(table.userId, owner), eq(table.revision, old.revision), eq(table.state, old.state)),
      )
      .returning();
    if (row) this.wake();
    return row ?? null;
  }

  // Account credentials travel inside the tunnel. Only the outer upgrade carries the manager secret.
  authorization(owner: string, id: string, revision?: number, db?: Pick<Db, 'select'>) {
    return this.route(owner, id, 'authorization', revision, db);
  }

  private readonly statusRequests = new Map<string, Promise<boolean>>();

  async recordSupport(owner: string, id: string, revision: number, supported: boolean | null) {
    const [saved] = await this.db
      .update(table)
      .set({ statusSupport: supported, statusCheckedAt: new Date() })
      .where(
        and(
          eq(table.id, id),
          eq(table.owner, owner),
          eq(table.revision, revision),
          eq(table.state, 'running'),
          supported === null ? isNull(table.statusSupport) : undefined,
        ),
      )
      .returning({ id: table.id });
    return !!saved && supported === true;
  }

  async statusSupport(owner: string, id: string) {
    const row = await this.get(owner, id);
    if (row?.policy.access !== 'linked') return null;
    const { revision } = row;
    if (row.state !== 'running' || row.desired !== 'running' || this.catalog.managedBlocked(row.image))
      return { revision, supported: false };
    if (row.statusSupport !== null || (row.statusCheckedAt && Date.now() - row.statusCheckedAt.getTime() < 60000))
      return { revision, supported: row.statusSupport === true };
    const key = `${id}:${revision}`;
    let pending = this.statusRequests.get(key);
    if (!pending) {
      pending = this.authorization(owner, id, revision)
        .then((route) => discoverStatus(route.endpoint, route.request))
        .catch(() => null)
        .then((supported) => this.recordSupport(owner, id, revision, supported))
        .finally(() => this.statusRequests.delete(key));
      this.statusRequests.set(key, pending);
    }
    return { revision, supported: await pending };
  }

  monitoring(owner: string, id: string, revision: number) {
    return this.route(owner, id, 'linked', revision);
  }

  installationRoute(owner: string, id: string) {
    return this.route(owner, id, 'installation');
  }

  private async route(
    owner: string,
    id: string,
    mode: 'authorization' | 'linked' | 'installation' | 'discovery',
    expected?: number,
    db?: Pick<Db, 'select'>,
  ) {
    const authorization = mode === 'authorization';
    const discovery = mode === 'discovery';
    const access = discovery || mode === 'installation' ? 'installation' : 'linked';
    const client = this.client;
    const row = await this.get(owner, id, db);
    const unavailable = () =>
      new ServerProblem('unreachable', row ? say('plugins.unreachable', { server: row.plugin }) : say('plugins.gone'));
    const image = row && (discovery ? row.image : serving(row));
    if (
      !client ||
      !row ||
      row.owner !== owner ||
      !image ||
      row.desired !== 'running' ||
      (discovery ? row.policy : servingPolicy(row))?.access !== access ||
      (expected !== undefined && (row.revision !== expected || (!discovery && row.state !== 'running'))) ||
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
        current.owner !== owner ||
        current.desired !== 'running' ||
        (discovery ? current.image : serving(current)) !== image ||
        (discovery ? current.policy : servingPolicy(current))?.access !== access ||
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
    const { endpoint, request } = await this.route(owner, id, 'linked');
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

  discoveryAccess(owner: string, id: string): Access {
    return {
      headers: {},
      managed: async (signal) => this.discoveryClient(await this.installationRoute(owner, id), signal),
    };
  }

  private discoveryClient({ endpoint, request }: { endpoint: URL; request: typeof fetch }, outer?: AbortSignal) {
    const timeout = AbortSignal.timeout(15000);
    const signal = outer ? AbortSignal.any([timeout, outer]) : timeout;
    const list: typeof fetch = async (input, init) => {
      if (init?.method === 'POST' && typeof init.body === 'string') {
        if (!discoveryMethods.has(JSON.parse(init.body)?.method))
          throw new ServerProblem('unreachable', say('plugins.gone'));
      } else if ((init?.method !== 'GET' && init?.method !== 'DELETE') || init.body != null)
        throw new ServerProblem('unreachable', say('plugins.gone'));
      return request(input, { ...init, signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal });
    };
    return connectOver(async () => new StreamableHTTPClientTransport(endpoint, { fetch: list }), { signal });
  }

  private async discover(row: Installation) {
    const client = await this.discoveryClient(await this.route(row.owner, row.id, 'discovery', row.revision));
    try {
      if (!client.getServerCapabilities()) return null;
      const read = await readManagedTools(client, row.plugin);
      if (read.more || new Set(read.tools.map((tool) => tool.name)).size !== read.tools.length) return null;
      return read;
    } finally {
      await client.close().catch(() => {});
    }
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
    const failed = async (blocked: boolean, replaced = false) => {
      const delay = minute * Math.min(60, 2 ** row.failures);
      await this.db
        .update(table)
        .set({
          state: blocked ? 'blocked' : 'failed',
          failures: row.failures + 1,
          retryAt: blocked ? null : new Date(Date.now() + delay),
          ...(replaced && { previousImage: null }),
        })
        .where(and(same, eq(table.state, row.state)));
    };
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
          const installed = status.state === 'stopped' && status.image === image;
          if (!this.approved(plugin, image, row.policy) && !(installed && this.kept(plugin, image)))
            throw new ComputerServiceError('image', 'unlisted');
          if (row.state === 'starting' || row.state === 'running') throw new ComputerServiceError('asleep', 'exited');
          if ((await this.get(owner, id))?.revision !== row.revision) return;
          try {
            await call(id, {
              action: 'ensure',
              owner,
              plugin,
              image,
              ...(!sameManagedPolicy(row.policy, linked) && { policy: row.policy }),
            });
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
      return failed(blocked);
    }
    if (state === row.state && previousImage === row.previousImage) return;
    const activate = state === 'running' && row.state !== 'running' && row.policy.access === 'installation';
    const discovery = activate ? await this.discover(row).catch(() => null) : null;
    // Once the manager reports the replacement, never route old permissions
    // to it. Keep the previous policy for the comparison at the next retry.
    if (activate && this.catalog.managedBlocked(image)) {
      if ((await this.get(owner, id))?.revision !== row.revision) return;
      try {
        await call(id, { action: 'stop', owner, plugin });
      } catch {
        return failed(false, true);
      }
      return failed(true, true);
    }
    if (activate && !discovery) return failed(false, true);
    const changed = activate && row.previousPolicy && !sameCredentialBinding(row.policy, row.previousPolicy);
    await this.db
      .transaction(async (tx) => {
        const [claimed] = await tx
          .update(table)
          .set({
            state,
            retryAt: null,
            failures: state === 'starting' ? row.failures : 0,
            previousImage: activate ? null : previousImage,
            ...((state === 'running' || state === 'retained') && { previousPolicy: null }),
            ...(changed && clearKey),
          })
          .where(and(same, eq(table.state, row.state)))
          .returning({ id: table.id });
        if (!claimed) return;
        if (changed)
          await clearKeyPermissions(
            tx,
            row.id,
            [...Object.values(row.previousPolicy?.settings ?? {}), ...Object.values(row.policy.settings ?? {})].flatMap(
              (binding) => binding.tools,
            ),
          );
        if (discovery)
          await materializeInstallation(tx, row, this.catalog.managedPackage(plugin, image)?.name ?? plugin, discovery);
        if (state === 'retained') {
          await tx.delete(pluginConfiguration).where(eq(pluginConfiguration.installation, id));
          await revokeEvents(tx, owner, id);
          await tx
            .delete(plugins)
            .where(and(eq(plugins.id, id), eq(plugins.userId, owner), eq(plugins.source, `managed:${id}`)));
        }
      })
      .catch(async (error) => {
        if (!activate) throw error;
        await failed(false, true);
      });
  }
}
