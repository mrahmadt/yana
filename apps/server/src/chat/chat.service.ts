import { randomUUID } from 'node:crypto';
import { AiError, type ChatTool } from '@app/ai';
import type { ChatMessage, ChatView, ModelRef, Personality, ReadMark, ToolCall } from '@app/contracts';
import {
  BadRequestException,
  type BeforeApplicationShutdown,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { and, desc, eq, inArray, lt, max, sql } from 'drizzle-orm';
import { AiService } from '../ai/ai.service';
import type { Db } from '../db';
import { assistants, chats, messages, spaces, user } from '../db/schema';
import { FactsService, factLine, type LearnJob } from '../memory/facts';
import { MemoryService } from '../memory/memory.service';
import { charsOf, NOTES_MAX_CHARS } from '../memory/notes';
import { kindOf } from '../quiet-errors';
import { SettingsStore } from '../settings/settings-store';
import { DB } from '../tokens';
import { ChatEvents } from './events';
import { conversationOf, HISTORY_MAX_CHARS, instructionsFor, recallBlock, stampOf } from './instructions';
import type { RunTool, ToolOutcome } from './tools';

type ChatRow = typeof chats.$inferSelect;
type MessageRow = typeof messages.$inferSelect;
type Model = { ref: ModelRef; contextWindow: number | null };

// A reply that is being written. It is in `runs` before its row says `streaming`, with `attempt` 0 until the row is
// written. `ended` is set once, by whatever ends it first.
type Run = {
  id: string;
  seq: number;
  attempt: number;
  chatId: string;
  assistantId: string;
  userId: string;
  model: Model;
  text: string;
  // Its tool calls as the page shows them, and what each tool did once it has run.
  tools: ToolCall[];
  outcomes: Map<string, ToolOutcome & { name: string }>;
  // The tools that are running, which the end of the reply waits for.
  running: Set<Promise<unknown>>;
  controller: AbortController;
  ended: Promise<ChatMessage | null> | null;
  // With Advanced memory: what learning after the reply needs.
  learn?: LearnJob;
};

// How many of a chat's newest messages a page is given, until long chats can show earlier ones.
const SHOWN_MESSAGES = 200;
// How many of the newest messages are read for the conversation; `conversationOf` then keeps what fits.
const HISTORY_ROWS = 500;
// The text of a reply in progress is written to its row when a piece arrives this long after the last write.
const CHECKPOINT_MS = 1000;

const NO_MODEL = 'No AI model is set up yet. An admin can connect one in Settings, under AI and voice.';
const STILL_REPLYING = 'The assistant is still replying. Stop it, or wait until it has finished.';
const NOT_RETRYABLE = 'This reply can no longer be tried again.';
const INTERRUPTED = 'Yana restarted while this reply was being written.';
const EMPTY_REPLY = 'The AI returned an empty reply.';
const UNEXPECTED = 'Something went wrong while this reply was being written.';
const CUT_SHORT = 'Stopped before it finished.';
// The most calls of the model in one reply, its tool calls between them.
const MAX_STEPS = 6;

const view = (row: MessageRow): ChatMessage => ({
  id: row.id,
  seq: row.seq,
  role: row.role,
  text: row.text,
  status: row.status,
  attempt: row.attempt,
  error: row.error,
  tools: row.tools as ToolCall[],
  createdAt: row.createdAt.toISOString(),
});

// The calls that had not ended when their reply did, as failed.
const withEnded = (tools: ToolCall[]): ToolCall[] =>
  tools.map((call) => (call.status === 'running' ? { ...call, status: 'failed', summary: CUT_SHORT } : call));

// PostgreSQL's code for a row that breaks a unique index, here the one reply in progress of a chat.
const isUniqueViolation = (error: unknown) => kindOf(error) === '23505';

// The chats of the signed-in person: every query is limited to their own rows. A reply is written by this process,
// apart from any request, so it goes on when the page closes. A `streaming` row is true only while its run is in
// `runs`; one without a run was cut off, and is ended as failed the next time its chat is used.
@Injectable()
export class ChatService implements BeforeApplicationShutdown, OnApplicationBootstrap {
  private readonly logger = new Logger('Chat');
  private readonly runs = new Map<string, Run>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(ChatEvents) private readonly events: ChatEvents,
    @Inject(MemoryService) private readonly memory: MemoryService,
    @Inject(FactsService) private readonly facts: FactsService,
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
    await this.settleOrphan(chat);
    const rows = await this.db
      .select()
      .from(messages)
      .where(eq(messages.chatId, chat.id))
      .orderBy(desc(messages.seq))
      .limit(SHOWN_MESSAGES);
    return {
      chatId: chat.id,
      messages: rows.reverse().map((row) => {
        // The row of a reply in progress is behind what its run has.
        const run = this.runs.get(row.id);
        return run && row.status === 'streaming' && run.attempt === row.attempt
          ? { ...view(row), text: run.text, tools: run.tools }
          : view(row);
      }),
    };
  }

  // Saves the person's message and starts the reply to it.
  async send(userId: string, chatId: string, text: string): Promise<{ message: ChatMessage; reply: ChatMessage }> {
    const chat = await this.own(userId, chatId);
    const model = await this.model();
    await this.settleOrphan(chat);
    const run = this.register(chat, randomUUID(), model);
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
      // The database's error holds the message's text, so it is not passed on to be logged.
      this.logger.error(`A message could not be saved: ${kindOf(error)}`);
      throw new InternalServerErrorException('The message could not be saved. Try again.');
    }
    const message = rows.find((row) => row.role === 'user');
    const reply = rows.find((row) => row.id === run.id);
    if (!message || !reply) {
      this.forget(run);
      throw new InternalServerErrorException('The message could not be saved. Try again.');
    }
    this.publish(chat, message);
    this.start(run, chat, reply);
    return { message: view(message), reply: view(reply) };
  }

  // Stops the try of a reply that the person saw, and keeps the text it has. Null when that try is not being written.
  async stop(userId: string, chatId: string, messageId: string, attempt: number): Promise<ChatMessage | null> {
    const chat = await this.own(userId, chatId);
    const run = this.runs.get(messageId);
    if (run?.chatId === chat.id && run.attempt === attempt) return this.finish(run, 'stopped');
    await this.settleOrphan(chat);
    return null;
  }

  // Writes a failed reply again, in the same message. Only the chat's newest message can be tried again, only the
  // try that the person saw, and only one request wins when several ask at once.
  async retry(userId: string, chatId: string, messageId: string, attempt: number): Promise<ChatMessage> {
    const chat = await this.own(userId, chatId);
    const model = await this.model();
    if (this.runs.has(messageId)) throw new ConflictException(STILL_REPLYING);
    const run = this.register(chat, messageId, model);
    const newest = this.db
      .select({ seq: max(messages.seq) })
      .from(messages)
      .where(eq(messages.chatId, chat.id));
    let reply: MessageRow | undefined;
    try {
      [reply] = await this.db
        .update(messages)
        .set({ status: 'streaming', text: '', error: null, tools: [], attempt: sql`${messages.attempt} + 1` })
        .where(
          and(
            eq(messages.id, messageId),
            eq(messages.chatId, chat.id),
            eq(messages.role, 'assistant'),
            eq(messages.status, 'failed'),
            eq(messages.attempt, attempt),
            eq(messages.seq, sql`(${newest})`),
          ),
        )
        .returning();
    } catch (error) {
      // A message that was sent at the same moment has its reply in progress.
      if (!isUniqueViolation(error)) throw error;
    } finally {
      if (!reply) this.forget(run);
    }
    if (!reply) throw new ConflictException(NOT_RETRYABLE);
    this.start(run, chat, reply);
    return view(reply);
  }

  // The person saw this try of a reply: their other pages and the sidebar stop showing it as new. Only an ended reply
  // of the chat counts, and what they saw never goes back.
  async read(userId: string, chatId: string, messageId: string, attempt: number): Promise<ReadMark> {
    const chat = await this.own(userId, chatId);
    const [reply] = await this.db
      .select({ seq: messages.seq, attempt: messages.attempt })
      .from(messages)
      .where(
        and(
          eq(messages.id, messageId),
          eq(messages.chatId, chat.id),
          eq(messages.role, 'assistant'),
          eq(messages.attempt, attempt),
          inArray(messages.status, ['complete', 'failed', 'stopped']),
        ),
      );
    if (!reply) throw new NotFoundException('This reply is not there any more');
    const [updated] = await this.db
      .update(chats)
      .set({ readSeq: reply.seq, readAttempt: reply.attempt })
      .where(
        and(
          eq(chats.id, chat.id),
          sql`(${chats.readSeq}, ${chats.readAttempt}) < (${reply.seq}::bigint, ${reply.attempt}::integer)`,
        ),
      )
      .returning({ seq: chats.readSeq, attempt: chats.readAttempt });
    // Another request may have moved it further meanwhile: the answer is what was seen as it is now.
    const [current] = updated
      ? [updated]
      : await this.db
          .select({ seq: chats.readSeq, attempt: chats.readAttempt })
          .from(chats)
          .where(eq(chats.id, chat.id));
    const read = current ?? { seq: chat.readSeq, attempt: chat.readAttempt };
    if (updated)
      this.events.publish(chat.userId, { type: 'read', chatId: chat.id, assistantId: chat.assistantId, read });
    return read;
  }

  // At start, before any request: a reply left `streaming` by a crash or a restart belongs to no run, so it is ended as
  // failed now, and no assistant shows as working for ever. This holds because one Yana server process owns its
  // database; a second process on the same database would end the first one's live replies.
  async onApplicationBootstrap(): Promise<void> {
    const rows = await this.db
      .select({ id: messages.id, attempt: messages.attempt, tools: messages.tools })
      .from(messages)
      .where(eq(messages.status, 'streaming'));
    for (const row of rows) {
      if (this.runs.has(row.id)) continue;
      await this.db
        .update(messages)
        .set({ status: 'failed', error: INTERRUPTED, tools: withEnded(row.tools as ToolCall[]) })
        .where(and(eq(messages.id, row.id), eq(messages.attempt, row.attempt), eq(messages.status, 'streaming')));
    }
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

  // The model that writes the replies: the server's default assistant model.
  private async model(): Promise<Model> {
    const model = await this.ai.defaultModel();
    if (!model) throw new BadRequestException(NO_MODEL);
    return model;
  }

  // Tells the person's pages that a message changed after it ended, as when learning added lines to a reply.
  private async tell({ chatId, messageId }: { chatId: string; messageId: string }): Promise<void> {
    const [found] = await this.db
      .select({ message: messages, userId: chats.userId, assistantId: chats.assistantId })
      .from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(and(eq(messages.id, messageId), eq(messages.chatId, chatId)));
    if (found)
      this.events.publish(found.userId, {
        type: 'message',
        chatId,
        assistantId: found.assistantId,
        message: view(found.message),
      });
  }

  private publish(chat: ChatRow, row: MessageRow): void {
    this.events.publish(chat.userId, {
      type: 'message',
      chatId: chat.id,
      assistantId: chat.assistantId,
      message: view(row),
    });
  }

  private register(chat: ChatRow, id: string, model: Model): Run {
    const run: Run = {
      id,
      seq: 0,
      attempt: 0,
      chatId: chat.id,
      assistantId: chat.assistantId,
      userId: chat.userId,
      model,
      text: '',
      tools: [],
      outcomes: new Map(),
      running: new Set(),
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

  // Ends a reply that was cut off: by a restart, or because its ending could not be written. A chat has one
  // `streaming` row at most. Its run is in `runs` before the row is written, so a row that is read first and has no
  // run after that belongs to no one.
  private async settleOrphan(chat: ChatRow): Promise<void> {
    const [row] = await this.db
      .select({ id: messages.id, attempt: messages.attempt, tools: messages.tools })
      .from(messages)
      .where(and(eq(messages.chatId, chat.id), eq(messages.status, 'streaming')));
    if (!row || this.runs.has(row.id)) return;
    const [ended] = await this.db
      .update(messages)
      .set({ status: 'failed', error: INTERRUPTED, tools: withEnded(row.tools as ToolCall[]) })
      .where(and(eq(messages.id, row.id), eq(messages.attempt, row.attempt), eq(messages.status, 'streaming')))
      .returning();
    if (ended) this.publish(chat, ended);
  }

  // Writes the reply: asks the model, tells the pages each piece and each tool call, and ends the reply. It never
  // throws.
  private async write(run: Run): Promise<void> {
    try {
      const request = await this.request(run);
      let saved = Date.now();
      for await (const part of this.ai.streamReply(run.model.ref, request, run.controller.signal)) {
        if (run.ended) break;
        if (part.type === 'text') {
          this.events.publish(run.userId, {
            type: 'delta',
            chatId: run.chatId,
            messageId: run.id,
            attempt: run.attempt,
            offset: run.text.length,
            text: part.text,
          });
          run.text += part.text;
        } else if (part.type === 'tool-call') {
          const tool = request.runTools[part.name];
          this.setCall(run, {
            id: part.id,
            name: part.name,
            offset: run.text.length,
            status: 'running',
            summary: tool?.pending ?? 'Working…',
          });
        } else {
          this.settleCall(run, part.id);
        }
        if (Date.now() - saved >= CHECKPOINT_MS) {
          saved = Date.now();
          await this.checkpoint(run);
        }
      }
      // A reply that only called tools has said what it did through them.
      const said = run.text.trim() !== '' || run.tools.some((call) => call.status === 'done');
      await (said ? this.finish(run, 'complete') : this.finish(run, 'failed', EMPTY_REPLY));
    } catch (error) {
      const known = error instanceof AiError || error instanceof HttpException;
      if (!known) this.logger.error(`A reply failed: ${kindOf(error)}`);
      await this.finish(run, 'failed', known ? error.message : UNEXPECTED);
    }
  }

  // Adds a tool call of the reply, or brings it up to date, and tells the pages.
  private setCall(run: Run, call: ToolCall): void {
    const index = run.tools.findIndex((item) => item.id === call.id);
    if (index === -1) run.tools.push(call);
    else run.tools[index] = { ...call, offset: run.tools[index]?.offset ?? call.offset };
    const current = run.tools.find((item) => item.id === call.id) ?? call;
    this.events.publish(run.userId, {
      type: 'tool',
      chatId: run.chatId,
      messageId: run.id,
      attempt: run.attempt,
      call: current,
    });
  }

  // A tool call that has ended: as its tool said, or failed when the tool did not run to its end.
  private settleCall(run: Run, id: string): void {
    const call = run.tools.find((item) => item.id === id);
    if (call?.status !== 'running') return;
    const outcome = run.outcomes.get(id);
    this.setCall(run, {
      ...call,
      status: outcome?.status ?? 'failed',
      summary: outcome?.summary ?? 'Couldn’t finish this.',
    });
  }

  // The tools of a reply as the model calls them. A tool runs only while its reply is being written, and what it did
  // is kept for the page.
  private chatTools(run: Run, tools: Record<string, RunTool>): Record<string, ChatTool> {
    return Object.fromEntries(
      Object.entries(tools).map(([name, tool]) => [
        name,
        {
          description: tool.description,
          input: tool.input,
          run: async (input: unknown, { id }: { id: string }) => {
            if (run.ended) return { error: 'The reply was stopped, so this did not run.' };
            const running = tool.run(input);
            run.running.add(running);
            try {
              const outcome = await running;
              run.outcomes.set(id, { ...outcome, name });
              return outcome.output;
            } finally {
              run.running.delete(running);
            }
          },
        },
      ]),
    );
  }

  // What the model is sent: the instructions, and the conversation before the reply.
  private async request(run: Run) {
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
    const firstName = person.name.trim().split(/\s+/)[0] || 'the person';
    const before = (
      await this.db
        .select()
        .from(messages)
        .where(and(eq(messages.chatId, run.chatId), lt(messages.seq, run.seq)))
        .orderBy(desc(messages.seq))
        .limit(HISTORY_ROWS)
    ).reverse();
    // What the person wrote since the last reply: what memory looks for.
    const lastReply = before.findLastIndex((row) => row.role === 'assistant');
    const newest = before
      .slice(lastReply + 1)
      .map((row) => row.text)
      .join('\n')
      .slice(-4000);
    const memory = await this.memory.forReply(assistant.id, person.id, newest);
    const runTools = memory?.tools ?? {};
    if (memory?.kind === 'advanced')
      run.learn = {
        assistantId: assistant.id,
        userId: person.id,
        replyId: run.id,
        attempt: run.attempt,
        recalled: memory.recalled,
        stamp: (at) => stampOf(at, zone),
      };
    const instructions = (canSave: boolean) =>
      instructionsFor({
        assistant: {
          name: assistant.name,
          personality: assistant.personality as Personality | null,
          instructions: assistant.instructions,
        },
        person: firstName,
        space: space.name,
        aboutYou: person.aboutYou,
        spaceAboutYou: space.aboutYou,
        now: new Date(),
        zone,
        ...(memory && {
          memory:
            memory.kind === 'basic'
              ? {
                  kind: 'basic' as const,
                  notes: memory.notes,
                  used: `${charsOf(memory.notes.trim())} of ${NOTES_MAX_CHARS} characters`,
                  canSave,
                }
              : { kind: 'advanced' as const, canSave },
        }),
      });
    const conversation = conversationOf(
      before.map((row) => ({ ...row, tools: row.tools as ToolCall[] })),
      zone,
      Math.min(HISTORY_MAX_CHARS, run.model.contextWindow ?? HISTORY_MAX_CHARS),
      new Set(Object.keys(runTools)),
    );
    // The facts that fit go with the person's newest message, in this request only: in the instructions they would
    // change the start of every request, and the provider's cache of the conversation would be lost.
    const last = conversation.at(-1);
    const block = memory?.kind === 'advanced' ? recallBlock(firstName, memory.recalled.map(factLine)) : '';
    if (block && last?.role === 'user') last.content = `${last.content}\n\n${block}`;
    return {
      system: instructions(true),
      systemWithoutTools: instructions(false),
      tools: this.chatTools(run, runTools),
      runTools,
      maxSteps: MAX_STEPS,
      // A model with a small context window gets less of a long chat: as many characters as its window has tokens.
      messages: conversation,
    };
  }

  // Keeps the text so far in the row, so that a crash loses only the newest of it. A row that is gone, as when the
  // assistant was deleted, ends the run.
  private async checkpoint(run: Run): Promise<void> {
    const rows = await this.db
      .update(messages)
      .set({ text: run.text, tools: run.tools })
      .where(this.mine(run))
      .returning({ id: messages.id });
    if (rows.length === 0 && !run.ended) {
      run.ended = Promise.resolve(null);
      run.controller.abort();
      this.forget(run);
    }
  }

  // Ends a reply, once: the first caller decides how. It stops the model, waits for a tool that is running, writes the
  // row and tells the pages. Null
  // when the row was gone, or could not be written; `settleOrphan` then ends it later.
  private finish(
    run: Run,
    status: 'complete' | 'stopped' | 'failed',
    error: string | null = null,
  ): Promise<ChatMessage | null> {
    run.ended ??= (async () => {
      run.controller.abort();
      try {
        // A tool that is writing ends first, so that what it did is in the reply.
        await Promise.allSettled([...run.running]);
        // A tool can run before the reply has read its call from the stream: its call is added here.
        const unseen = [...run.outcomes]
          .filter(([id]) => !run.tools.some((call) => call.id === id))
          .map(([id, { name }]): ToolCall => ({ id, name, offset: run.text.length, status: 'running', summary: '' }));
        const tools = withEnded(
          [...run.tools, ...unseen].map((call) => {
            const outcome = call.status === 'running' ? run.outcomes.get(call.id) : undefined;
            return outcome ? { ...call, status: outcome.status, summary: outcome.summary } : call;
          }),
        );
        const [row] = await this.db
          .update(messages)
          .set({ status, text: run.text, error, tools })
          .where(this.mine(run))
          .returning();
        if (!row) return null;
        const message = view(row);
        this.events.publish(run.userId, { type: 'message', chatId: run.chatId, assistantId: run.assistantId, message });
        // With Advanced memory, a finished reply is learned from, after it is saved.
        if (status === 'complete' && run.learn)
          this.facts.afterReply(run.learn, (changed) => void this.tell(changed).catch(() => {}));
        return message;
      } catch (failure) {
        this.logger.error(`The end of a reply could not be saved: ${kindOf(failure)}`);
        return null;
      } finally {
        this.forget(run);
      }
    })();
    return run.ended;
  }
}
