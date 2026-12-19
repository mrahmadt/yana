import { type AboutYouDecision, AboutYouSchema, type ToolCall } from '@app/contracts';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, count, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { RunTool, ToolOutcome } from '../chat/tools';
import type { Db } from '../db';
import { aboutYouSuggestions, chats, messages, user } from '../db/schema';
import { describeSecret } from '../files/secrets';
import { DB } from '../tokens';

// How many suggestions may wait for one person's answer at once.
export const WAITING_MAX = 3;
export const CONTENT_MAX = 300;

// Texts compared as the person reads them: spaces and case ignored.
export const plain = (text: string) => text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase();

// Where `piece` is in `about`, when it is a whole line or a whole sentence of it and occurs once; else null.
export function wholeAt(about: string, piece: string): number | null {
  const wanted = piece.trim();
  if (!wanted) return null;
  const at = about.indexOf(wanted);
  if (at < 0 || about.indexOf(wanted, at + 1) >= 0) return null;
  const before = about.slice(0, at);
  const after = about.slice(at + wanted.length);
  const starts = /(^|\n)[ \t]*$/.test(before) || /[.!?؟。][ \t]+$/.test(before);
  const ends = /^[ \t]*(\n|$)/.test(after) || (/[.!?؟。]$/.test(wanted) && /^[ \t]/.test(after));
  return starts && ends ? at : null;
}

// About you with the suggestion in it: a change in place of its piece, an addition on a new line at the end. Also the
// line where the new text lands, for the secret check. Null when the piece to change is not there once, whole.
export function applied(about: string, content: string, replaces: string | null) {
  let text: string;
  let at: number;
  if (replaces) {
    const found = wholeAt(about, replaces);
    if (found === null) return null;
    text = about.slice(0, found) + content + about.slice(found + replaces.trim().length);
    at = found;
  } else {
    const kept = about.replace(/\s+$/u, '');
    text = kept ? `${kept}\n${content}` : content;
    at = text.length - content.length;
  }
  const start = text.lastIndexOf('\n', at - 1) + 1;
  const end = text.indexOf('\n', at + content.length);
  return { text, line: text.slice(start, end < 0 ? text.length : end) };
}

const input = z.object({
  content: z
    .string()
    .max(CONTENT_MAX)
    .describe('The line for About you, in the first person, as the person would write it: one short sentence.'),
  replaces: z
    .string()
    .max(2000)
    .optional()
    .describe('For a change: the exact sentence or line of About you that the new line takes the place of.'),
});

const RESULT = {
  suggested: 'Suggested to the person; nothing is saved until they press Add. Do not ask again in words.',
  there: 'This is already in About you; nothing was suggested.',
  secret: 'Not suggested: it looks like a password or a code. Do not repeat it.',
  oneLine: 'Not suggested: content must be one line.',
  replaces:
    'Not suggested: replaces must be a whole sentence or a whole line of About you, copied exactly, that occurs once.',
  dismissed: 'Not suggested: the person said no to this before. Do not suggest it again, and do not argue.',
  waiting: 'Not suggested: the same text already waits for the person’s answer on a card.',
  full: `Not suggested: ${WAITING_MAX} suggestions already wait for the person’s answer.`,
  once: 'Not suggested: one suggestion per reply.',
};

// What the model reads of a card later in the chat, by its decision.
export const LATER: Record<AboutYouDecision | 'waiting', string> = {
  waiting: 'Suggested for About you; the person has not answered yet.',
  added: 'The person added this to About you.',
  dismissed: 'The person did not add this.',
};

const refused = (output: string, summary = 'Not suggested for About you'): ToolOutcome => ({
  output,
  status: 'failed',
  summary,
});

export type SuggestContext = {
  userId: string;
  assistantId: string;
  chatId: string;
  replyId: string;
  workflowId: string;
};

@Injectable()
export class AboutYouSuggestions {
  constructor(@Inject(DB) private readonly db: Db) {}

  // The tool of a reply in the person's own chat.
  tool(context: SuggestContext): RunTool {
    return {
      input,
      description:
        'Suggest a line for About you, which every assistant of the person reads. Nothing is saved: the person decides with Add or Dismiss on a card in your reply.',
      pending: 'Suggesting for About you…',
      run: async (raw, { callId }) => {
        if (!callId) return refused(RESULT.once);
        return this.suggest({ ...context, callId }, input.parse(raw));
      },
    };
  }

  async suggest(
    context: SuggestContext & { callId: string },
    { content: raw, replaces: piece }: { content: string; replaces?: string },
  ): Promise<ToolOutcome> {
    const content = raw.trim();
    const replaces = piece?.trim() || null;
    if (!content || /[\r\n]/.test(content)) return refused(RESULT.oneLine);
    return this.db.transaction(async (tx) => {
      // The Settings page saves About you under the same lock.
      const [person] = await tx
        .select({ aboutYou: user.aboutYou })
        .from(user)
        .where(eq(user.id, context.userId))
        .for('update');
      const about = person?.aboutYou ?? '';
      const card = (row: { id: string; content: string; replaces: string | null }): ToolOutcome => ({
        output: RESULT.suggested,
        status: 'done',
        summary: 'Suggested for About you',
        aboutYou: { id: row.id, content: row.content, ...(row.replaces && { replaces: row.replaces }) },
      });
      // A recovered reply calls again: the same card.
      const [replayed] = await tx
        .select()
        .from(aboutYouSuggestions)
        .where(
          and(
            eq(aboutYouSuggestions.replyId, context.replyId),
            eq(aboutYouSuggestions.workflowId, context.workflowId),
            eq(aboutYouSuggestions.callId, context.callId),
          ),
        );
      if (replayed) return card(replayed);
      const result = applied(about, content, replaces);
      if (describeSecret(content) || (replaces && describeSecret(replaces)) || (result && describeSecret(result.line)))
        return refused(RESULT.secret, 'Not suggested: it looked like a password or a code.');
      if (!result) return refused(RESULT.replaces);
      if (plain(about).includes(plain(content)))
        return { output: RESULT.there, status: 'done', summary: 'Already in About you' };
      const mine = eq(aboutYouSuggestions.userId, context.userId);
      const same = await tx
        .select({ status: aboutYouSuggestions.status, content: aboutYouSuggestions.content })
        .from(aboutYouSuggestions)
        .where(and(mine, inArray(aboutYouSuggestions.status, ['waiting', 'dismissed'])));
      const alike = same.filter((row) => plain(row.content) === plain(content));
      if (alike.some((row) => row.status === 'dismissed')) return refused(RESULT.dismissed);
      // A waiting one counts while its reply is there; one whose chat was reset or assistant deleted goes.
      await tx
        .delete(aboutYouSuggestions)
        .where(and(mine, eq(aboutYouSuggestions.status, 'waiting'), sql`${aboutYouSuggestions.replyId} is null`));
      const waiting = (
        await tx
          .select({ content: aboutYouSuggestions.content })
          .from(aboutYouSuggestions)
          .where(and(mine, eq(aboutYouSuggestions.status, 'waiting'), isNotNull(aboutYouSuggestions.replyId)))
      ).map((row) => plain(row.content));
      if (waiting.includes(plain(content))) return refused(RESULT.waiting);
      if (waiting.length >= WAITING_MAX) return refused(RESULT.full);
      const [ofReply] = await tx
        .select({ n: count() })
        .from(aboutYouSuggestions)
        .where(eq(aboutYouSuggestions.replyId, context.replyId));
      if ((ofReply?.n ?? 0) > 0) return refused(RESULT.once);
      const [saved] = await tx
        .insert(aboutYouSuggestions)
        .values({
          userId: context.userId,
          assistantId: context.assistantId,
          chatId: context.chatId,
          replyId: context.replyId,
          workflowId: context.workflowId,
          callId: context.callId,
          content,
          replaces,
        })
        .returning();
      if (!saved) throw new Error('The suggestion was not saved');
      return card(saved);
    });
  }

  // The person's answer. Only the person it belongs to, through its reply, chat and assistant; only while it waits.
  async answer(userId: string, id: string, decision: 'add' | 'dismiss'): Promise<{ replyId: string; chatId: string }> {
    return this.db.transaction(async (tx) => {
      const [person] = await tx.select({ aboutYou: user.aboutYou }).from(user).where(eq(user.id, userId)).for('update');
      const [found] = await tx
        .select({ suggestion: aboutYouSuggestions })
        .from(aboutYouSuggestions)
        .innerJoin(messages, eq(messages.id, aboutYouSuggestions.replyId))
        .innerJoin(chats, eq(chats.id, messages.chatId))
        .where(
          and(
            eq(aboutYouSuggestions.id, id),
            eq(aboutYouSuggestions.userId, userId),
            eq(chats.userId, userId),
            eq(chats.id, aboutYouSuggestions.chatId),
            eq(chats.assistantId, aboutYouSuggestions.assistantId),
          ),
        )
        .for('update', { of: aboutYouSuggestions });
      if (!found || !person) throw new NotFoundException('This suggestion no longer exists');
      const { suggestion } = found;
      if (suggestion.status !== 'waiting') throw new ConflictException('This was already answered.');
      if (decision === 'add') {
        const about = person.aboutYou;
        // An addition already there counts as added, even when About you is full.
        const there = !suggestion.replaces && plain(about).includes(plain(suggestion.content));
        if (!there) {
          const result = applied(about, suggestion.content, suggestion.replaces);
          if (!result) throw new ConflictException('About you has changed; the line to change is no longer there.');
          if (describeSecret(result.line))
            throw new ConflictException('This would put something like a password or a code in About you.');
          if (!AboutYouSchema.safeParse({ aboutYou: result.text }).success)
            throw new ConflictException('About you would pass 8,000 characters. Shorten it in Settings first.');
          await tx.update(user).set({ aboutYou: result.text }).where(eq(user.id, userId));
        }
      }
      await tx
        .update(aboutYouSuggestions)
        .set({ status: decision === 'add' ? 'added' : 'dismissed', answeredAt: new Date() })
        .where(eq(aboutYouSuggestions.id, id));
      return { replyId: suggestion.replyId ?? '', chatId: suggestion.chatId ?? '' };
    });
  }

  // The decisions of the cards in these calls: none for one that waits.
  async decisions(userId: string, tools: ToolCall[]): Promise<Map<string, AboutYouDecision | 'waiting'>> {
    const ids = tools.flatMap((call) => (call.aboutYou ? [call.aboutYou.id] : []));
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select({ id: aboutYouSuggestions.id, status: aboutYouSuggestions.status })
      .from(aboutYouSuggestions)
      .where(and(eq(aboutYouSuggestions.userId, userId), inArray(aboutYouSuggestions.id, ids)));
    return new Map(rows.map((row) => [row.id, row.status]));
  }

  // The cards of these calls with their decisions, as the page shows them.
  async marked(userId: string, tools: ToolCall[]): Promise<ToolCall[]> {
    const decided = await this.decisions(userId, tools);
    return tools.map((call) => {
      const status = call.aboutYou && decided.get(call.aboutYou.id);
      return call.aboutYou && status && status !== 'waiting'
        ? { ...call, aboutYou: { ...call.aboutYou, decision: status } }
        : call;
    });
  }

  // The waiting suggestions of a chat (reset) or of an assistant (deletion) go; dismissed ones stay for the person.
  async forgetWaiting(db: Pick<Db, 'delete'>, which: { chatId: string } | { assistantId: string }) {
    await db.delete(aboutYouSuggestions).where(
      and(
        eq(aboutYouSuggestions.status, 'waiting'),
        // A reset keeps its newest messages: only the cards whose reply it deleted go.
        'chatId' in which
          ? and(eq(aboutYouSuggestions.chatId, which.chatId), sql`${aboutYouSuggestions.replyId} is null`)
          : eq(aboutYouSuggestions.assistantId, which.assistantId),
      ),
    );
  }
}
