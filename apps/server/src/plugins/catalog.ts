import {
  type CatalogPlugin,
  CatalogPluginSchema,
  type ManagedPlugin,
  ManagedPluginSchema,
  type PluginCatalog,
} from '@app/contracts';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Config } from '../config';
import type { Db } from '../db';
import { pluginCatalog } from '../db/schema';
import { noteError } from '../quiet-errors';
import { SettingsStore } from '../settings/settings-store';
import { CONFIG, DB } from '../tokens';
import { type Blocked, blockedReason, parseBlocked } from './blocked';
import { serverAddress } from './mcp';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const MAX_BYTES = 5 * 1024 * 1024;
const ICON_MAX = 256 * 1024;
const ICON_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
};

// The entries of a catalog file that this Yana can read, each id once; null when it is no catalog of the form Yana
// knows. An entry it cannot read is left out, so that the catalog can grow. `hidden` are those that Browse no longer
// shows, while people who added them keep their version and sign-in.
export function parseCatalog(
  data: unknown,
  withdrawingManaged = false,
): { plugins: CatalogPlugin[]; hidden: CatalogPlugin[]; managed: ManagedPlugin[] } | null {
  const file = data as { format?: unknown; plugins?: unknown; hidden?: unknown } | null;
  if (file?.format !== 1 || !Array.isArray(file.plugins)) return null;
  const listed = file.plugins.length;
  const entries: unknown[] = [...file.plugins, ...(Array.isArray(file.hidden) ? file.hidden : [])];
  const managed: ManagedPlugin[] = [];
  const counts = new Map<string, number>();
  let hasManaged = false;
  const read = entries.flatMap((entry, at): { plugin: CatalogPlugin; shown: boolean }[] => {
    const shown = at < listed;
    if (entry && typeof entry === 'object') {
      if ('id' in entry && typeof entry.id === 'string') {
        counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
      }
      // A malformed managed record must never fall back to another installation method.
      if ('managed' in entry) {
        const plugin = ManagedPluginSchema.safeParse(entry).data;
        if (plugin) {
          hasManaged = true;
          if (shown) managed.push(plugin);
        }
        return [];
      }
    }
    const plugin = CatalogPluginSchema.safeParse(entry).data;
    if (!plugin) return [];
    if (!('server' in plugin)) return [{ plugin, shown }];
    // As a server that was added keeps its address, to find one by the other.
    const address = serverAddress(plugin.server.address)?.href;
    return address ? [{ plugin: { ...plugin, server: { address } }, shown }] : [];
  });
  const blocked = parseBlocked(data);
  const kept = read.filter(
    ({ plugin }, n) =>
      read.findIndex((each) => each.plugin.id === plugin.id) === n &&
      !blockedReason(
        blocked,
        'server' in plugin ? { server: plugin.server.address } : { source: plugin.github.address },
      ),
  );
  // Keep the existing empty-file safeguard for ordinary catalogs. A managed catalog
  // can explicitly withdraw its last release. An unreadable list is a failed refresh.
  const empty = entries.length === 0 && (file.hidden === undefined || Array.isArray(file.hidden));
  if (!(empty && withdrawingManaged) && read.length === 0 && !hasManaged) return null;
  const pick = (shown: boolean) => kept.filter((each) => each.shown === shown).map((each) => each.plugin);
  const approved = managed.filter((plugin) => {
    if (counts.get(plugin.id) !== 1) return false;
    // Compare catalog blocks against the registry path, without contacting the registry.
    const release = `https://${plugin.managed.packages[0].identifier}`;
    const repository = release.slice(0, release.indexOf('@'));
    return !blockedReason(blocked, { server: repository }) && !blockedReason(blocked, { server: release });
  });
  return { plugins: pick(true), hidden: pick(false), managed: approved };
}

// The catalog of plugins that Yana Cloud publishes, downloaded at first start and then once a day, kept in the database
// and read from memory. It needs no link to Yana Cloud. When a download fails or gives a file that cannot be read, the
// last copy stays and the next try is an hour later.
@Injectable()
export class PluginCatalogService implements OnApplicationShutdown {
  private readonly logger = new Logger('PluginCatalog');
  private off = false;
  private file: ReturnType<typeof parseCatalog> = null;
  private blocked: Blocked[] = [];
  private fetchedAt = 0;
  private triedAt = 0;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | null = null;
  // The pictures that were asked for, by name, and when one last could not be had.
  private readonly icons = new Map<string, Promise<Buffer | null>>();
  private readonly iconsMissed = new Map<string, number>();
  private fetchImpl: typeof fetch = fetch;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
  ) {}

  // Loads the saved copy and starts the refresh timer. The first download runs in the background.
  async start(fetchImpl: typeof fetch = fetch): Promise<void> {
    this.fetchImpl = fetchImpl;
    const [row] = await this.db.select().from(pluginCatalog).where(eq(pluginCatalog.id, 1));
    this.file = row ? parseCatalog(row.data) : null;
    this.blocked = parseBlocked(row?.data);
    if (row && this.file) this.fetchedAt = row.fetchedAt.getTime();
    this.off = ((await this.settings.get()).plugins as { off?: boolean } | null)?.off === true;
    const tick = () => {
      if (!this.off && Date.now() - this.fetchedAt >= DAY_MS) void this.refresh();
    };
    tick();
    this.timer = setInterval(tick, HOUR_MS);
    this.timer.unref();
  }

  isOff(): boolean {
    return this.off;
  }

  // Off: nothing is downloaded and Browse shows nothing. Plugins that people added stay, and the last copy still says
  // how their servers sign in.
  async turn(off: boolean): Promise<void> {
    await this.settings.update({ plugins: { off } });
    this.off = off;
    if (!off && Date.now() - this.fetchedAt >= DAY_MS) void this.refresh();
  }

  // What Browse shows. Without a copy the download is tried now, at most once a minute.
  async read(): Promise<PluginCatalog> {
    if (this.off) return { plugins: null, off: true };
    if (!this.file && (this.running || Date.now() - this.triedAt >= MINUTE_MS)) await this.refresh();
    return { plugins: this.file?.plugins ?? null };
  }

  // What Browse shows now, from memory: nothing is downloaded.
  listed(): CatalogPlugin[] {
    return this.off ? [] : (this.file?.plugins ?? []);
  }

  // Resolve the exact reviewed release. A changed repository or digest requires a new choice.
  managedPackage(id: string, image: string): ManagedPlugin | undefined {
    if (this.off) return undefined;
    return this.file?.managed.find((plugin) => plugin.id === id && plugin.managed.packages[0].identifier === image);
  }

  private all(): CatalogPlugin[] {
    return this.file ? [...this.file.plugins, ...this.file.hidden] : [];
  }

  private server(address: string) {
    const found = this.all().find((plugin) => 'server' in plugin && plugin.server.address === address);
    return found && 'server' in found ? found : undefined;
  }

  // How the catalog says that people sign in to the server at an address; undefined for one it does not have.
  signIn(address: string) {
    return this.server(address)?.signIn;
  }

  // What the catalog calls the server at an address: Google's own server for Maps calls itself "StatelessServer".
  serverName(address: string): string | undefined {
    return this.server(address)?.name;
  }

  private entryOf({ server, source }: { server?: string; source?: string }): CatalogPlugin | undefined {
    if (server) return this.server(server);
    return source ? this.all().find((plugin) => 'github' in plugin && plugin.github.address === source) : undefined;
  }

  // The catalog's name for a plugin, by its server's address or its package's; `other` for one it does not have.
  idOf(plugin: { server?: string; source?: string }): string {
    return this.entryOf(plugin)?.id ?? 'other';
  }

  // The name of its picture, found in the same way.
  iconOf(plugin: { server?: string; source?: string }): string | undefined {
    return this.entryOf(plugin)?.icon;
  }

  // A picture of the catalog, downloaded from Yana Cloud when it is first asked for and then kept in memory, so that a
  // person's browser asks nobody else. null: it is not of this catalog, or cannot be had now.
  async icon(name: string): Promise<{ type: string; bytes: Buffer } | null> {
    const type = ICON_TYPES[name.split('.')[1] ?? ''];
    if (!type || !this.all().some((plugin) => plugin.icon === name)) return null;
    let kept = this.icons.get(name);
    if (!kept) {
      if (this.off || Date.now() - (this.iconsMissed.get(name) ?? 0) < MINUTE_MS) return null;
      kept = this.downloadIcon(name);
      this.icons.set(name, kept);
    }
    const bytes = await kept;
    if (bytes) return { type, bytes };
    this.icons.delete(name);
    this.iconsMissed.set(name, Date.now());
    return null;
  }

  private async downloadIcon(name: string): Promise<Buffer | null> {
    try {
      const response = await this.fetchImpl(new URL(`/plugins/icons/${name}`, this.config.YANA_CLOUD_URL), {
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) return null;
      const bytes = Buffer.from(await response.arrayBuffer());
      return bytes.length <= ICON_MAX ? bytes : null;
    } catch {
      return null;
    }
  }

  // Tells Yana Cloud the name of a plugin that a person looked for: nothing of who asks. False: it was not taken.
  async ask(name: string): Promise<boolean> {
    if (this.off) return false;
    try {
      const response = await this.fetchImpl(new URL('/api/plugin-requests', this.config.YANA_CLOUD_URL), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'Yana' },
        body: JSON.stringify({ name }),
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
      await response.body?.cancel();
      return response.ok;
    } catch {
      return false;
    }
  }

  // The commit and folder the catalog gives for a package's address, while the catalog is on.
  package(source: string): { commit: string; folder: string } | undefined {
    const found = this.off
      ? undefined
      : this.all().find((plugin) => 'github' in plugin && plugin.github.address === source);
    return found && 'github' in found ? found.github : undefined;
  }

  // Why the catalog blocks a plugin; undefined when it does not. The last copy holds also while the catalog is off.
  blockedReason(plugin: { server?: string; source?: string }): string | undefined {
    return blockedReason(this.blocked, plugin);
  }

  refresh(): Promise<void> {
    this.running ??= this.download().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async download() {
    this.triedAt = Date.now();
    try {
      const response = await this.fetchImpl(new URL('/plugins/catalog.json', this.config.YANA_CLOUD_URL), {
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      if (text.length > MAX_BYTES) throw new Error('the file is too large');
      const data: unknown = JSON.parse(text);
      const managedOnly = !!this.file?.managed.length && !this.file.plugins.length && !this.file.hidden.length;
      const file = parseCatalog(data, managedOnly);
      if (!file) throw new Error('the file holds no plugin that this Yana can read');
      const fetchedAt = new Date();
      await this.db
        .insert(pluginCatalog)
        .values({ id: 1, data, fetchedAt })
        .onConflictDoUpdate({ target: pluginCatalog.id, set: { data, fetchedAt } });
      this.file = file;
      this.blocked = parseBlocked(data);
      this.fetchedAt = fetchedAt.getTime();
      const shown = new Set(this.all().map((plugin) => plugin.icon));
      for (const names of [this.icons, this.iconsMissed])
        for (const name of names.keys()) if (!shown.has(name)) names.delete(name);
    } catch (error) {
      noteError('plugins', error);
      this.logger.warn(
        `The plugin catalog could not be updated (${error instanceof Error ? error.message : 'unknown error'}). Yana keeps the last copy and tries again in an hour.`,
      );
    }
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }
}
