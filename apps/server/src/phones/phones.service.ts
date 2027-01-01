import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type ChatEvent,
  type ChatMessage,
  defaultKite,
  isUnread,
  needsYouOf,
  newsOf,
  type PhoneCaptureSchema,
  type PhoneGlance,
  type PhoneIdeas,
  type PhoneInputSchema,
  type PhoneNews,
  type PhoneRegistered,
  preview,
  type QuickNotes,
  type ReplyMark,
  type RoutineMessage,
  requestOf,
  type ToolCall,
} from '@app/contracts';
import { type BeforeApplicationShutdown, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { and, asc, desc, eq, gt, isNotNull, lt, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { ChatService } from '../chat/chat.service';
import { ChatEvents } from '../chat/events';
import type { Config } from '../config';
import type { Db } from '../db';
import { assistants, chats, groups, messages, phones, session, spaces, user, watchGrants } from '../db/schema';
import { ConflictException, NotFoundException } from '../errors';
import { IdeasService } from '../ideas/ideas.service';
import { CONFIG, DB } from '../tokens';

// A phone on which the app was not opened for this long gets no more notifications and its secret no more answers.
const IDLE = sql`now() - interval '60 days'`;
// A push waits this long, so that a reply the person is reading on any of their screens does not also ring their phone.
const SETTLE_MS = 4_000;
// A reminder rings also when it was seen, but only as it comes: not for a change to it later.
const REMINDER_FRESH_MS = 60_000;
// What came by itself and is no longer news once seen.
const UNTIL_SEEN = new Set<RoutineMessage['kind']>(['job', 'work', 'failure', 'account']);
// How many chats a phone's widget lists.
const GLANCE = 3;
// When the relay does not answer, or Apple or Google is busy.
const RETRY_MS = [5_000, 30_000];

type Phone = typeof phones.$inferSelect;
type Push = { kind: string; id?: string; thread?: string; badge?: number; ids?: Record<string, string> };
type NoteTarget = { assistantId?: string; spaceId?: string };

const hash = (secret: string) => createHash('sha256').update(secret).digest('hex');

// The phones of each person, and what they are notified of when Yana is not open there. A push passes through Yana
// Cloud and Apple or Google, so it holds a kind and ids only; the phone asks this server for the words (`news`).
@Injectable()
export class PhonesService implements OnModuleInit, BeforeApplicationShutdown {
  // The replies being written, by their ids, to know when one ends or starts to need the person.
  private readonly writing = new Map<string, ReplyMark>();
  // By `key`: pushes that wait for SETTLE_MS, and the people whose number of unread chats may have changed.
  private readonly timers = new Map<string, NodeJS.Timeout>();
  // The number each phone's icon shows.
  private readonly badges = new Map<string, number>();
  // What each phone's widgets were last told to ask for.
  private readonly glances = new Map<string, string>();
  private closed = false;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(ChatEvents) private readonly events: ChatEvents,
    @Inject(IdeasService) private readonly ideas: IdeasService,
  ) {}

  onModuleInit() {
    this.events.everyone = (userId, event) => this.heard(userId, event);
  }

  beforeApplicationShutdown() {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  async register(
    userId: string,
    sessionId: string,
    { platform, relayToken, watchLink, ideas }: z.output<typeof PhoneInputSchema>,
  ): Promise<PhoneRegistered> {
    const secret = randomBytes(32).toString('base64url');
    const values = {
      userId,
      platform,
      relayToken,
      ideas: ideas === true,
      secretHash: hash(secret),
      seenAt: new Date(),
    };
    await this.db
      .insert(phones)
      .values({ sessionId, ...values })
      .onConflictDoUpdate({ target: phones.sessionId, set: values });
    // A returning iPhone can manage its existing grant even when its old cookie
    // expired without a final request. Never take over another live registration.
    if (platform === 'ios' && watchLink) {
      await this.db
        .update(watchGrants)
        .set({ sessionId })
        .where(
          and(
            eq(watchGrants.link, watchLink),
            eq(watchGrants.userId, userId),
            sql`${watchGrants.pendingUntil} is null`,
            sql`not exists (select 1 from ${session} where ${session.id} = ${watchGrants.sessionId} and ${session.expiresAt} > now())`,
            sql`not exists (select 1 from ${watchGrants} existing where existing.session_id = ${sessionId})`,
          ),
        );
    }
    this.later(`badge ${userId}`, () => this.tellBadge(userId));
    return { secret, person: userId };
  }

  async bySecret(secret: string): Promise<Phone | undefined> {
    const [phone] = await this.db
      .select()
      .from(phones)
      .where(and(eq(phones.secretHash, hash(secret)), gt(phones.seenAt, IDLE)));
    return phone;
  }

  // Whether the person opened the app on this phone last.
  async isNewest({ id, userId }: Pick<Phone, 'id' | 'userId'>): Promise<boolean> {
    const [newest] = await this.db
      .select({ id: phones.id })
      .from(phones)
      .where(eq(phones.userId, userId))
      .orderBy(desc(phones.seenAt))
      .limit(1);
    return newest?.id === id;
  }

  // The phone reads the places that it watches.
  async readsPlaces(id: string): Promise<void> {
    await this.db.update(phones).set({ placesReadAt: new Date() }).where(eq(phones.id, id));
  }

  // The person's places changed, as on their computer. An open app has read them by now; else the phone that watches them
  // asks the person to open it.
  private tellPlaces(userId: string) {
    const changed = new Date();
    this.later(`places ${userId}`, async () => {
      for (const phone of await this.reachable(userId))
        if (phone.placesReadAt && phone.placesReadAt < changed && (await this.isNewest(phone)))
          // One id, so that a later one takes the place of one that is still there.
          void this.push(phone, { kind: 'places_changed', id: phone.id });
    });
  }

  // Whether the person uses the app on a phone.
  async has(userId: string): Promise<boolean> {
    return (await this.db.$count(phones, and(eq(phones.userId, userId), gt(phones.seenAt, IDLE)))) > 0;
  }

  // An assistant asks where the person is: at once, as it waits for the answer.
  async askLocation(userId: string, assistantId: string, id: string): Promise<void> {
    for (const phone of await this.reachable(userId))
      void this.push(phone, { kind: 'location', id, ids: { assistant: assistantId } });
  }

  // Whether the person approves sign-ins on a phone.
  async approves(userId: string): Promise<boolean> {
    return (
      (await this.db.$count(
        phones,
        and(eq(phones.userId, userId), eq(phones.approves, true), gt(phones.seenAt, IDLE)),
      )) > 0
    );
  }

  // Someone signs in with the person's password: at once, as they wait. What it is about, the phone asks here.
  async askSignIn(userId: string, id: string): Promise<void> {
    for (const phone of await this.reachable(userId))
      if (phone.approves) void this.push(phone, { kind: 'sign_in', id });
  }

  // A new security notice: every admin, also one who turned other notifications off. The app has the words, and Yana
  // shows the notice when it opens.
  async tellSecurity(id: string): Promise<void> {
    const found = await this.db
      .select({ phone: phones })
      .from(phones)
      .innerJoin(user, eq(user.id, phones.userId))
      .where(and(eq(user.role, 'admin'), isNotNull(phones.relayToken), gt(phones.seenAt, IDLE)));
    for (const { phone } of found) void this.push(phone, { kind: 'security_notice', id });
  }

  // A round made ideas: one notification for all of them, unless the person sees them meanwhile. Its id is the space's,
  // so that a later round's takes the place of one that is still there.
  tellIdeas(userId: string, spaceId: string) {
    this.later(`ideas ${spaceId}`, async () => {
      const reachable = (await this.reachable(userId)).filter((phone) => phone.ideas);
      if (reachable.length === 0) return;
      const [person] = await this.db.select({ off: user.notificationsOff }).from(user).where(eq(user.id, userId));
      if (person?.off.includes('ideas') || !(await this.newIdeas(userId, spaceId))) return;
      for (const phone of reachable) void this.push(phone, { kind: 'ideas', id: spaceId, ids: { space: spaceId } });
    });
  }

  // What that notification says; null when the person has seen them.
  async newIdeas(userId: string, spaceId: string): Promise<PhoneIdeas | null> {
    const fresh = await this.ideas.fresh(userId, spaceId);
    const [first] = fresh;
    const [row] = await this.db
      .select({ name: spaces.name, language: user.language })
      .from(spaces)
      .innerJoin(user, eq(user.id, spaces.userId))
      .where(eq(spaces.id, spaceId));
    if (!first || !row) return null;
    const form = new Intl.PluralRules(row.language ?? 'en').select(fresh.length);
    return { kind: 'ideas', name: row.name, text: first.title, path: `/s/${spaceId}/ideas`, count: fresh.length, form };
  }

  async setApproves(sessionId: string, on: boolean): Promise<boolean> {
    const set = await this.db
      .update(phones)
      .set({ approves: on })
      .where(eq(phones.sessionId, sessionId))
      .returning({ id: phones.id });
    return set.length > 0;
  }

  async approvesHere(sessionId: string): Promise<boolean> {
    return (await this.db.$count(phones, and(eq(phones.sessionId, sessionId), eq(phones.approves, true)))) > 0;
  }

  async remove(id: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [phone] = await tx.delete(phones).where(eq(phones.id, id)).returning({ sessionId: phones.sessionId });
      if (phone) await tx.delete(watchGrants).where(eq(watchGrants.sessionId, phone.sessionId));
    });
    this.badges.delete(id);
    this.glances.delete(id);
  }

  async setWidgets(id: string, relayToken: string | null): Promise<void> {
    await this.db.update(phones).set({ widgetsToken: relayToken }).where(eq(phones.id, id));
  }

  // What the message is news of now, or null when the person has seen it, or answered it, meanwhile. A reminder stays
  // news once seen: its chat may be open on a computer that nobody sits at. `glanced`: also what is told quietly.
  async news(
    userId: string,
    messageId: string,
    glanced = false,
  ): Promise<(PhoneNews & { chatId: string; assistantId: string | null; createdAt: Date }) | null> {
    const [row] = await this.db
      .select({
        message: messages,
        chat: chats,
        group: { id: groups.id, name: groups.name, spaceId: groups.spaceId },
        assistant: { id: assistants.id, name: assistants.name, spaceId: assistants.spaceId },
      })
      .from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .leftJoin(groups, eq(groups.id, chats.groupId))
      .leftJoin(assistants, eq(assistants.id, sql`coalesce(${chats.assistantId}, ${messages.assistantId})`))
      .where(and(eq(messages.id, messageId), eq(chats.userId, userId), eq(messages.role, 'assistant')));
    if (!row) return null;
    const { chat, group, assistant } = row;
    const message = { ...row.message, tools: row.message.tools as ToolCall[] };
    const read = { seq: chat.readSeq, attempt: chat.readAttempt, routineSeq: chat.readRoutineSeq };
    const told = message.routine
      ? message.seq > chat.readRoutineSeq || !UNTIL_SEEN.has(message.routine.kind)
        ? newsOfRoutine(message.routine, message.tools)
        : null
      : needsYouOf(message)
        ? 'needs-you'
        : isUnread(message, read)
          ? message.status === 'failed'
            ? 'couldnt-finish'
            : 'replied'
          : null;
    const kind = told ?? (glanced ? quietly(message.routine) : null);
    const place = group ?? assistant;
    if (!kind || !place) return null;
    const request = kind === 'needs-you' ? requestOf(message.tools) : null;
    return {
      kind,
      name: assistant?.name ?? null,
      group: group?.name ?? null,
      text:
        kind === 'replied' || kind === 'reminder' || kind === 'result' ? preview(message.text) : (request?.text ?? ''),
      path: `/s/${place.spaceId}/${group ? 'g' : 'a'}/${place.id}`,
      ...((kind === 'replied' || kind === 'result') && { answers: 'reply' as const }),
      ...(kind === 'reminder' && { answers: 'snooze' as const }),
      ...(request && { answers: 'approval' as const, approval: request.id }),
      ...(kind === 'replied' && !message.routine && (await this.answersNote(message)) && { quiet: true as const }),
      chatId: chat.id,
      assistantId: assistant?.id ?? null,
      createdAt: message.createdAt,
    };
  }

  // What a widget of the phone shows. Its chats are those that Yana marks, also for what no notification tells.
  async glance(userId: string): Promise<PhoneGlance> {
    const { count, newest } = await this.waiting(userId);
    const found = await Promise.all(newest.map((id) => this.news(userId, id, true)));
    return {
      waiting: count,
      chats: found.flatMap((news) => {
        if (!news) return [];
        const { kind, name, group, text, path, assistantId, createdAt } = news;
        return { kind, name, group, text, path, assistantId, at: createdAt.toISOString() };
      }),
    };
  }

  // The message that a notification is about, for an answer to it: also when it was seen meanwhile.
  async answered(userId: string, messageId: string) {
    const [message] = await this.db
      .select({ chatId: chats.id, groupId: chats.groupId, attempt: messages.attempt, routine: messages.routine })
      .from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(and(eq(messages.id, messageId), eq(chats.userId, userId), eq(messages.role, 'assistant')));
    if (!message) throw new NotFoundException('chat.replyNotThere');
    return message;
  }

  // Who gets a note that the person spoke to the phone: whom its button names, while they are there; else whom the
  // person chose for all; else the main assistant of their first space.
  private async noteRecipient(userId: string, { assistantId, spaceId }: NoteTarget = {}) {
    const isMain = sql`(${assistants.id} is not distinct from ${spaces.mainAssistantId})`;
    const [found] = await this.db
      .select({ assistantId: assistants.id, name: assistants.name, kite: assistants.kite })
      .from(assistants)
      .innerJoin(spaces, eq(spaces.id, assistants.spaceId))
      .innerJoin(user, eq(user.id, assistants.userId))
      .where(eq(assistants.userId, userId))
      .orderBy(
        ...(assistantId ? [sql`(${assistants.id} = ${assistantId}) desc`] : []),
        ...(spaceId ? [sql`(${spaces.id} = ${spaceId} and ${isMain}) desc`] : []),
        sql`(${assistants.id} is not distinct from ${user.quickNotesTo}) desc`,
        sql`${isMain} desc`,
        asc(spaces.createdAt),
        asc(spaces.id),
      )
      .limit(1);
    return found;
  }

  async captureTarget(userId: string, asked?: NoteTarget): Promise<{ assistantId: string; name: string }> {
    const found = await this.noteRecipient(userId, asked);
    if (!found) throw new NotFoundException('assistants.gone');
    return { assistantId: found.assistantId, name: found.name };
  }

  async watchTarget(userId: string) {
    const found = await this.noteRecipient(userId);
    if (!found) return null;
    const { assistantId, name, kite } = found;
    return { assistantId, name, kite: kite ?? defaultKite(assistantId) };
  }

  async quickNotes(userId: string): Promise<QuickNotes> {
    const rows = await this.db
      .select({
        space: { id: spaces.id, name: spaces.name },
        assistant: { id: assistants.id, name: assistants.name },
        to: user.quickNotesTo,
      })
      .from(assistants)
      .innerJoin(spaces, eq(spaces.id, assistants.spaceId))
      .innerJoin(user, eq(user.id, assistants.userId))
      .where(eq(assistants.userId, userId))
      .orderBy(
        asc(spaces.createdAt),
        asc(spaces.id),
        sql`(${assistants.id} is not distinct from ${spaces.mainAssistantId}) desc`,
        asc(assistants.name),
        asc(assistants.id),
      );
    const found = new Map<string, QuickNotes['spaces'][number]>();
    for (const { space, assistant } of rows) {
      const own = found.get(space.id) ?? { ...space, assistants: [] };
      own.assistants.push(assistant);
      found.set(space.id, own);
    }
    return { to: rows.find((row) => row.assistant.id === row.to)?.to ?? null, spaces: [...found.values()] };
  }

  async setQuickNotes(userId: string, to: string | null): Promise<void> {
    if (to && !(await this.db.$count(assistants, and(eq(assistants.id, to), eq(assistants.userId, userId)))))
      throw new NotFoundException('assistants.gone');
    await this.db.update(user).set({ quickNotesTo: to }).where(eq(user.id, userId));
  }

  // The phone's shortcuts may name a destination. The Watch can only confirm the current quick notes
  // assistant. A lost response must not turn into a second note or confirm the wrong conversation.
  async capture(chat: ChatService, userId: string, note: z.output<typeof PhoneCaptureSchema>, from: 'phone' | 'watch') {
    const { text, id, at, ...asked } = note;
    const { assistantId, name } = await this.captureTarget(userId, from === 'phone' ? asked : {});
    if (from === 'watch' && assistantId !== asked.assistantId) throw new ConflictException('phones.noteChanged');
    const { chatId } = await chat.open(userId, assistantId);
    if (id) {
      const [sent] = await this.db
        .select({ chatId: messages.chatId, text: messages.text, spokenAt: messages.spokenAt })
        .from(messages)
        .innerJoin(chats, eq(chats.id, messages.chatId))
        .where(and(eq(messages.id, id), eq(chats.userId, userId)));
      if (sent) {
        if (from === 'watch' && (sent.chatId !== chatId || sent.text !== text || !sent.spokenAt))
          throw new ConflictException('phones.noteChanged');
        return { name };
      }
    }
    // A device's clock can be ahead.
    const spokenAt = new Date(Math.min(Date.now(), at ? Date.parse(at) : Date.now()));
    await chat.send(userId, chatId, text, [], undefined, { id, spokenAt });
    return { name };
  }

  // Whether what the reply answers last is a note spoken to the phone.
  private async answersNote({ chatId, seq }: { chatId: string; seq: number }): Promise<boolean> {
    const [asked] = await this.db
      .select({ spokenAt: messages.spokenAt })
      .from(messages)
      .where(and(eq(messages.chatId, chatId), eq(messages.role, 'user'), lt(messages.seq, seq)))
      .orderBy(desc(messages.seq))
      .limit(1);
    return Boolean(asked?.spokenAt);
  }

  // How the assistant looks, for its notifications: its photo, or its kite as the phone can draw it.
  async picture(userId: string, assistantId: string): Promise<{ type: string; bytes: Buffer } | null> {
    const [row] = await this.db
      .select({ photo: assistants.photo, kite: assistants.kite })
      .from(assistants)
      .innerJoin(spaces, eq(spaces.id, assistants.spaceId))
      .where(and(eq(assistants.id, assistantId), eq(spaces.userId, userId)));
    if (!row) return null;
    const [, type, data] = /^data:([^;]+);base64,(.+)$/.exec(row.photo ?? '') ?? [];
    if (type && data) return { type, bytes: Buffer.from(data, 'base64') };
    const kites = this.config.KITES_DIR ?? join(import.meta.dirname, '../../../../brand/assistants/png-small');
    return { type: 'image/png', bytes: await readFile(join(kites, `${row.kite ?? defaultKite(assistantId)}.png`)) };
  }

  private heard(userId: string, event: ChatEvent) {
    if (event.type === 'read' || event.type === 'groups' || event.type === 'reset') {
      this.later(`badge ${userId}`, () => this.tellBadge(userId));
      this.tellWidgets(userId);
    } else if (event.type === 'places') this.tellPlaces(userId);
    else if (event.type === 'tool') {
      const mark = this.writing.get(event.messageId);
      if (!mark || mark.attempt !== event.attempt || (event.call.status !== 'waiting' && !event.call.approval)) return;
      const { needsYou: _was, ...rest } = mark;
      this.tellWidgets(userId);
      this.follow(userId, event.call.status === 'waiting' ? { ...rest, needsYou: true } : rest);
    } else if (event.type === 'message' || event.type === 'group-message') {
      const { message } = event;
      if (message.role !== 'assistant') return;
      if (message.routine) this.tellWidgets(userId);
      if (!message.routine) this.follow(userId, markOf(message));
      // Told again when it is sent again, as after an answer: `tell` finds then that it is no longer news.
      else if (newsOfRoutine(message.routine, message.tools)) this.tell(userId, message.id);
    }
  }

  private follow(userId: string, mark: ReplyMark) {
    const news = newsOf(this.writing.get(mark.id) ?? null, mark);
    if (mark.status === 'streaming') this.writing.set(mark.id, mark);
    else this.writing.delete(mark.id);
    if (!news) return;
    this.tell(userId, mark.id);
    this.tellWidgets(userId);
  }

  private tell(userId: string, messageId: string) {
    this.later(`news ${messageId}`, async () => {
      const reachable = await this.reachable(userId);
      if (reachable.length === 0) return;
      const [person] = await this.db.select({ off: user.notificationsOff }).from(user).where(eq(user.id, userId));
      const news = await this.news(userId, messageId);
      if (!news || person?.off.includes(news.kind)) return;
      if (news.kind === 'reminder' && Date.now() - news.createdAt.getTime() > REMINDER_FRESH_MS) return;
      const badge = await this.unread(userId);
      for (const phone of reachable) {
        this.badges.set(phone.id, badge);
        void this.push(phone, {
          kind: news.kind.replaceAll('-', '_'),
          id: messageId,
          thread: news.chatId,
          badge,
          ids: { message: messageId, ...(news.assistantId && { assistant: news.assistantId }) },
        });
      }
    });
  }

  // Android's launchers count the notifications themselves.
  private async tellBadge(userId: string) {
    const iphones = (await this.reachable(userId)).filter((phone) => phone.platform === 'ios');
    if (iphones.length === 0) return;
    const badge = await this.unread(userId);
    for (const phone of iphones) {
      if (this.badges.get(phone.id) === badge) continue;
      this.badges.set(phone.id, badge);
      void this.push(phone, { kind: 'badge', badge });
    }
  }

  // The iPhone's widgets ask again when what they show has changed. Apple allows each phone only so many of these a day.
  private tellWidgets(userId: string) {
    this.later(`widgets ${userId}`, async () => {
      const found = await this.db
        .select()
        .from(phones)
        .where(and(eq(phones.userId, userId), isNotNull(phones.widgetsToken), gt(phones.seenAt, IDLE)));
      if (found.length === 0) return;
      const glance = hash(JSON.stringify(await this.glance(userId)));
      for (const { id, widgetsToken } of found) {
        if (!widgetsToken || this.glances.get(id) === glance) continue;
        this.glances.set(id, glance);
        void this.send(widgetsToken, { kind: 'widgets' }, () =>
          this.db
            .update(phones)
            .set({ widgetsToken: null })
            .where(and(eq(phones.id, id), eq(phones.widgetsToken, widgetsToken))),
        );
      }
    });
  }

  private reachable(userId: string): Promise<Phone[]> {
    return this.db
      .select()
      .from(phones)
      .where(and(eq(phones.userId, userId), isNotNull(phones.relayToken), gt(phones.seenAt, IDLE)));
  }

  private async unread(userId: string): Promise<number> {
    return (await this.waiting(userId)).count;
  }

  // The chats with something new for the person, or that wait for them: as the sidebar marks them. How many, and the
  // newest message of that kind in the newest of them.
  private async waiting(userId: string): Promise<{ count: number; newest: string[] }> {
    const { rows } = await this.db.execute<{ id: string | null; n: number }>(sql`
      select case when r.seq > m.seq or m.seq is null then r.id else m.id end as id, count(*) over ()::int as n
      from chats c
      left join lateral (
        select * from (
          select m.id, m.seq, m.attempt, m.status, m.tools from messages m
          where m.chat_id = c.id and m.role = 'assistant' and m.routine is null
          order by m.seq desc limit 1
        ) m
        where (m.status in ('complete', 'failed') and (m.seq, m.attempt) > (c.read_seq, c.read_attempt))
          or (m.status = 'streaming' and m.tools @> '[{"status":"waiting"}]')
      ) m on true
      left join messages r on r.chat_id = c.id and r.seq = c.routine_seq
        and c.routine_seq > greatest(c.read_routine_seq, c.deleted_through)
      where c.user_id = ${userId}
        and (m.id is not null or c.routine_seq > greatest(c.read_routine_seq, c.deleted_through))
      order by greatest(m.seq, r.seq) desc nulls last
      limit ${GLANCE}`);
    return { count: Math.min(rows[0]?.n ?? 0, 9999), newest: rows.flatMap(({ id }) => id ?? []) };
  }

  // Runs once, after SETTLE_MS without another call for the same `key`.
  private later(key: string, run: () => Promise<void>) {
    if (this.closed) return;
    clearTimeout(this.timers.get(key));
    const timer = setTimeout(() => {
      this.timers.delete(key);
      run().catch((error: unknown) => console.error('A notification for a phone failed', error));
    }, SETTLE_MS);
    timer.unref();
    this.timers.set(key, timer);
  }

  private async push({ id, relayToken }: Phone, message: Push) {
    if (!relayToken) return;
    // The app was removed from the phone, unless it registered again meanwhile.
    await this.send(relayToken, message, () =>
      this.db.delete(phones).where(and(eq(phones.id, id), eq(phones.relayToken, relayToken))),
    );
  }

  // `gone`: Apple or Google does not know the token any more.
  private async send(token: string, message: Push, gone: () => PromiseLike<unknown>) {
    for (const wait of [0, ...RETRY_MS]) {
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait).unref());
      if (this.closed) return;
      const status = await fetch(new URL('/v1/push', this.config.YANA_PUSH_URL), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token, message }),
        signal: AbortSignal.timeout(10_000),
      }).then(
        (response) => response.status,
        () => 0,
      );
      if (status === 410) await Promise.resolve(gone()).catch(() => {});
      if (status !== 0 && status !== 429 && status < 500) return;
    }
  }
}

const markOf = (message: ChatMessage): ReplyMark => ({
  id: message.id,
  seq: message.seq,
  attempt: message.attempt,
  status: message.status,
  ...(needsYouOf(message) && { needsYou: true }),
});

// What no notification tells, but marks its chat all the same.
function quietly(routine: RoutineMessage | null): PhoneNews['kind'] {
  if (routine?.kind === 'failure') return 'couldnt-finish';
  return routine?.kind === 'vault' ? 'needs-you' : 'replied';
}

// As Yana Desktop: a routine's question that waits for an answer, and a background job after which the assistant goes
// on only when the person writes; and a reminder, until a snooze changes it: it is told when it is sent again. A
// task's report is its result; a failure is told only when it paused the routine, which then stays quiet. A video that
// is ready, or could not be made, is told as a reply is.
function newsOfRoutine(routine: RoutineMessage, tools: ChatMessage['tools']): PhoneNews['kind'] | null {
  if (routine.kind === 'job') return routine.waits ? 'waiting' : null;
  if (routine.kind === 'reminder') return routine.revision ? null : 'reminder';
  if (routine.kind === 'work') return 'result';
  if (routine.kind === 'failure') return routine.paused ? 'couldnt-finish' : null;
  if (routine.kind === 'account') return 'needs-you';
  if (routine.kind === 'video') return routine.failed ? 'couldnt-finish' : 'replied';
  return routine.kind === 'asks' && tools[0]?.status === 'waiting' ? 'needs-you' : null;
}
