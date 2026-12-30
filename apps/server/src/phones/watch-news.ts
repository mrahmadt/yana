import {
  defaultKite,
  looksLikeSecret,
  preview,
  type ToolCall,
  type WatchAnswer,
  type WatchDecision,
  type WatchReply,
} from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { ChatService } from '../chat/chat.service';
import type { Db } from '../db';
import { approvals, assistants, chats, messages, routineRuns, writerId } from '../db/schema';
import { NotFoundException } from '../errors';
import { DB } from '../tokens';
import { watchRequest } from './watch-news-review';

const writer = { assistant: assistants.name, assistantId: assistants.id, kite: assistants.kite };
const owned = (userId: string) =>
  and(
    eq(chats.userId, userId),
    eq(assistants.userId, userId),
    eq(messages.role, 'assistant'),
    gt(messages.seq, chats.deletedThrough),
  );

@Injectable()
export class WatchNews {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ChatService) private readonly chat: ChatService,
  ) {}

  async read(userId: string): Promise<{ pending: WatchDecision[]; replies: WatchReply[] }> {
    // Reading a chat elsewhere should not hide its result here. Only delivered results and finished replies,
    // never a tool's output, the text of a waiting reply or a notice between assistants.
    const [pending, rows] = await Promise.all([
      this.pending(userId),
      this.db
        .select({ id: messages.id, ...writer, text: messages.text, at: messages.createdAt })
        .from(messages)
        .innerJoin(chats, eq(chats.id, messages.chatId))
        .innerJoin(assistants, eq(assistants.id, writerId))
        .where(
          and(
            owned(userId),
            eq(messages.status, 'complete'),
            or(isNull(messages.routine), sql`${messages.routine}->>'kind' in ('work', 'reminder')`),
            sql`${messages.text} ~ '[^[:space:]]'`,
          ),
        )
        .orderBy(desc(messages.seq))
        .limit(10),
    ]);
    const replies = rows
      .filter(({ text }) => !looksLikeSecret(text))
      .map(({ id, assistant, assistantId, kite, at, text }) => ({
        id,
        assistant,
        kite: kite ?? defaultKite(assistantId),
        text: preview(text, 500),
        at: at.toISOString(),
      }))
      .filter(({ text }) => text.length > 0);
    return { pending, replies };
  }

  async answer(userId: string, input: WatchAnswer): Promise<void> {
    const [current] = await this.pending(userId, input.id);
    if (!current?.approval || current.approval !== input.approval || current.text !== input.text)
      throw new NotFoundException('chat.requestGone');
    // Chat checks ownership, expiry and the live workflow again when it records the first answer.
    await this.chat.answerApproval(userId, current.approval, input.decision);
  }

  // A card can still say "waiting" just after the request was answered or the run stopped.
  private async pending(userId: string, id?: string): Promise<WatchDecision[]> {
    const rows = await this.db
      .select({
        id: messages.id,
        ...writer,
        tools: messages.tools,
        saved: {
          id: approvals.id,
          callId: approvals.callId,
          tool: approvals.tool,
          action: approvals.action,
          detail: approvals.detail,
          sensitive: sql<boolean>`(${approvals.vaultItemId} is not null or ${approvals.vaultUse} is not null
            or ${approvals.question} is not null or ${approvals.pluginToolId} is not null)`,
        },
      })
      .from(approvals)
      .innerJoin(messages, eq(messages.id, approvals.messageId))
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .innerJoin(assistants, eq(assistants.id, writerId))
      .where(
        and(
          owned(userId),
          id === undefined ? undefined : eq(messages.id, id),
          eq(approvals.state, 'waiting'),
          gt(approvals.expiresAt, sql`now()`),
          eq(approvals.attempt, messages.attempt),
          sql`${messages.tools} @> '[{"status":"waiting"}]'`,
          or(
            and(
              isNull(messages.routine),
              eq(messages.status, 'streaming'),
              eq(messages.workflowId, approvals.workflowId),
            ),
            sql`${messages.routine}->>'kind' = 'asks' and exists (
              select 1 from ${routineRuns} r where r.id = (${messages.routine}->>'runId')::uuid and r.status = 'running')`,
          ),
        ),
      )
      .orderBy(desc(messages.seq));
    const pending = new Map<string, WatchDecision>();
    for (const { id, assistant, assistantId, kite, tools, saved } of rows) {
      const request = pending.has(id) ? null : watchRequest(tools as ToolCall[], saved);
      pending.set(id, {
        id,
        assistant,
        kite: kite ?? defaultKite(assistantId),
        approval: request?.id ?? null,
        text: request?.text ?? null,
      });
    }
    return [...pending.values()];
  }
}
