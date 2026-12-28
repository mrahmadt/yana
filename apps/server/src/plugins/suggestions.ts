import { randomUUID } from 'node:crypto';
import { type PluginSuggestionStates, type PluginSuggestionStatus, SUGGESTION_REASON_MAX } from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { repliesBeside, suggestedBeside } from '../chat/group-asks';
import { type RunTool, type ToolOutcome, toolLine } from '../chat/tools';
import { ComputersService } from '../computers/computers.service';
import type { Db } from '../db';
import { assistants, messages, pluginSuggestions } from '../db/schema';
import { ConflictException, NotFoundException } from '../errors';
import { DB } from '../tokens';
import { PluginCatalogService } from './catalog';
import { keyOf, type Offered, offeredOf, offeredText } from './offered';
import { PluginsService } from './plugins.service';

const FindInput = z.object({ need: z.string().describe('What you need it for, in a few words.') });
const SuggestInput = z.object({
  plugin: z.string().describe('Its id, exactly as plugin_find gives it.'),
  reason: z
    .string()
    .describe(
      'What it would let you do for the person now, in one short sentence of at most 100 characters, in their language.',
    ),
});

// A card that still waits after this long is far up in the chat: the plugin may be suggested again.
const WAITING = sql`now() - interval '1 day'`;

const refused = (output: string): ToolOutcome => ({ output, status: 'failed', summary: 'No plugin suggested' });

// What the model reads of a card later in the chat.
export const suggestedLater = (name: string, status: PluginSuggestionStatus = 'waiting') =>
  ({
    waiting: `Suggested the plugin ${name}; the person has not answered yet.`,
    enabled: `The person enabled the plugin ${name} for you: use it from now on.`,
    ignored: `The person chose Ignore for the plugin ${name}: do not suggest it again.`,
  })[status];

export type SuggestingReply = {
  userId: string;
  assistantId: string;
  // Null for a routine's run: its card is saved with its report (`deliver`).
  reply: { id: string; workflowId: string } | null;
  // Cuts a text to the reply's room for outside material, and counts it.
  fit: (text: string) => string;
};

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

  // The tools of a reply in the person's own chat with the assistant, or in a group's.
  tools(reply: SuggestingReply): Record<string, RunTool> {
    return {
      plugin_find: {
        description:
          'Read which plugins could be added for you: each with its id, its name and what it does. “(added)”: the person has it already, only you do not.',
        input: FindInput,
        pending: 'Looking for a plugin…',
        run: async () => {
          const offered = await this.offered(reply.userId, reply.assistantId);
          return {
            output: offered.length
              ? reply.fit(
                  `${offeredText(offered)}\n\nSuggest one with plugin_suggest only if it fits what the person asked for.`,
                )
              : 'There is no plugin to suggest.',
            status: 'done',
            ...toolLine('toolLines.lookedForPlugin'),
          };
        },
      },
      plugin_suggest: {
        description:
          'Suggest one plugin of plugin_find to the person, on a card in your reply. Nothing is added until they press Enable, and you cannot use it in this reply.',
        input: SuggestInput,
        pending: 'Suggesting a plugin…',
        run: async (raw, { callId }) => {
          const { plugin, reason } = SuggestInput.parse(raw);
          return this.suggest(reply, callId ?? '', plugin.trim(), reason);
        },
      },
    };
  }

  private async suggest(
    { userId, assistantId, reply }: SuggestingReply,
    callId: string,
    key: string,
    why: string,
  ): Promise<ToolOutcome> {
    const found = (await this.offered(userId, assistantId)).find((each) => each.key === key);
    if (!found)
      return refused(
        'Not suggested: plugin_find does not list this id. The person may have ignored it, or you have it already. Do not suggest it again.',
      );
    const reason = [...why.replace(/\s+/g, ' ').trim()].slice(0, SUGGESTION_REASON_MAX).join('');
    const card = (id: string): ToolOutcome => ({
      output: 'Suggested on a card; nothing is added until the person presses Enable. Do not ask again in words.',
      status: 'done',
      summary: `Suggested ${found.name}`,
      pluginSuggestion: { id, key, name: found.name, reason },
    });
    const waits = refused(
      `Not suggested again: a card for ${found.name} already waits in this chat. Say that they can press Enable there.`,
    );
    if (!reply) {
      // A daily run would bring the same card each day: none while one waits, however old.
      const cards = await this.cards(this.db, assistantId);
      return cards.some(({ row }) => row.key === key && row.status === 'waiting') ? waits : card(randomUUID());
    }
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select id from ${assistants} where ${assistants.id} = ${assistantId} for update`);
      const cards = await this.cards(tx, assistantId);
      const ofReply = cards.filter(({ row }) => row.replyId === reply.id);
      // A recovered reply calls again: the same card.
      const same = ofReply.find(({ row }) => row.workflowId === reply.workflowId && row.callId === callId);
      if (same) return card(same.row.id);
      if (ofReply.length > 0) return refused('Not suggested: a reply has one card for a plugin at most.');
      const [here] = await tx.select({ chatId: messages.chatId }).from(messages).where(eq(messages.id, reply.id));
      if (
        cards.some(
          ({ row, recent, chatId }) => row.key === key && row.status === 'waiting' && recent && chatId === here?.chatId,
        )
      )
        return waits;
      const [beside] = await tx
        .select({ id: pluginSuggestions.id })
        .from(pluginSuggestions)
        .where(
          and(sql`${pluginSuggestions.replyId} in ${repliesBeside(reply.id)}`, ne(pluginSuggestions.status, 'enabled')),
        )
        .limit(1);
      if (beside) return refused(suggestedBeside('a plugin'));
      const [saved] = await tx
        .insert(pluginSuggestions)
        .values({ assistantId, key, replyId: reply.id, workflowId: reply.workflowId, callId })
        .returning({ id: pluginSuggestions.id });
      if (!saved) throw new Error('The suggestion was not saved');
      return card(saved.id);
    });
  }

  // The plugins whose card in the assistant's chat still waits for an answer.
  async waiting(assistantId: string): Promise<Set<string>> {
    const cards = await this.cards(this.db, assistantId);
    return new Set(cards.flatMap(({ row }) => (row.status === 'waiting' ? [row.key] : [])));
  }

  // The cards of an assistant that still have their message.
  private cards(db: Pick<Db, 'select'>, assistantId: string) {
    return db
      .select({
        row: pluginSuggestions,
        recent: gt(pluginSuggestions.createdAt, WAITING).mapWith(Boolean),
        chatId: messages.chatId,
      })
      .from(pluginSuggestions)
      .innerJoin(messages, eq(messages.id, pluginSuggestions.replyId))
      .where(eq(pluginSuggestions.assistantId, assistantId));
  }

  // How the cards of an assistant's chat stand, by id.
  async states(userId: string, assistantId: string): Promise<PluginSuggestionStates> {
    await this.own(userId, assistantId);
    return this.statesWhere(eq(pluginSuggestions.assistantId, assistantId));
  }

  async statesOf(ids: string[]): Promise<PluginSuggestionStates> {
    return ids.length ? this.statesWhere(inArray(pluginSuggestions.id, ids)) : {};
  }

  private async statesWhere(where: ReturnType<typeof eq>): Promise<PluginSuggestionStates> {
    const rows = await this.db
      .select({ id: pluginSuggestions.id, status: pluginSuggestions.status })
      .from(pluginSuggestions)
      .where(where);
    return Object.fromEntries(rows.map((row) => [row.id, row.status]));
  }

  // The person's answer on a card. Enabled only once the assistant has the plugin, which the page gives it first.
  // It returns the card's reply when Enable answered a card that waited: the assistant may go on from there.
  async answer(
    userId: string,
    id: string,
    decision: 'enable' | 'ignore',
  ): Promise<{ assistantId: string; replyId: string } | null> {
    const [found] = await this.db
      .select({
        key: pluginSuggestions.key,
        assistantId: pluginSuggestions.assistantId,
        replyId: pluginSuggestions.replyId,
      })
      .from(pluginSuggestions)
      .innerJoin(assistants, eq(assistants.id, pluginSuggestions.assistantId))
      .where(and(eq(pluginSuggestions.id, id), eq(assistants.userId, userId)));
    if (!found) throw new NotFoundException('plugins.suggestionGone');
    if (decision === 'ignore') {
      await this.ignore(userId, found.assistantId, found.key);
      return null;
    }
    const catalog = this.catalog.listed();
    const given = (await this.plugins.list(userId)).some(
      (plugin) =>
        plugin.assistants.includes(found.assistantId) &&
        (plugin.id === found.key || keyOf(plugin, catalog) === found.key),
    );
    if (!given) throw new ConflictException('plugins.goneOrAssistant');
    const settled = await this.settle(found.assistantId, found.key, 'enabled');
    return settled.includes(id) && found.replyId ? { assistantId: found.assistantId, replyId: found.replyId } : null;
  }

  // Every card for the plugin in the assistant's chat is answered with it.
  private async settle(assistantId: string, key: string, status: 'enabled' | 'ignored'): Promise<string[]> {
    const rows = await this.db
      .update(pluginSuggestions)
      .set({ status, answeredAt: new Date() })
      .where(
        and(
          eq(pluginSuggestions.assistantId, assistantId),
          eq(pluginSuggestions.key, key),
          eq(pluginSuggestions.status, 'waiting'),
        ),
      )
      .returning({ id: pluginSuggestions.id });
    return rows.map((row) => row.id);
  }

  // The person does not want this plugin suggested for this assistant again.
  async ignore(userId: string, assistantId: string, key: string): Promise<void> {
    await this.own(userId, assistantId);
    await this.settle(assistantId, key, 'ignored');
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
