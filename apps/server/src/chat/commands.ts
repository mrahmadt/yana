import type { ChatAbout, ChatMatches, ChatTokens, ChatUsage, FindMessages } from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, lt, sql } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import type { Db } from '../db';
import { aiUsage, chatSummaries, messages } from '../db/schema';
import { MemoryService } from '../memory/memory.service';
import { DB } from '../tokens';
import { ChatService } from './chat.service';
import { PER_MESSAGE, rawTokens, UNCALIBRATED } from './size';

const SEARCH_PAGE = 20;

// These actions never enter the message queue. In particular, inspecting a chat must not build a model request:
// that would recall memories (an embedding call) and change which files the assistant sees.
@Injectable()
export class ChatCommands {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ChatService) private readonly chat: ChatService,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(MemoryService) private readonly memory: MemoryService,
  ) {}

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
    const [recent] = await this.db
      .select({
        bytes: sql`sum(octet_length(${messages.text}))`.mapWith(Number),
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
      memory: await this.memory.mode(),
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

  async find(userId: string, chatId: string, { text, before }: FindMessages): Promise<ChatMatches> {
    await this.chat.own(userId, chatId);
    // Literal substring: percent and underscore in a search are not wildcards.
    const rows = await this.db
      .select({ seq: messages.seq, role: messages.role, text: messages.text, createdAt: messages.createdAt })
      .from(messages)
      .where(
        and(
          eq(messages.chatId, chatId),
          before ? lt(messages.seq, before) : undefined,
          sql`strpos(lower(${messages.text}), lower(${text})) > 0`,
        ),
      )
      .orderBy(desc(messages.seq))
      .limit(SEARCH_PAGE + 1);
    return {
      matches: rows.slice(0, SEARCH_PAGE).map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
      hasEarlier: rows.length > SEARCH_PAGE,
    };
  }
}
