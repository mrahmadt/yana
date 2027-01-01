import { type AboutYouDecision, AboutYouSchema, type ChatEvent, type ChatMessage, type ToolCall } from '@app/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, count, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { repliesBeside, suggestedBeside } from '../chat/group-asks';
import { type RunTool, type ToolOutcome, toolLine } from '../chat/tools';
import type { Db } from '../db';
import { aboutYouSuggestions, chats, messages, user, writerId } from '../db/schema';
import { ConflictException, NotFoundException } from '../errors';
import { describeSecret } from '../files/secrets';
import { shownFact } from '../memory/facts';
import { MemoryService } from '../memory/memory.service';
import { noteError } from '../quiet-errors';
import { DB } from '../tokens';

// How many suggestions may wait for one person's answer at once.
export const WAITING_MAX = 3;
export const CONTENT_MAX = 300;

// Texts compared as the person reads them: spaces and case ignored.
export const plain = (text: string) => text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase();

// Where `piece` is in `about`, when it is a whole line or a whole sentence of it and occurs once; else null.
export function wholeAt(about: string, piece: string): number | null {
  const wanted = piece.trim();
  // One sentence or one line: never a piece across lines, which would take more than it names.
  if (!wanted || /[\r\n]/.test(wanted)) return null;
  const at = about.indexOf(wanted);
  if (at < 0 || about.indexOf(wanted, at + 1) >= 0) return null;
  const before = about.slice(0, at);
  const after = about.slice(at + wanted.length);
  const starts = /(^|\n)[ \t]*$/.test(before) || /[.!?؟。][ \t]+$/.test(before);
  const ends = /^[ \t]*(\n|$)/.test(after) || (/[.!?؟。]$/.test(wanted) && /^[ \t]/.test(after));
  return starts && ends ? at : null;
}

const END = /(?<=[.!?؟。])\s+/u;
// A sentence or line as compared: spaces, case and its closing mark ignored.
const unit = (text: string) =>
  plain(text)
    .replace(/[.!?؟。]+$/u, '')
    .trim();

// Whether About you already says `content`: as one of its whole lines or sentences, never inside a longer one ("I live
// in Riyadh." is not in "I do not live in Riyadh.").
export function alreadyIn(about: string, content: string): boolean {
  const wanted = unit(content);
  if (!wanted) return false;
  return about.split('\n').some((line) => unit(line) === wanted || line.split(END).some((one) => unit(one) === wanted));
}

// From the start of the line before `from` to the end of the line after `to`.
function around(text: string, from: number, to: number) {
  const line = text.lastIndexOf('\n', from - 1);
  const start = line < 0 ? 0 : text.lastIndexOf('\n', line - 1) + 1;
  const next = text.indexOf('\n', to);
  const after = next < 0 ? -1 : text.indexOf('\n', next + 1);
  return { start, end: next < 0 ? text.length : after < 0 ? text.length : after };
}

// About you with the suggestion in it: a change in place of its piece, an addition on a new line at the end. Also the
// lines around where the new text lands, with it and as they were without it, for the secret check. Null when the piece
// to change is not there once, whole.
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
  const { start, end } = around(text, at, at + content.length);
  const near = text.slice(start, end);
  const offset = at - start;
  const nearBefore = near.slice(0, offset) + (replaces?.trim() ?? '') + near.slice(offset + content.length);
  return { text, near, nearBefore };
}

// Whether the suggestion makes a secret where it lands, with the lines next to it ("Door PIN:" and then "4471"). A secret
// that was there before is the person's own and does not block a line beside it.
export const makesSecret = (result: { near: string; nearBefore: string }) =>
  describeSecret(result.near) && !describeSecret(result.nearBefore);

const input = z.object({
  content: z.string().max(CONTENT_MAX).describe('One short sentence, first person.'),
  replaces: z.string().max(1000).optional().describe('For a change: the exact old sentence or line.'),
});

const RESULT = {
  suggested: 'Suggested to the person; nothing is saved until they press Add. Do not ask again in words.',
  changed: 'Suggested to the person; nothing is changed until they press Change. Do not ask again in words.',
  // The line is in the assistant's memory too, until the person adds it.
  kept: 'Saved in your memory, and suggested to the person for About you. Do not save it with remember too, and do not ask again in words.',
  only: 'The line is saved in your memory: do not save it with remember too.',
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

// Whether an event carries a card whose decision must be read before it goes out.
export const carriesCard = (event: ChatEvent) =>
  ((event.type === 'message' || event.type === 'group-message') && event.message.tools.some((call) => call.aboutYou)) ||
  (event.type === 'tool' && Boolean(event.call.aboutYou));

// The cards of these calls with the decisions given: one that waits (or is gone) has none.
export function withDecisions(tools: ToolCall[], decided: Map<string, AboutYouDecision | 'waiting'>): ToolCall[] {
  return tools.map((call) => {
    if (!call.aboutYou) return call;
    const { decision: _, ...card } = call.aboutYou;
    const status = decided.get(card.id);
    return { ...call, aboutYou: status && status !== 'waiting' ? { ...card, decision: status } : card };
  });
}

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
  private readonly logger = new Logger('AboutYou');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(MemoryService) private readonly memory: MemoryService,
  ) {}

  // The tool of a reply in the person's own chat, or in a group's.
  tool(context: SuggestContext): RunTool {
    return {
      input,
      description: 'Suggest a line for About you. Nothing goes to About you until the person answers the card.',
      pending: 'Suggesting for About you…',
      run: async (raw, { callId }) => {
        if (!callId) return refused(RESULT.once);
        return this.suggest({ ...context, callId }, input.parse(raw));
      },
    };
  }

  // The line goes in the assistant's memory as well, so that nothing is lost when the person does not answer: with its
  // card, and when it gets no card only because other cards wait.
  async suggest(
    context: SuggestContext & { callId: string },
    line: { content: string; replaces?: string },
  ): Promise<ToolOutcome> {
    const { keep, ...outcome } = await this.card(context, line);
    const content = line.content.trim();
    // The card is made already: when its line cannot be kept, it stands as with memory off.
    const kept =
      keep &&
      (await this.memory.keep(context.assistantId, context.userId, content).catch((error) => {
        this.logger.warn(`A suggested line was not kept in memory: ${noteError('memory', error)}`);
        return false;
      }));
    if (!kept) return outcome;
    return outcome.aboutYou
      ? { ...outcome, output: RESULT.kept, aboutYou: { ...outcome.aboutYou, kept: true } }
      : {
          output: `${outcome.output} ${RESULT.only}`,
          status: 'done',
          ...toolLine('toolLines.savedToMemory', { note: shownFact(content) }),
        };
  }

  private async card(
    context: SuggestContext & { callId: string },
    { content: raw, replaces: piece }: { content: string; replaces?: string },
  ): Promise<ToolOutcome & { keep?: boolean }> {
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
        output: row.replaces ? RESULT.changed : RESULT.suggested,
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
      if (replayed) return { ...card(replayed), keep: replayed.status === 'waiting' };
      const result = applied(about, content, replaces);
      if (describeSecret(content) || (replaces && describeSecret(replaces)) || (result && makesSecret(result)))
        return refused(RESULT.secret, 'Not suggested: it looked like a password or a code.');
      if (!result) return refused(RESULT.replaces);
      if (alreadyIn(about, content)) return { output: RESULT.there, status: 'done', summary: 'Already in About you' };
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
      if (waiting.length >= WAITING_MAX) return { ...refused(RESULT.full), keep: true };
      const [ofReply] = await tx
        .select({ n: count() })
        .from(aboutYouSuggestions)
        .where(eq(aboutYouSuggestions.replyId, context.replyId));
      if ((ofReply?.n ?? 0) > 0) return { ...refused(RESULT.once), keep: true };
      const [beside] = await tx
        .select({ id: aboutYouSuggestions.id })
        .from(aboutYouSuggestions)
        .where(
          and(
            sql`${aboutYouSuggestions.replyId} in ${repliesBeside(context.replyId)}`,
            ne(aboutYouSuggestions.status, 'added'),
          ),
        )
        .limit(1);
      if (beside) return { ...refused(suggestedBeside('About you')), keep: true };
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
      return { ...card(saved), keep: true };
    });
  }

  // The person's answer. Only the person it belongs to, through its reply, chat and assistant; only while it waits.
  // What was added leaves the memory of the assistant that suggested it: it is kept in one place.
  async answer(userId: string, id: string, decision: 'add' | 'dismiss'): Promise<{ replyId: string; chatId: string }> {
    const { assistantId, content, ...answered } = await this.decide(userId, id, decision);
    if (decision === 'add' && assistantId)
      // After the save, which stands even when this fails: then the line is in both places.
      await this.memory
        .drop(assistantId, userId, content)
        .catch((error) => this.logger.warn(`A line stayed in memory too: ${noteError('memory', error)}`));
    return answered;
  }

  private async decide(userId: string, id: string, decision: 'add' | 'dismiss') {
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
            eq(writerId, aboutYouSuggestions.assistantId),
          ),
        )
        .for('update', { of: aboutYouSuggestions });
      if (!found || !person) throw new NotFoundException('aboutYou.suggestionGone');
      const { suggestion } = found;
      if (suggestion.status !== 'waiting') throw new ConflictException('aboutYou.answered');
      if (decision === 'add') {
        const about = person.aboutYou;
        // An addition already there counts as added, even when About you is full.
        const there = !suggestion.replaces && alreadyIn(about, suggestion.content);
        if (!there) {
          const result = applied(about, suggestion.content, suggestion.replaces);
          if (!result) throw new ConflictException('aboutYou.lineGone');
          if (makesSecret(result)) throw new ConflictException('aboutYou.secret');
          if (!AboutYouSchema.safeParse({ aboutYou: result.text }).success)
            throw new ConflictException('aboutYou.full');
          await tx.update(user).set({ aboutYou: result.text }).where(eq(user.id, userId));
        }
      }
      await tx
        .update(aboutYouSuggestions)
        .set({ status: decision === 'add' ? 'added' : 'dismissed', answeredAt: new Date() })
        .where(eq(aboutYouSuggestions.id, id));
      return {
        replyId: suggestion.replyId ?? '',
        chatId: suggestion.chatId ?? '',
        assistantId: suggestion.assistantId,
        content: suggestion.content,
      };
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
    return withDecisions(tools, await this.decisions(userId, tools));
  }

  // A message or a call as it goes out to the person's pages, its card's decision read from the table: the call never
  // holds it, so that no later write of the reply can bring back a waiting card.
  async markMessage(userId: string, message: ChatMessage): Promise<ChatMessage> {
    return message.tools.some((call) => call.aboutYou)
      ? { ...message, tools: await this.marked(userId, message.tools) }
      : message;
  }

  async markEvent(userId: string, event: ChatEvent): Promise<ChatEvent> {
    if (event.type === 'message' || event.type === 'group-message')
      return { ...event, message: await this.markMessage(userId, event.message) };
    if (event.type === 'tool' && event.call.aboutYou) {
      const [call] = await this.marked(userId, [event.call]);
      return call ? { ...event, call } : event;
    }
    return event;
  }

  // The waiting suggestions of a chat (reset) or of an assistant (deletion) go; dismissed ones stay for the person.
  async forgetWaiting(db: Pick<Db, 'delete' | 'update'>, which: { chatId: string } | { assistantIds: string[] }) {
    if ('assistantIds' in which && which.assistantIds.length === 0) return;
    await db.delete(aboutYouSuggestions).where(
      and(
        eq(aboutYouSuggestions.status, 'waiting'),
        // A reset keeps its newest messages: only the cards whose reply it deleted go.
        'chatId' in which
          ? and(eq(aboutYouSuggestions.chatId, which.chatId), sql`${aboutYouSuggestions.replyId} is null`)
          : inArray(aboutYouSuggestions.assistantId, which.assistantIds),
      ),
    );
    // Those that stay lose their links here: left to the keys, the deletion that follows can fail (see deleteSpace).
    if ('assistantIds' in which)
      await db
        .update(aboutYouSuggestions)
        .set({ assistantId: null, chatId: null, replyId: null })
        .where(inArray(aboutYouSuggestions.assistantId, which.assistantIds));
  }
}
