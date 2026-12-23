import { ApprovalModeSchema, type ApprovalsView } from '@app/contracts';
import { Body, ConflictException, Controller, Get, HttpCode, Inject, Put, Req, UseGuards } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import type { Db } from '../db';
import {
  assistants,
  pluginAccounts,
  plugins,
  pluginToolRules,
  pluginTools,
  spaces,
  user,
  vaultItemAllows,
  vaultItems,
} from '../db/schema';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { DB } from '../tokens';

// When the person's assistants ask before they act, and everything they always allowed. Each is taken back where it is
// kept: the tool's rule of its plugin, or the vault item.
@Controller('api/me/approvals')
@UseGuards(SignedInGuard)
export class ApprovalsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AiService) private readonly ai: AiService,
  ) {}

  @Get()
  async view(@Req() request: AuthedRequest): Promise<ApprovalsView> {
    const userId = request.user?.id ?? '';
    const [judge, [row], tools, items] = await Promise.all([
      this.ai.judge(),
      this.db.select({ mode: user.approvalMode }).from(user).where(eq(user.id, userId)),
      this.db
        .select({
          pluginId: plugins.id,
          plugin: plugins.name,
          toolId: pluginTools.id,
          tool: pluginTools.name,
          accountId: pluginAccounts.id,
          account: pluginAccounts.label,
          several: sql<boolean>`(select count(*) > 1 from ${pluginAccounts} other where other.plugin_id = ${plugins.id})`,
        })
        .from(pluginToolRules)
        .innerJoin(pluginTools, eq(pluginTools.id, pluginToolRules.toolId))
        .innerJoin(pluginAccounts, eq(pluginAccounts.id, pluginToolRules.accountId))
        .innerJoin(plugins, eq(plugins.id, pluginTools.pluginId))
        .where(and(eq(plugins.userId, userId), eq(pluginToolRules.rule, 'allow')))
        .orderBy(asc(plugins.name), asc(pluginTools.name), asc(pluginAccounts.label)),
      this.db
        .select({
          spaceId: spaces.id,
          space: spaces.name,
          itemId: vaultItems.id,
          title: vaultItems.title,
          itemKind: vaultItems.kind,
          assistantId: assistants.id,
          assistant: assistants.name,
          use: vaultItemAllows.use,
        })
        .from(vaultItemAllows)
        .innerJoin(vaultItems, eq(vaultItems.id, vaultItemAllows.itemId))
        .innerJoin(assistants, eq(assistants.id, vaultItemAllows.assistantId))
        .innerJoin(spaces, eq(spaces.id, vaultItems.spaceId))
        .where(eq(vaultItems.userId, userId))
        .orderBy(asc(spaces.name), asc(vaultItems.title), asc(assistants.name), asc(vaultItemAllows.use)),
    ]);
    return {
      mode: row?.mode ?? 'ask',
      check: judge && (await this.ai.modelName(judge)),
      always: [
        ...tools.map(({ account, several, ...tool }) => ({
          kind: 'tool' as const,
          ...tool,
          ...(several && { account }),
        })),
        ...items.map((item) => ({ kind: 'vault' as const, ...item })),
      ],
    };
  }

  // Counts from an assistant's next action, also in a reply that is being written.
  @Put()
  @HttpCode(204)
  async mode(@Req() request: AuthedRequest, @Body() body: unknown): Promise<void> {
    const { mode } = parseBody(ApprovalModeSchema, body);
    if (mode === 'auto' && !(await this.ai.judge()))
      throw new ConflictException('This server has no model for the safety check, so Auto cannot be turned on.');
    await this.db
      .update(user)
      .set({ approvalMode: mode })
      .where(eq(user.id, request.user?.id ?? ''));
  }
}
