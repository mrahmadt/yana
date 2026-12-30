import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { managedPlugins as table } from '../db/schema';
import { noteError } from '../quiet-errors';
import { DB } from '../tokens';
import { ManagedService } from './managed.service';
import { readServer, toolChanges } from './mcp';
import { PluginsService } from './plugins.service';

// A plugin with linked accounts shows its tools only to an account, so an update cannot read them before it runs, as
// it does for the others. They are read with a linked account once the new version runs.
@Injectable()
export class ManagedTools implements OnApplicationShutdown {
  // The version whose tools are saved. Forgotten at a restart: reading the same tools again changes nothing.
  private readonly read = new Map<string, string>();
  private reading?: Promise<void>;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ManagedService) private readonly managed: ManagedService,
    @Inject(PluginsService) private readonly plugins: PluginsService,
  ) {}

  start() {
    this.managed.checked = () => void this.refresh().catch((error) => noteError('plugins', error));
  }

  async onApplicationShutdown() {
    this.managed.checked = undefined;
    await this.reading?.catch(() => {});
  }

  refresh() {
    this.reading ??= this.all().finally(() => {
      this.reading = undefined;
    });
    return this.reading;
  }

  private async all() {
    const rows = await this.db
      .select()
      .from(table)
      .where(and(eq(table.state, 'running'), eq(table.desired, 'running'), sql`${table.policy}->>'access' = 'linked'`));
    for (const row of rows) {
      if (this.read.get(row.id) === row.image) continue;
      // A version that is still starting, or an account that must sign in again, is tried at the next check.
      await this.one(row).catch((error) => noteError('plugins', error));
    }
  }

  private async one({ id, owner, image, revision }: typeof table.$inferSelect) {
    const server = await this.plugins.ownServer(owner, id);
    if (!server) return;
    const found = await readServer(server.address, server.access);
    if (found.more) return;
    if (toolChanges(await this.plugins.savedTools(id), found.tools).changes.length > 0)
      await this.plugins.acceptTools(owner, id, { ...found, release: { revision, image } });
    this.read.set(id, image);
  }
}
