import type {
  ChatAbout,
  ChatMatches,
  ChatReset,
  ChatTokens,
  ChatUsage,
  CompactResult,
  FindMessages,
  ReplyCost,
  ResetPreview,
} from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import { AboutYouSuggestions } from '../about-you/suggestions';
import { AiService } from '../ai/ai.service';
import { FirstIdeas } from '../assistants/first-ideas';
import type { Db } from '../db';
import { aiUsage, assistants, backgroundAsks, chatSummaries, chats, messages } from '../db/schema';
import { ConflictException, NotFoundException } from '../errors';
import { MemoryService } from '../memory/memory.service';
import { UsageService } from '../settings/usage.service';
import { DB } from '../tokens';
import { ChatService } from './chat.service';
import { messageContains } from './chat-search';
import { forgetReplyWorkflows } from './durable';
import { ChatEvents } from './events';
import { PER_MESSAGE, rawTokens, roomOf, UNCALIBRATED } from './size';
import { SummaryService } from './summary';

const SEARCH_PAGE = 20;
// now() is stable throughout the transaction, including the preview check and the delete.
const older = sql`${messages.createdAt} < now() - interval '24 hours'`;

// These actions never enter the message queue. In particular, inspecting a chat must not build a model request:
// that would recall memories (an embedding call) and change which files the assistant sees.
@Injectable()
export class ChatCommands {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ChatService) private readonly chat: ChatService,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(MemoryService) private readonly memory: MemoryService,
    @Inject(SummaryService) private readonly summaries: SummaryService,
    @Inject(ChatEvents) private readonly events: ChatEvents,
    @Inject(AboutYouSuggestions) private readonly suggestions: AboutYouSuggestions,
    @Inject(UsageService) private readonly usageTotals: UsageService,
    @Inject(FirstIdeas) private readonly ideas: FirstIdeas,
  ) {}

  // Serialize changes to history with Send, Try again and Keep going. Summary work includes learning after a reply.
  private async lockIdle(tx: Pick<Db, 'select'>, userId: string, chatId: string) {
    const [chat] = await tx
      .select({ assistantId: chats.assistantId })
      .from(chats)
      .where(and(eq(chats.id, chatId), eq(chats.userId, userId)))
      .for('update');
    // A private chat's: a group's chat has none of these yet.
    const assistantId = chat?.assistantId;
    if (!assistantId) throw new NotFoundException('chat.gone');
    const [active] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.chatId, chatId), or(eq(messages.status, 'streaming'), eq(messages.delivery, 'waiting'))))
      .limit(1);
    if (active || this.chat.writing(chatId) || this.summaries.busy(chatId))
      throw new ConflictException('chat.stillUpdating');
    return { assistantId };
  }

  private async selection(tx: Pick<Db, 'select'>, chatId: string): Promise<ResetPreview> {
    const [row] = await tx
      .select({
        total: sql`count(*)`.mapWith(Number),
        remove: sql`count(*) filter (where ${older})`.mapWith(Number),
        throughSeq: sql`coalesce(max(${messages.seq}) filter (where ${older}), 0)`.mapWith(Number),
        // Try again and Keep going replace a reply in place. Only its attempt advances, not its sequence.
        attempts: sql`coalesce(sum(${messages.attempt}) filter (where ${older}), 0)`.mapWith(Number),
      })
      .from(messages)
      .where(eq(messages.chatId, chatId));
    if (!row) throw new NotFoundException('chat.gone');
    return { remove: row.remove, keep: row.total - row.remove, throughSeq: row.throughSeq, attempts: row.attempts };
  }

  previewReset(userId: string, chatId: string): Promise<ResetPreview> {
    return this.db.transaction(async (tx) => {
      await this.lockIdle(tx, userId, chatId);
      return this.selection(tx, chatId);
    });
  }

  async reset(userId: string, chatId: string, confirmed: ResetPreview): Promise<ChatReset> {
    const event = await this.db.transaction(async (tx): Promise<ChatReset> => {
      const { assistantId } = await this.lockIdle(tx, userId, chatId);
      const { remove, keep, throughSeq, attempts } = await this.selection(tx, chatId);
      if (
        remove !== confirmed.remove ||
        keep !== confirmed.keep ||
        throughSeq !== confirmed.throughSeq ||
        attempts !== confirmed.attempts
      )
        throw new ConflictException('chat.resetChanged');

      const replies = await tx
        .select({ id: messages.id, attempt: messages.attempt })
        .from(messages)
        .where(and(eq(messages.chatId, chatId), eq(messages.role, 'assistant'), isNull(messages.routine)));
      await forgetReplyWorkflows(replies);
      // Summaries are cumulative. Even one ending today can carry yesterday's conversation. Deleting a message
      // also removes its file links, file reads and speech cache; the files themselves belong to the assistant.
      await tx.delete(chatSummaries).where(eq(chatSummaries.chatId, chatId));
      await tx.delete(messages).where(and(eq(messages.chatId, chatId), older));
      // The cards for About you of the deleted replies go; what the person dismissed stays.
      await this.suggestions.forgetWaiting(tx, { chatId });
      if (keep === 0) await this.ideas.renew(tx, assistantId);
      await tx
        .update(chats)
        .set({ deletedThrough: throughSeq, searchThrough: 0, summaryFailedSeq: null })
        .where(eq(chats.id, chatId));
      return { type: 'reset', chatId, assistantId, deletedThrough: throughSeq, keep };
    });
    this.events.publish(userId, event);
    return event;
  }

  async compact(userId: string, chatId: string): Promise<CompactResult> {
    const chat = await this.chat.own(userId, chatId);
    const { assistant, firstName, zone } = await this.chat.participants(chatId);
    const model = await this.chat.model(chat);
    const multiplier = await this.chat.multiplier(chatId, model.ref);
    const memory = await this.memory.mode();
    const started = await this.db.transaction(async (tx) => {
      await this.lockIdle(tx, userId, chatId);
      const [reply] = await tx
        .select({ id: messages.id, seq: messages.seq, attempt: messages.attempt })
        .from(messages)
        .where(and(eq(messages.chatId, chatId), eq(messages.role, 'assistant'), isNull(messages.routine)))
        .orderBy(desc(messages.seq))
        .limit(1);
      if (!reply) return null;
      // No reply is being built: only the upper bound on the recent part needs the model's room.
      const outcome = this.summaries.compact({
        chatId,
        userId,
        assistantId: assistant.id,
        assistant: assistant.name,
        person: firstName,
        zone,
        replyId: reply.id,
        replySeq: reply.seq,
        attempt: reply.attempt,
        room: roomOf(model.window, model.maxOutput),
        fixed: 0,
        multiplier,
        memory,
      });
      return { outcome };
    });
    return { status: started ? await started.outcome : 'nothing' };
  }

  async about(userId: string, chatId: string): Promise<ChatAbout> {
    const { assistantId } = await this.chat.own(userId, chatId);
    const { assistant } = await this.chat.participants(chatId);
    const { reply, background } = await this.ai.assistantModels(assistantId);
    const multiplier = reply ? await this.chat.multiplier(chatId, reply) : UNCALIBRATED;
    const [summary] = await this.db
      .select({ throughSeq: chatSummaries.throughSeq, text: chatSummaries.text })
      .from(chatSummaries)
      .where(eq(chatSummaries.chatId, chatId))
      .orderBy(desc(chatSummaries.throughSeq))
      .limit(1);
    const memory = await this.memory.mode();
    const [recent] = await this.db
      .select({
        // With Advanced memory, the memory blocks that the person's messages carry are sent with them.
        bytes: (memory === 'advanced'
          ? sql`sum(octet_length(${messages.text}) + coalesce(octet_length(${messages.memory}->>'block'), 0))`
          : sql`sum(octet_length(${messages.text}))`
        ).mapWith(Number),
        count: sql`count(*)`.mapWith(Number),
      })
      .from(messages)
      .where(
        and(
          eq(messages.chatId, chatId),
          gt(messages.seq, summary?.throughSeq ?? 0),
          sql`(${messages.role} = 'user' or ${messages.status} in ('complete', 'stopped'))`,
        ),
      );
    const raw = rawTokens(summary?.text ?? '') + Math.ceil((recent?.bytes ?? 0) / 4);
    return {
      replyModel: reply?.model ?? null,
      backgroundModel: background?.model ?? null,
      contextWindow: reply ? (await this.ai.windowOf(reply)).window : null,
      chatTokens: Math.ceil(raw * multiplier) + (recent?.count ?? 0) * PER_MESSAGE,
      effort: (await this.chat.effort(assistant.effortLevel)).level,
      memory,
    };
  }

  async usage(userId: string, chatId: string): Promise<ChatUsage> {
    await this.chat.own(userId, chatId);
    const { zone } = await this.chat.participants(chatId);
    const totals = async (today: boolean): Promise<ChatTokens> => {
      const [row] = await this.db
        .select({
          calls: sql`count(*)`.mapWith(Number),
          input: sql`sum(${aiUsage.input})`.mapWith(Number),
          output: sql`sum(${aiUsage.output})`.mapWith(Number),
          cacheRead: sql`sum(${aiUsage.cacheRead})`.mapWith(Number),
          cacheWrite: sql`sum(${aiUsage.cacheWrite})`.mapWith(Number),
        })
        .from(aiUsage)
        .where(
          and(
            eq(aiUsage.chatId, chatId),
            today
              ? sql`(${aiUsage.createdAt} at time zone ${zone})::date = (now() at time zone ${zone})::date`
              : undefined,
          ),
        );
      if (!row?.calls) return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      return { input: row.input, output: row.output, cacheRead: row.cacheRead, cacheWrite: row.cacheWrite };
    };
    return { timeZone: zone, today: await totals(true), overall: await totals(false) };
  }

  // What a finished reply took with the asks it made (the cost line under it).
  async replyCost(userId: string, chatId: string, messageId: string): Promise<ReplyCost> {
    await this.chat.own(userId, chatId);
    const [reply] = await this.db
      .select({ createdAt: messages.createdAt, endedAt: messages.endedAt, spaceId: assistants.spaceId })
      .from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .innerJoin(assistants, eq(assistants.id, chats.assistantId))
      .where(and(eq(messages.id, messageId), eq(messages.chatId, chatId), eq(messages.role, 'assistant')));
    if (!reply?.endedAt) throw new NotFoundException('chat.replyNotEnded');
    // Its calls are made while it is written (Keep going moves its end), and its background asks' until they end; a
    // minute more for rows written just after.
    const [asks] = await this.db
      .select({ last: sql<string | null>`max(coalesce(${backgroundAsks.endedAt}, now()))` })
      .from(backgroundAsks)
      .where(eq(backgroundAsks.replyId, messageId));
    const end = Math.max(reply.endedAt.getTime(), asks?.last ? new Date(asks.last).getTime() : 0);
    return this.usageTotals.byReply(reply.spaceId, messageId, reply.createdAt, new Date(end + 60_000));
  }

  async find(userId: string, chatId: string, { text, before }: FindMessages): Promise<ChatMatches> {
    await this.chat.own(userId, chatId);
    // Literal substring: percent and underscore in a search are not wildcards.
    const rows = await this.db
      .select({ seq: messages.seq, role: messages.role, text: messages.text, createdAt: messages.createdAt })
      .from(messages)
      .where(and(eq(messages.chatId, chatId), before ? lt(messages.seq, before) : undefined, messageContains(text)))
      .orderBy(desc(messages.seq))
      .limit(SEARCH_PAGE + 1);
    return {
      matches: rows.slice(0, SEARCH_PAGE).map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
      hasEarlier: rows.length > SEARCH_PAGE,
    };
  }
}
