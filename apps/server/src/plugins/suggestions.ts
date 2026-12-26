import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { ComputersService } from '../computers/computers.service';
import type { Db } from '../db';
import { assistants, pluginSuggestions } from '../db/schema';
import { NotFoundException } from '../errors';
import { DB } from '../tokens';
import { PluginCatalogService } from './catalog';
import { type Offered, offeredOf } from './offered';
import { PluginsService } from './plugins.service';

// Plugins that would help an assistant: which ones may be suggested, and what the person answered.
@Injectable()
export class PluginSuggestions {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PluginsService) private readonly plugins: PluginsService,
    @Inject(PluginCatalogService) private readonly catalog: PluginCatalogService,
    @Inject(ComputersService) private readonly computers: ComputersService,
  ) {}

  // What may be suggested for an assistant of the person, or for one that is being made. None while its Suggestions are
  // off.
  async offered(userId: string, assistantId?: string): Promise<Offered[]> {
    const assistant = assistantId ? await this.own(userId, assistantId) : undefined;
    if (assistant && !assistant.suggestions) return [];
    const [plugins, ignored] = await Promise.all([
      this.plugins.list(userId),
      assistantId ? this.ignored(assistantId) : new Set<string>(),
    ]);
    return offeredOf({
      plugins,
      catalog: this.catalog.listed(),
      assistantId,
      ignored,
      computer: this.computers.on && (assistant?.computer ?? true),
    });
  }

  // The person does not want this plugin suggested for this assistant again.
  async ignore(userId: string, assistantId: string, key: string): Promise<void> {
    await this.own(userId, assistantId);
    if ((await this.ignored(assistantId)).has(key)) return;
    await this.db.insert(pluginSuggestions).values({ assistantId, key, status: 'ignored', answeredAt: new Date() });
  }

  private async ignored(assistantId: string): Promise<Set<string>> {
    const rows = await this.db
      .select({ key: pluginSuggestions.key })
      .from(pluginSuggestions)
      .where(and(eq(pluginSuggestions.assistantId, assistantId), eq(pluginSuggestions.status, 'ignored')));
    return new Set(rows.map((row) => row.key));
  }

  private async own(userId: string, assistantId: string) {
    const [row] = await this.db
      .select({ suggestions: assistants.suggestions, computer: assistants.computer })
      .from(assistants)
      .where(and(eq(assistants.id, assistantId), eq(assistants.userId, userId)));
    if (!row) throw new NotFoundException('assistants.gone');
    return row;
  }
}
