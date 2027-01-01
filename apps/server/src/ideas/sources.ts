import { createHash } from 'node:crypto';
import { IDEAS_RANGE_DAYS, type IdeaSource, type IdeasSettings } from '@app/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../db';
import {
  assistantPlugins,
  assistants,
  chats,
  files,
  fileTexts,
  type IdeaSourceRef,
  ideas,
  memoryFacts,
  memoryNotes,
  messageFiles,
  messages,
  openWork,
  plugins,
  routines,
  spaces,
  user,
} from '../db/schema';
import { describeSecret } from '../files/secrets';
import { MemoryService } from '../memory/memory.service';
import { SettingsStore } from '../settings/settings-store';
import { DB } from '../tokens';
import { type IdeaInput, type IdeaItem, ideaSecret } from './input';

const DAY_MS = 24 * 60 * 60 * 1000;
// How much one round reads, in characters: each item, and each source in all (the newest are kept).
const SIZES = {
  about: 4_000,
  memory: 600,
  memories: 12_000,
  openWork: 8_000,
  routines: 6_000,
  fileList: 12_000,
  file: 6_000,
  files: 30_000,
  message: 1_500,
  chats: 40_000,
};
// How many rows of a source are looked at, at most.
const ROWS = { memories: 300, openWork: 50, routines: 50, files: 200, messages: 600 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The name of a line of Basic memory, which has no id of its own: its assistant and its words.
const noteId = (assistantId: string, line: string) =>
  `${assistantId}:${createHash('sha256').update(line).digest('hex').slice(0, 16)}`;
// How many titles of earlier ideas go to the model, the newest: the rest are only compared in code.
const TOLD = { refused: 100, made: 50 };

// What an idea of each source rests on.
export const KINDS: Record<IdeaSource, IdeaSourceRef['kind'][]> = {
  chats: ['message'],
  memory: ['memory'],
  openWork: ['openWork'],
  routines: ['routine'],
  files: ['file'],
  aboutYou: ['aboutYou', 'spaceAbout'],
  plugins: ['plugin'],
  web: ['web'],
};

const dayIn = (at: Date, timeZone: string) => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  } catch {
    // A zone that is no longer supported after an update.
    return at.toISOString().slice(0, 10);
  }
};
const cut = (text: string, max: number) => [...text].slice(0, max).join('');
const oneLine = (text: string, max: number) => cut(text.replace(/\s+/g, ' ').trim(), max);

// The newest items that fit within `max` characters in all, in their first order. `items` is oldest first.
function newestWithin<T>(items: T[], size: (item: T) => number, max: number): T[] {
  let left = max;
  const kept = new Set<T>();
  for (const item of [...items].reverse()) {
    if (size(item) > left) break;
    left -= size(item);
    kept.add(item);
  }
  return items.filter((item) => kept.has(item));
}

const item = (key: string, ref: IdeaSourceRef, assistantId: string | null, link: IdeaItem['link']): IdeaItem => ({
  key,
  ref,
  assistantId,
  link,
});

// What a round may read of a person in a space: the sources that are on, within their dates and sizes, without what
// looks like a secret.
@Injectable()
export class IdeaSources {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(MemoryService) private readonly memory: MemoryService,
  ) {}

  // `room`: how much of the sizes to use, from 0 to 1, for a model with a small window. Null: the person, the space or
  // its assistants are gone. `newest`: the seq of the person's newest message in the space, whatever the Chats switch
  // says.
  async read(
    userId: string,
    spaceId: string,
    own: IdeasSettings,
    room = 1,
  ): Promise<{ input: IdeaInput; newest: number } | null> {
    const on = (source: IdeaSource) => !own.sourcesOff.includes(source);
    const size = (max: number) => Math.max(0, Math.floor(max * Math.min(1, room)));
    const [row] = await this.db
      .select({ person: user, space: spaces })
      .from(spaces)
      .innerJoin(user, eq(user.id, spaces.userId))
      .where(and(eq(spaces.id, spaceId), eq(spaces.userId, userId)));
    // An assistant that the person left out is not there for a round: nothing of it is read.
    const team = (
      await this.db
        .select({ id: assistants.id, name: assistants.name, about: assistants.about })
        .from(assistants)
        .where(and(eq(assistants.spaceId, spaceId), eq(assistants.userId, userId)))
        .orderBy(asc(assistants.createdAt), asc(assistants.id))
    ).filter((assistant) => !own.assistantsOff.includes(assistant.id));
    if (!row || !team.length) return null;
    const { person, space } = row;
    const ids = team.map((assistant) => assistant.id);
    const timeZone = space.timeZone ?? person.timeZone ?? (await this.settings.get()).timeZone;
    const now = new Date();
    const since = new Date(now.getTime() - IDEAS_RANGE_DAYS[own.range] * DAY_MS);
    const used = await this.db
      .select({ assistantId: assistantPlugins.assistantId, name: plugins.name })
      .from(assistantPlugins)
      .innerJoin(plugins, eq(plugins.id, assistantPlugins.pluginId))
      .where(inArray(assistantPlugins.assistantId, ids))
      .orderBy(asc(plugins.name));

    const about = (text: string, key: string, kind: 'aboutYou' | 'spaceAbout') => {
      const kept = cut(text.trim(), size(SIZES.about));
      if (!on('aboutYou') || !kept || ideaSecret(kept)) return null;
      return { ...item(key, { kind, id: kind === 'aboutYou' ? userId : spaceId }, null, { kind }), text: kept };
    };

    return {
      newest: await this.newest(ids),
      input: {
        today: dayIn(now, timeZone),
        range: own.range,
        language: person.language ?? 'en',
        name: person.name,
        aboutYou: about(person.aboutYou, 'about-you', 'aboutYou'),
        spaceName: space.name,
        spaceAbout: about(space.aboutYou, 'about-space', 'spaceAbout'),
        assistants: team.map((assistant) => ({
          id: assistant.id,
          name: assistant.name,
          main: assistant.id === space.mainAssistantId,
          about: oneLine(assistant.about, 300),
          uses: used.filter((plugin) => plugin.assistantId === assistant.id).map((plugin) => plugin.name),
        })),
        memories: on('memory') ? await this.memories(ids, size(SIZES.memories)) : [],
        openWork: on('openWork') ? await this.openWork(ids, timeZone, size(SIZES.openWork)) : [],
        routines: on('routines') ? await this.routines(ids, size(SIZES.routines)) : [],
        files: on('files') ? await this.files(ids, since, timeZone, size) : [],
        messages: on('chats') ? await this.messages(ids, since, timeZone, size) : [],
        ...(await this.before(userId, spaceId, own, Math.min(1, room))),
      },
    };
  }

  // The person's newest message to the assistants of the space that are not left out.
  async newestIn(userId: string, spaceId: string, own: IdeasSettings): Promise<number> {
    const team = await this.db
      .select({ id: assistants.id })
      .from(assistants)
      .where(and(eq(assistants.spaceId, spaceId), eq(assistants.userId, userId)));
    return this.newest(team.map((each) => each.id).filter((id) => !own.assistantsOff.includes(id)));
  }

  private async newest(ids: string[]): Promise<number> {
    const [row] = await this.db
      .select({ seq: sql<number>`coalesce(max(${messages.seq}), 0)`.mapWith(Number) })
      .from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(
        and(
          inArray(chats.assistantId, ids),
          eq(messages.role, 'user'),
          isNull(messages.routine),
          gt(messages.seq, chats.deletedThrough),
        ),
      );
    return row?.seq ?? 0;
  }

  private async memories(ids: string[], max: number): Promise<IdeaInput['memories']> {
    const mode = await this.memory.mode();
    if (mode === 'off') return [];
    const rows =
      mode === 'advanced'
        ? (
            await this.db
              .select({
                id: memoryFacts.id,
                assistantId: memoryFacts.assistantId,
                kind: memoryFacts.kind,
                text: memoryFacts.content,
              })
              .from(memoryFacts)
              .where(inArray(memoryFacts.assistantId, ids))
              .orderBy(desc(memoryFacts.updatedAt))
              .limit(ROWS.memories)
          ).reverse()
        : (
            await this.db
              .select({ assistantId: memoryNotes.assistantId, content: memoryNotes.content })
              .from(memoryNotes)
              .where(inArray(memoryNotes.assistantId, ids))
          ).flatMap(({ assistantId, content }) =>
            content
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean)
              // A note has no id of its own: its assistant and its words name it, so that forgetting it is seen.
              .map((text) => ({
                id: noteId(assistantId, oneLine(text, SIZES.memory)),
                assistantId,
                kind: 'note' as const,
                text,
              })),
          );
    const kept = rows
      .map((memory) => ({ ...memory, text: oneLine(memory.text, SIZES.memory) }))
      .filter((memory) => memory.text && !ideaSecret(memory.text));
    return newestWithin(kept, (memory) => memory.text.length, max).map((memory, index) => ({
      ...item(`m${index + 1}`, { kind: 'memory', id: memory.id }, memory.assistantId, {
        kind: 'memory',
        assistantId: memory.assistantId,
      }),
      kind: memory.kind,
      text: memory.text,
    }));
  }

  private async openWork(ids: string[], timeZone: string, max: number): Promise<IdeaInput['openWork']> {
    const rows = await this.db
      .select()
      .from(openWork)
      .where(and(inArray(openWork.assistantId, ids), eq(openWork.status, 'open')))
      .orderBy(desc(openWork.updatedAt))
      .limit(ROWS.openWork);
    const kept = rows
      .reverse()
      .filter((work) => !ideaSecret(`${work.title}\n${work.notes}`))
      .map((work) => ({ ...work, title: oneLine(work.title, 200), notes: oneLine(work.notes, 600) }));
    return newestWithin(kept, (work) => work.title.length + work.notes.length, max).map((work, index) => ({
      ...item(`w${index + 1}`, { kind: 'openWork', id: work.id }, work.assistantId, {
        kind: 'openWork',
        assistantId: work.assistantId,
      }),
      title: work.title,
      notes: work.notes,
      updated: dayIn(work.updatedAt, timeZone),
    }));
  }

  private async routines(ids: string[], max: number): Promise<IdeaInput['routines']> {
    const rows = await this.db
      .select({ id: routines.id, assistantId: routines.assistantId, name: routines.name, message: routines.message })
      .from(routines)
      .where(and(inArray(routines.assistantId, ids), eq(routines.enabled, true), eq(routines.done, false)))
      .orderBy(asc(routines.id))
      .limit(ROWS.routines);
    const kept = rows
      .filter((routine) => !ideaSecret(`${routine.name ?? ''}\n${routine.message}`))
      .map((routine) => ({
        ...routine,
        name: oneLine(routine.name ?? routine.message, 80),
        message: oneLine(routine.message, 400),
      }));
    return newestWithin(kept, (routine) => routine.name.length + routine.message.length, max).map((routine, index) => ({
      ...item(`r${index + 1}`, { kind: 'routine', id: routine.id }, routine.assistantId, {
        kind: 'routine',
        assistantId: routine.assistantId,
      }),
      name: routine.name,
      message: routine.message,
    }));
  }

  // The files of the assistants, the newest first: each with its name and description, and those that changed lately
  // with their text. A file that waits in the message box is not the person's yet.
  private async files(
    ids: string[],
    since: Date,
    timeZone: string,
    size: (max: number) => number,
  ): Promise<IdeaInput['files']> {
    const changed = sql<Date>`coalesce(${files.changedAt}, ${files.createdAt})`.mapWith(files.createdAt);
    const all = (
      await this.db
        .select({
          id: files.id,
          assistantId: files.assistantId,
          name: sql<string>`coalesce(${files.displayName}, ${files.name})`,
          description: files.description,
          changed,
          // Only the start of a file's text leaves the database.
          sample: sql<string | null>`left(${fileTexts.text}, ${SIZES.file})`,
        })
        .from(files)
        .leftJoin(fileTexts, eq(fileTexts.fileId, files.id))
        .where(
          and(
            inArray(files.assistantId, ids),
            // A file added in the message box is the person's once its message is sent.
            or(
              ne(files.origin, 'chat'),
              sql`exists (select 1 from ${messageFiles} where ${messageFiles.fileId} = ${files.id})`,
            ),
          ),
        )
        .orderBy(desc(changed))
        .limit(ROWS.files)
    )
      .reverse()
      .map((file) => {
        // A file whose text holds a secret gives only its name, at any age.
        const secret = !!file.sample && describeSecret(file.sample);
        return {
          ...file,
          name: oneLine(file.name, 200),
          description: secret ? '' : oneLine(file.description ?? '', 300),
          text: !secret && file.changed.getTime() > since.getTime() ? file.sample : null,
        };
      })
      .filter((file) => !describeSecret(`${file.name}\n${file.description}`));
    const rows = newestWithin(all, (file) => file.name.length + file.description.length, size(SIZES.fileList));
    const texts = new Set(
      newestWithin(
        rows.filter((file) => file.text?.trim()),
        (file) => Math.min(file.text?.length ?? 0, size(SIZES.file)),
        size(SIZES.files),
      ),
    );
    return rows.map((file, index) => ({
      ...item(`f${index + 1}`, { kind: 'file', id: file.id }, file.assistantId, { kind: 'file', fileId: file.id }),
      name: file.name,
      description: file.description,
      changed: dayIn(file.changed, timeZone),
      text: texts.has(file) ? cut(file.text ?? '', size(SIZES.file)).trim() : null,
    }));
  }

  // The person's messages and the assistants' finished replies in their private chats. An exchange (what the person
  // wrote and the replies to it) that looks like it holds a secret is left out whole, as a chat's search does.
  private async messages(
    ids: string[],
    since: Date,
    timeZone: string,
    size: (max: number) => number,
  ): Promise<IdeaInput['messages']> {
    const rows = (
      await this.db
        .select({
          id: messages.id,
          seq: messages.seq,
          assistantId: chats.assistantId,
          role: messages.role,
          text: messages.text,
          delivery: messages.delivery,
          at: messages.createdAt,
        })
        .from(messages)
        .innerJoin(chats, eq(chats.id, messages.chatId))
        .where(
          and(
            inArray(chats.assistantId, ids),
            gt(messages.createdAt, since),
            // Not what the person cleared from the chat.
            gt(messages.seq, chats.deletedThrough),
            isNull(messages.routine),
            or(eq(messages.role, 'user'), eq(messages.status, 'complete')),
            ne(messages.text, ''),
          ),
        )
        .orderBy(desc(messages.seq))
        .limit(ROWS.messages)
    ).reverse();
    const exchanges: (typeof rows)[] = [];
    const last = new Map<string, typeof rows>();
    for (const message of rows) {
      const chat = message.assistantId ?? '';
      const open = last.get(chat);
      // A new exchange begins when the person writes after a reply, unless the message joined a reply that was going on.
      const begins = message.role === 'user' && open?.at(-1)?.role === 'assistant' && message.delivery !== 'joined';
      if (open && !begins) open.push(message);
      else {
        const begun = [message];
        exchanges.push(begun);
        last.set(chat, begun);
      }
    }
    const safe = exchanges
      .filter((exchange) => !ideaSecret(exchange.map((message) => message.text).join('\n')))
      .filter((exchange) => !exchange.some((message) => ideaSecret(message.text)))
      .flat()
      .sort((a, b) => a.seq - b.seq)
      .map((message) => ({ ...message, text: oneLine(message.text, size(SIZES.message)) }))
      .filter((message) => message.text);
    return newestWithin(safe, (message) => message.text.length, size(SIZES.chats)).map((message, index) => {
      const assistantId = message.assistantId ?? '';
      return {
        ...item(`c${index + 1}`, { kind: 'message', id: message.id }, assistantId, {
          kind: 'message',
          assistantId,
          messageId: message.id,
        }),
        date: dayIn(message.at, timeZone),
        by: message.role === 'user' ? ('person' as const) : ('assistant' as const),
        text: message.text,
      };
    });
  }

  // Ends the ideas on the person's page in the space whose file, message, open work or memory is no longer there: a file
  // that was deleted, a chat that was cleared, work that is done, a memory that was forgotten.
  async sweep(userId: string, spaceId: string): Promise<void> {
    const rows = await this.db
      .select({ id: ideas.id, sources: ideas.sources })
      .from(ideas)
      .where(and(eq(ideas.userId, userId), eq(ideas.spaceId, spaceId), inArray(ideas.state, ['new', 'seen'])));
    if (!rows.length) return;
    const there = await this.present(rows.flatMap((row) => row.sources));
    const lost = rows.filter((row) => !row.sources.every(there)).map((row) => row.id);
    if (lost.length)
      await this.db
        .update(ideas)
        .set({ state: 'gone', endedAt: new Date() })
        .where(and(inArray(ideas.id, lost), inArray(ideas.state, ['new', 'seen'])));
  }

  // The ideas on the person's page in the space that rest on something of one of these assistants.
  async restingOn(userId: string, spaceId: string, assistantIds: string[]): Promise<string[]> {
    if (!assistantIds.length) return [];
    const rows = await this.db
      .select({ id: ideas.id, sources: ideas.sources })
      .from(ideas)
      .where(and(eq(ideas.userId, userId), eq(ideas.spaceId, spaceId), inArray(ideas.state, ['new', 'seen'])));
    const theirs = await this.ownedBy(
      rows.flatMap((row) => row.sources),
      assistantIds,
    );
    return rows.filter((row) => row.sources.some(theirs)).map((row) => row.id);
  }

  // Tells of each of these sources whether it is of one of these assistants: of its chat, memory, files or work.
  async ownedBy(refs: IdeaSourceRef[], assistantIds: string[]): Promise<(ref: IdeaSourceRef) => boolean> {
    if (!assistantIds.length) return () => false;
    const of = (kind: IdeaSourceRef['kind']) => [
      ...new Set(refs.filter((ref) => ref.kind === kind && UUID.test(ref.id)).map((ref) => ref.id)),
    ];
    const find = async (
      kind: IdeaSourceRef['kind'],
      table: typeof files | typeof openWork | typeof routines | typeof memoryFacts,
    ) => {
      const ids = of(kind);
      if (!ids.length) return [];
      const rows = await this.db
        .select({ id: table.id })
        .from(table)
        .where(and(inArray(table.id, ids), inArray(table.assistantId, assistantIds)));
      return rows.map((row) => `${kind}:${row.id}`);
    };
    const said = of('message');
    const found = new Set(
      (
        await Promise.all([
          find('file', files),
          find('openWork', openWork),
          find('routine', routines),
          find('memory', memoryFacts),
          said.length
            ? this.db
                .select({ id: messages.id })
                .from(messages)
                .innerJoin(chats, eq(chats.id, messages.chatId))
                .where(and(inArray(messages.id, said), inArray(chats.assistantId, assistantIds)))
                .then((rows) => rows.map((row) => `message:${row.id}`))
            : [],
        ])
      ).flat(),
    );
    // A line of Basic memory names its assistant.
    return (ref) =>
      found.has(`${ref.kind}:${ref.id}`) ||
      (ref.kind === 'memory' && assistantIds.some((id) => ref.id.startsWith(`${id}:`)));
  }

  // Tells of each of these sources whether it is still there.
  private async present(refs: IdeaSourceRef[]): Promise<(ref: IdeaSourceRef) => boolean> {
    const of = (kind: IdeaSourceRef['kind']) => [
      ...new Set(refs.filter((ref) => ref.kind === kind).map((ref) => ref.id)),
    ];
    const uuids = (kind: IdeaSourceRef['kind']) => of(kind).filter((id) => UUID.test(id));
    const kept = async (kind: IdeaSourceRef['kind'], find: (ids: string[]) => Promise<{ id: string }[]>) => {
      // A person's id is no UUID.
      const ids = kind === 'aboutYou' ? of(kind) : uuids(kind);
      return ids.length ? (await find(ids)).map((row) => `${kind}:${row.id}`) : [];
    };
    const memories = async () => {
      const ids = of('memory');
      const mode = ids.length ? await this.memory.mode() : 'off';
      if (mode === 'off') return [];
      if (mode === 'advanced') {
        const facts = ids.filter((id) => UUID.test(id));
        if (!facts.length) return [];
        const found = await this.db
          .select({ id: memoryFacts.id })
          .from(memoryFacts)
          .where(inArray(memoryFacts.id, facts));
        return found.map((row) => `memory:${row.id}`);
      }
      const holders = [...new Set(ids.map((id) => id.split(':')[0] ?? '').filter((id) => UUID.test(id)))];
      if (!holders.length) return [];
      const notes = await this.db.select().from(memoryNotes).where(inArray(memoryNotes.assistantId, holders));
      return notes.flatMap((note) =>
        note.content
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => `memory:${noteId(note.assistantId, oneLine(line, SIZES.memory))}`),
      );
    };
    const found = new Set(
      (
        await Promise.all([
          kept('file', (ids) => this.db.select({ id: files.id }).from(files).where(inArray(files.id, ids))),
          kept('openWork', (ids) =>
            this.db
              .select({ id: openWork.id })
              .from(openWork)
              .where(and(inArray(openWork.id, ids), eq(openWork.status, 'open'))),
          ),
          kept('message', (ids) =>
            this.db
              .select({ id: messages.id })
              .from(messages)
              .innerJoin(chats, eq(chats.id, messages.chatId))
              .where(and(inArray(messages.id, ids), gt(messages.seq, chats.deletedThrough))),
          ),
          kept('routine', (ids) =>
            this.db
              .select({ id: routines.id })
              .from(routines)
              .where(and(inArray(routines.id, ids), eq(routines.enabled, true), eq(routines.done, false))),
          ),
          // What the person wrote about themselves, or about the space, while it is not empty.
          kept('aboutYou', (ids) =>
            this.db
              .select({ id: user.id })
              .from(user)
              .where(and(inArray(user.id, ids), ne(user.aboutYou, ''))),
          ),
          kept('spaceAbout', (ids) =>
            this.db
              .select({ id: spaces.id })
              .from(spaces)
              .where(and(inArray(spaces.id, ids), ne(spaces.aboutYou, ''))),
          ),
          memories(),
          // An item of a plugin, while the person has the plugin. A page of the web is always there.
          kept('plugin', (ids) => this.db.select({ id: plugins.id }).from(plugins).where(inArray(plugins.id, ids))),
          of('web').map((id) => `web:${id}`),
        ])
      ).flat(),
    );
    return (ref) => found.has(`${ref.kind}:${ref.id}`);
  }

  // The ideas that must not come again: every one that was refused or made is compared in code. The model is told the
  // newest of them (fewer for a model with a small window), and only while what they rest on is still there and on.
  private async before(userId: string, spaceId: string, own: IdeasSettings, share: number) {
    const rows = await this.db
      .select({ title: ideas.title, state: ideas.state, sources: ideas.sources, assistantId: ideas.assistantId })
      .from(ideas)
      .where(and(eq(ideas.userId, userId), eq(ideas.spaceId, spaceId)))
      .orderBy(desc(ideas.createdAt));
    const off = new Set(own.sourcesOff.flatMap((source) => KINDS[source]));
    const theirs = await this.ownedBy(
      rows.flatMap((row) => row.sources),
      own.assistantsOff,
    );
    const on = rows.filter(
      (row) =>
        !own.assistantsOff.includes(row.assistantId ?? '') &&
        !row.sources.some(theirs) &&
        !row.sources.some((ref) => off.has(ref.kind) || (ref.kind === 'plugin' && own.pluginsOff.includes(ref.id))),
    );
    const newest = [
      ...on.filter((row) => row.state === 'refused').slice(0, Math.ceil(TOLD.refused * share)),
      ...on.filter((row) => row.state !== 'refused').slice(0, Math.ceil(TOLD.made * share)),
    ];
    const there = await this.present(newest.flatMap((row) => row.sources));
    const told = new Set(newest.filter((row) => row.sources.every(there)));
    return {
      refused: rows.filter((row) => told.has(row) && row.state === 'refused').map((row) => row.title),
      made: rows.filter((row) => told.has(row) && row.state !== 'refused').map((row) => row.title),
      quiet: rows.filter((row) => !told.has(row)).map((row) => row.title),
    };
  }
}
