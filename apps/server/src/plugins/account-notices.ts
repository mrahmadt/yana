import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { ChatEvents } from '../chat/events';
import type { Db } from '../db';
import { assistantPluginAccounts, pluginAccounts, plugins } from '../db/schema';
import { deliver } from '../routines/delivery';
import { runTransaction } from '../routines/run-transaction';
import { DB } from '../tokens';
import { PluginsService } from './plugins.service';
import type { NotedAccount } from './server-tools';

// Whose call it was, and the group where it writes, if any.
type Caller = { userId: string; assistantId: string; groupId?: string | null };

// Tells the person in the chat of the assistant that needed it that an account of a plugin stopped working: its sign-in
// ended, or its key is refused. Once, whoever uses it, until it works again.
@Injectable()
export class AccountNotices {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PluginsService) private readonly plugins: PluginsService,
    @Inject(ChatEvents) private readonly events: ChatEvents,
  ) {}

  // Notes what a call met, as `PluginsService.noteServer`. Gives whether its account now needs the person.
  async noted(
    caller: Caller,
    pluginId: string,
    error: string | null,
    of?: string,
    account?: NotedAccount,
  ): Promise<boolean> {
    await this.plugins.noteServer(pluginId, error, of, account);
    if (!error || !account?.id) return false;
    const { userId, assistantId, groupId = null } = caller;
    const mine = and(
      eq(pluginAccounts.id, account.id),
      sql`exists (select 1 from ${assistantPluginAccounts} g where g.assistant_id = ${assistantId} and g.account_id = ${account.id} and g.plugin_id = ${pluginId})`,
      eq(pluginAccounts.needsSignIn, true),
      eq(pluginAccounts.pluginId, plugins.id),
      eq(plugins.userId, userId),
    );
    const event = await runTransaction(this.db, async (tx) => {
      // Taken here, so that two calls never tell of the same account twice.
      const [row] = await tx
        .update(pluginAccounts)
        .set({ toldAt: sql`now()` })
        .from(plugins)
        .where(and(mine, isNull(pluginAccounts.toldAt)))
        .returning({
          id: pluginAccounts.id,
          label: pluginAccounts.label,
          signIn: sql<boolean>`${pluginAccounts.signIn} is not null`,
          plugin: plugins.name,
        });
      if (!row) return null;
      return deliver(tx, { userId, assistantId, groupId }, '', {
        kind: 'account',
        pluginId,
        accountId: row.id,
        name: row.label ? `${row.plugin} (${row.label})` : row.plugin,
        needs: row.signIn ? 'signIn' : 'key',
      });
    });
    if (event) {
      this.events.publish(userId, event);
      return true;
    }
    const [broken] = await this.db
      .select({ id: pluginAccounts.id })
      .from(pluginAccounts)
      .innerJoin(plugins, eq(plugins.id, pluginAccounts.pluginId))
      .where(mine);
    return broken !== undefined;
  }
}
