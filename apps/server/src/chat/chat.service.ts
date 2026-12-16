import { randomUUID } from 'node:crypto';
import { AiError } from '@app/ai';
import type { ChatMessage, ChatView, Personality } from '@app/contracts';
import {
  BadRequestException,
  type BeforeApplicationShutdown,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, lt, max, notInArray, sql } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import type { Db } from '../db';
import { assistants, chats, messages, spaces, user } from '../db/schema';
import { SettingsStore } from '../settings/settings-store';
import { DB } from '../tokens';
import { ChatEvents } from './events';
import { conversationOf, HISTORY_MAX_CHARS, instructionsFor } from './instructions';

type ChatRow = typeof chats.$inferSelect;
type MessageRow = typeof messages.$inferSelect;

// A reply that is being written. `ended` is set once, by whatever ends it first.
type Run = {
  id: string;
  seq: number;
  attempt: number;
  chatId: string;
  userId: string;
  text: string;
  controller: AbortController;
  ended: Promise<ChatMessage | null> | null;
};

// How many of a chat's newest messages a page is given, until long chats can show earlier ones.
const SHOWN_MESSAGES = 200;
// How many of the newest messages are read for the conversation; `conversationOf` then keeps what fits.
const HISTORY_ROWS = 500;
// How often the text of a reply in progress is written to its row.
const CHECKPOINT_MS = 1000;

const NO_MODEL = 'No AI model is set up yet. An admin can connect one in Settings, under AI and voice.';
const STILL_REPLYING = 'The assistant is still replying. Stop it, or wait until it has finished.';
const INTERRUPTED = 'Yana restarted while this reply was being written.';
const EMPTY_REPLY = 'The AI returned an empty reply.';
const UNEXPECTED = 'Something went wrong while this reply was being written.';

const view = (row: MessageRow): ChatMessage => ({
  id: row.id,
  seq: row.seq,
  role: row.role,
  text: row.text,
  status: row.status,
  attempt: row.attempt,
  error: row.error,
  createdAt: row.createdAt.toISOString(),
});

// PostgreSQL's code for a row that breaks a unique index, here the one reply in progress of a chat.
function isUniqueViolation(error: unknown): boolean {
  const code = (value: unknown) => (typeof value === 'object' && value !== null ? Reflect.get(value, 'code') : null);
  return code(error) === '23505' || code(error instanceof Error ? error.cause : null) === '23505';
}

// The chats of the signed-in person: every query is limited to their own rows. A reply is written by this process,
// apart from any request, so it goes on when the page closes. A `streaming` row is true only while its run is in
// `runs`; one without a run was cut off, and is ended as failed the next time its chat is used.
@Injectable()
export class ChatService implements BeforeApplicationShutdown {
  private readonly logger = new Logger('Chat');
  private readonly runs = new Map<string, Run>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(ChatEvents) private readonly events: ChatEvents,
  ) {}

  // The chat of one of the person's assistants, made the first time it is opened, with its newest messages.
  async open(userId: string, assistantId: string): Promise<ChatView> {
    const [assistant] = await this.db
      .select({ id: assistants.id })
      .from(assistants)
      .where(and(eq(assistants.id, assistantId), eq(assistants.userId, userId)));
    if (!assistant) throw new NotFoundException('This assistant no longer exists');
    await this.db.insert(chats).values({ userId, assistantId }).onConflictDoNothing();
    const [chat] = await this.db
      .select()
      .from(chats)
      .where(and(eq(chats.assistantId, assistantId), eq(chats.userId, userId)));
    if (!chat) throw new NotFoundException('This chat no longer exists');
    await this.settleOrphans(chat);
    const rows = await this.db
      .select()
      .from(messages)
      .where(eq(messages.chatId, chat.id))
      .orderBy(desc(messages.seq))
      .limit(SHOWN_MESSAGES);
    return {
      chatId: chat.id,
      messages: rows.reverse().map((row) => {
        // The row of a reply in progress is up to a second behind what its run has.
        const run = this.runs.get(row.id);
        return run && row.status === 'streaming' && run.attempt === row.attempt
          ? { ...view(row), text: run.text }
          : view(row);
      }),
    };
  }

  // Saves the person's message and starts the reply to it.
  async send(userId: string, chatId: string, text: string): Promise<{ message: ChatMessage; reply: ChatMessage }> {
    const chat = await this.own(userId, chatId);
    if (!(await this.ai.defaultModel())) throw new BadRequestException(NO_MODEL);
    await this.settleOrphans(chat);
    // The run is known before its row exists, so that the row is never taken for one that was cut off.
    const run = this.register(chat, randomUUID());
    let rows: MessageRow[];
    try {
      rows = await this.db
        .insert(messages)
        .values([
          { chatId: chat.id, role: 'user', text },
          { id: run.id, chatId: chat.id, role: 'assistant', status: 'streaming' },
        ])
        .returning();
    } catch (error) {
      this.forget(run);
      if (isUniqueViolation(error)) throw new ConflictException(STILL_REPLYING);
      throw error;
    }
    const message = rows.find((row) => row.role === 'user');
    const reply = rows.find((row) => row.id === run.id);
    if (!message || !reply) {
      this.forget(run);
      throw new Error('The message was not saved');
    }
    this.publish(chat, message);
    this.start(run, chat, reply);
    return { message: view(message), reply: view(reply) };
  }

  // Stops a reply in progress and keeps the text it has. Null when it was not being written.
  async stop(userId: string, chatId: string, messageId: string): Promise<ChatMessage | null> {
    const chat = await this.own(userId, chatId);
    const run = this.runs.get(messageId);
    if (run?.chatId === chat.id) return this.finish(run, 'stopped');
    await this.settleOrphans(chat);
    return null;
  }

  // Writes a failed reply again, in the same message. Only the chat's newest message can be tried again, and only one
  // request wins when several ask at once.
  async retry(userId: string, chatId: string, messageId: string): Promise<ChatMessage> {
    const chat = await this.own(userId, chatId);
    if (!(await this.ai.defaultModel())) throw new BadRequestException(NO_MODEL);
    if (this.runs.has(messageId)) throw new ConflictException(STILL_REPLYING);
    const run = this.register(chat, messageId);
    const newest = this.db
      .select({ seq: max(messages.seq) })
      .from(messages)
      .where(eq(messages.chatId, chat.id));
    let reply: MessageRow | undefined;
    try {
      [reply] = await this.db
        .update(messages)
        .set({ status: 'streaming', text: '', error: null, attempt: sql`${messages.attempt} + 1` })
        .where(
          and(
            eq(messages.id, messageId),
            eq(messages.chatId, chat.id),
            eq(messages.role, 'assistant'),
            eq(messages.status, 'failed'),
            eq(messages.seq, sql`(${newest})`),
          ),
        )
        .returning();
    } finally {
      if (!reply) this.forget(run);
    }
    if (!reply) throw new ConflictException('This reply can no longer be tried again.');
    this.start(run, chat, reply);
    return view(reply);
  }

  // A clean shutdown ends the replies in progress, so that they show as cut off and can be tried again.
  async beforeApplicationShutdown(): Promise<void> {
    await Promise.all([...this.runs.values()].map((run) => this.finish(run, 'failed', INTERRUPTED)));
  }

  private async own(userId: string, chatId: string): Promise<ChatRow> {
    const [chat] = await this.db
      .select()
      .from(chats)
      .where(and(eq(chats.id, chatId), eq(chats.userId, userId)));
    if (!chat) throw new NotFoundException('This chat no longer exists');
    return chat;
  }

  private publish(chat: ChatRow, row: MessageRow): void {
    this.events.publish(chat.userId, { type: 'message', chatId: chat.id, message: view(row) });
  }

  private register(chat: ChatRow, id: string): Run {
    const run: Run = {
      id,
      seq: 0,
      attempt: 0,
      chatId: chat.id,
      userId: chat.userId,
      text: '',
      controller: new AbortController(),
      ended: null,
    };
    this.runs.set(id, run);
    return run;
  }

  private forget(run: Run): void {
    if (this.runs.get(run.id) === run) this.runs.delete(run.id);
  }

  private start(run: Run, chat: ChatRow, reply: MessageRow): void {
    run.seq = reply.seq;
    run.attempt = reply.attempt;
    this.publish(chat, reply);
    void this.write(run);
  }

  // The reply's row while it is still this run's to change.
  private mine(run: Run) {
    return and(eq(messages.id, run.id), eq(messages.attempt, run.attempt), eq(messages.status, 'streaming'));
  }

  // Ends replies that were cut off: a restart, or an ending that could not be written.
  private async settleOrphans(chat: ChatRow): Promise<void> {
    const running = [...this.runs.values()].filter((run) => run.chatId === chat.id).map((run) => run.id);
    const rows = await this.db
      .update(messages)
      .set({ status: 'failed', error: INTERRUPTED })
      .where(
        and(
          eq(messages.chatId, chat.id),
          eq(messages.status, 'streaming'),
          running.length > 0 ? notInArray(messages.id, running) : undefined,
        ),
      )
      .returning();
    for (const row of rows) this.publish(chat, row);
  }

  // Writes the reply: asks the model, tells the pages each piece, and ends the reply. It never throws.
  private async write(run: Run): Promise<void> {
    try {
      const model = await this.ai.defaultModel();
      if (!model) throw new BadRequestException(NO_MODEL);
      const request = await this.request(run, model.contextWindow);
      let saved = Date.now();
      for await (const piece of this.ai.streamReply(model.ref, request, run.controller.signal)) {
        if (run.ended) break;
        this.events.publish(run.userId, {
          type: 'delta',
          chatId: run.chatId,
          messageId: run.id,
          attempt: run.attempt,
          offset: run.text.length,
          text: piece,
        });
        run.text += piece;
        if (Date.now() - saved >= CHECKPOINT_MS) {
          saved = Date.now();
          await this.checkpoint(run);
        }
      }
      await (run.text.trim() === '' ? this.finish(run, 'failed', EMPTY_REPLY) : this.finish(run, 'complete'));
    } catch (error) {
      const known = error instanceof AiError || error instanceof HttpException;
      if (!known) this.logger.error(`A reply failed: ${error instanceof Error ? error.name : 'unknown error'}`);
      await this.finish(run, 'failed', known ? error.message : UNEXPECTED);
    }
  }

  // What the model is sent: the instructions, and the conversation before the reply.
  private async request(run: Run, contextWindow: number | null) {
    const [found] = await this.db
      .select({ assistant: assistants, space: spaces, person: user })
      .from(chats)
      .innerJoin(assistants, eq(assistants.id, chats.assistantId))
      .innerJoin(spaces, eq(spaces.id, assistants.spaceId))
      .innerJoin(user, eq(user.id, chats.userId))
      .where(eq(chats.id, run.chatId));
    if (!found) throw new NotFoundException('This chat no longer exists');
    const { assistant, space, person } = found;
    const zone = space.timeZone ?? person.timeZone ?? (await this.settings.get()).timeZone;
    const before = await this.db
      .select()
      .from(messages)
      .where(and(eq(messages.chatId, run.chatId), lt(messages.seq, run.seq)))
      .orderBy(desc(messages.seq))
      .limit(HISTORY_ROWS);
    return {
      system: instructionsFor({
        assistant: {
          name: assistant.name,
          personality: assistant.personality as Personality | null,
          instructions: assistant.instructions,
        },
        person: person.name.trim().split(/\s+/)[0] || 'the person',
        space: space.name,
        aboutYou: person.aboutYou,
        spaceAboutYou: space.aboutYou,
        now: new Date(),
        zone,
      }),
      // A model with a small context window gets less of a long chat: as many characters as its window has tokens.
      messages: conversationOf(before.reverse(), zone, Math.min(HISTORY_MAX_CHARS, contextWindow ?? HISTORY_MAX_CHARS)),
    };
  }

  // Keeps the text so far in the row, so that a crash loses a second of it at most. A row that is gone, as when the
  // assistant was deleted, ends the run.
  private async checkpoint(run: Run): Promise<void> {
    const rows = await this.db
      .update(messages)
      .set({ text: run.text })
      .where(this.mine(run))
      .returning({ id: messages.id });
    if (rows.length === 0 && !run.ended) {
      run.ended = Promise.resolve(null);
      run.controller.abort();
      this.forget(run);
    }
  }

  // Ends a reply, once: the first caller decides how. It stops the model, writes the row and tells the pages. Null
  // when the row was gone, or could not be written; `settleOrphans` then ends it later.
  private finish(
    run: Run,
    status: 'complete' | 'stopped' | 'failed',
    error: string | null = null,
  ): Promise<ChatMessage | null> {
    run.ended ??= (async () => {
      run.controller.abort();
      try {
        const [row] = await this.db
          .update(messages)
          .set({ status, text: run.text, error })
          .where(this.mine(run))
          .returning();
        if (!row) return null;
        const message = view(row);
        this.events.publish(run.userId, { type: 'message', chatId: run.chatId, message });
        return message;
      } catch {
        this.logger.error('The end of a reply could not be saved');
        return null;
      } finally {
        this.forget(run);
      }
    })();
    return run.ended;
  }
}
