import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  IDEAS_DEFAULTS,
  type IdeaSource,
  type IdeasNow,
  type IdeasPage,
  type IdeasSettingsView,
  type SpaceUsage,
} from '@app/contracts';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aiUsage,
  assistants,
  chats,
  files,
  fileTexts,
  ideaRounds,
  ideas,
  memoryFacts,
  memoryNotes,
  messageFiles,
  messages,
  openWork,
  routines,
  spaces,
  user,
} from '../src/db/schema';
import { checkIdeas, type IdeaInput, type IdeaItem } from '../src/ideas/input';
import { IdeaRounds } from '../src/ideas/rounds';
import { PhonesService } from '../src/phones/phones.service';
import { RoutineScheduler } from '../src/routines/scheduler';
import { SettingsStore } from '../src/settings/settings-store';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const DAY_MS = 24 * 60 * 60 * 1000;
type Written = {
  title?: string;
  text: string;
  action?: string;
  message?: string;
  assistant?: string;
  picture?: string;
  sources?: string[];
};
// A model server that speaks the OpenAI chat API. For a round of ideas it answers with what `answer` makes of the
// request, which the tests read too.
const ai = {
  asked: [] as string[],
  status: 200,
  answer: (_prompt: string): string | Promise<string> => JSON.stringify({ ideas: [] }),
  // A reply in a chat waits for this.
  held: null as Promise<void> | null,
  url: '',
  server: null as Server | null,
};
const written = (idea: Written) => ({
  title: 'Send the lease notice in time',
  action: 'Draft the notice',
  message: 'Draft the notice for my landlord and show it to me first.',
  assistant: 'a1',
  picture: 'home',
  ...idea,
});
// The id that the request gives to the line with these words.
const keyOf = (prompt: string, words: string) => {
  const line = prompt.split('\n').find((each) => each.includes(words)) ?? '';
  return line.match(/\b(?:id )?([a-z]\d+|about-you|about-space)\b/)?.[1] ?? '';
};

let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let mira: ReturnType<Yana['browser']>;
let miraId = '';
let spaceId = '';
let nora = '';
let maya = '';
let connectionId = '';
let rounds: IdeaRounds;
const chatOf: Record<string, string> = {};

const run = () => rounds.run(miraId, spaceId);
// Waits for what the server does by itself: for `done` to hold.
const until = async (done: () => boolean | Promise<boolean>) => {
  for (let tries = 0; !(await done()); tries += 1) {
    if (tries === 200) throw new Error('The server did not get there in ten seconds');
    await new Promise((wait) => setTimeout(wait, 50));
  }
};
// No look for due rounds is going on: opening the page starts one that nobody waits for.
const idle = () => until(() => !(rounds as unknown as { sweeping: boolean }).sweeping);
// A time zone where it is now this hour of the day.
const zoneAt = (hour: number) => {
  const behind = (((new Date().getUTCHours() - hour) % 24) + 24) % 24;
  return behind <= 12 ? `Etc/GMT+${behind}` : `Etc/GMT-${24 - behind}`;
};
const HOUR_MS = 60 * 60 * 1000;
const prompt = () => (JSON.parse(ai.asked.at(-1) ?? '{}').messages as { role: string; content: string }[])[1]?.content;
const page = async () => (await mira.get(`/api/spaces/${spaceId}/ideas`)).json as IdeasPage;
const titles = async () => (await page()).ideas.map((idea) => idea.title);
const settings = (values: Partial<typeof IDEAS_DEFAULTS>) =>
  mira.put(`/api/spaces/${spaceId}/ideas/settings`, { ...IDEAS_DEFAULTS, ...values });

async function say(
  assistantId: string,
  role: 'user' | 'assistant',
  text: string,
  daysAgo = 1,
  delivery: 'joined' | null = null,
) {
  const [row] = await yana.db.db
    .insert(messages)
    .values({
      chatId: chatOf[assistantId] ?? '',
      role,
      text,
      delivery,
      assistantId: role === 'assistant' ? assistantId : null,
      createdAt: new Date(Date.now() - daysAgo * DAY_MS),
    })
    .returning();
  return row?.id ?? '';
}
async function file(assistantId: string, name: string, description: string, text: string | null, daysAgo = 1) {
  const [row] = await yana.db.db
    .insert(files)
    .values({
      userId: miraId,
      assistantId,
      name,
      kind: 'text',
      mediaType: 'text/plain',
      size: 10,
      chars: 10,
      sha256: name,
      description,
      createdAt: new Date(Date.now() - daysAgo * DAY_MS),
    })
    .returning();
  if (text !== null) await yana.db.db.insert(fileTexts).values({ fileId: row?.id ?? '', text });
  return row?.id ?? '';
}
const fact = async (assistantId: string, content: string) =>
  (
    await yana.db.db
      .insert(memoryFacts)
      .values({ assistantId, userId: miraId, content, kind: 'fact', source: 'chat' })
      .returning()
  )[0]?.id ?? '';
const memoryMode = (mode: 'off' | 'basic' | 'advanced') =>
  yana.app.get(SettingsStore).update({
    memory:
      mode === 'advanced'
        ? {
            mode,
            memoryModel: { connectionId, model: 'test-model' },
            embeddingModel: { connectionId, model: 'test-model' },
          }
        : { mode },
  });

// Mira's things in the space, one of each source.
async function things() {
  await yana.db.db.update(user).set({ aboutYou: 'I teach piano to children.' }).where(eq(user.id, miraId));
  await yana.db.db.update(spaces).set({ aboutYou: 'This space is for the flat.' }).where(eq(spaces.id, spaceId));
  await memoryMode('advanced');
  const memory = await fact(nora, 'The lease of the flat ends on 31 March.');
  const [work] = await yana.db.db
    .insert(openWork)
    .values({ assistantId: nora, userId: miraId, title: 'Compare movers', notes: 'Two quotes are in.' })
    .returning();
  await yana.db.db
    .insert(routines)
    .values({ userId: miraId, assistantId: nora, name: 'Rent reminder', message: 'Remind me to pay the rent.' });
  const lease = await file(nora, 'lease.pdf', 'The lease of the flat.', 'Notice must be given 30 days before the end.');
  const question = await say(nora, 'user', 'When do I have to give notice for the flat?');
  const reply = await say(nora, 'assistant', 'Thirty days before the lease ends.');
  return { memory, work: work?.id ?? '', lease, question, reply };
}

beforeAll(async () => {
  ai.server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/v1/models') return void response.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
    let body = '';
    request.on('data', (part) => {
      body += part;
    });
    request.on('end', async () => {
      let content = 'ok';
      if (body.includes('You choose ideas for what')) {
        ai.asked.push(body);
        if (ai.status !== 200) {
          response.statusCode = ai.status;
          return void response.end(JSON.stringify({ error: { message: 'The model is down' } }));
        }
        content = await ai.answer((JSON.parse(body).messages as { content: string }[])[1]?.content ?? '');
      } else if (ai.held) await ai.held;
      const said = { id: 'chatcmpl-1', created: 0, model: 'test-model' };
      const usage = { prompt_tokens: 900, completion_tokens: 100, total_tokens: 1000 };
      if (!body.includes('"stream":true'))
        return void response.end(
          JSON.stringify({
            ...said,
            object: 'chat.completion',
            choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
            usage,
          }),
        );
      response.setHeader('content-type', 'text/event-stream');
      const part = { ...said, object: 'chat.completion.chunk' };
      const delta = { role: 'assistant', content };
      response.write(`data: ${JSON.stringify({ ...part, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
      const end = { index: 0, delta: {}, finish_reason: 'stop' };
      response.write(`data: ${JSON.stringify({ ...part, choices: [end] })}\n\n`);
      response.end(`data: ${JSON.stringify({ ...part, choices: [], usage })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((resolve) => ai.server?.listen(0, '127.0.0.1', resolve));
  ai.url = `http://127.0.0.1:${(ai.server.address() as AddressInfo).port}/v1`;
  yana = await startYana();
  rounds = yana.app.get(IdeaRounds);
  admin = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Sam', email: 'sam@example.com', password: 'correct horse 1' },
    { 'x-setup-token': new URL(link ?? '').searchParams.get('token') ?? '' },
  );
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Europe/Madrid' });
  connectionId = (await admin.post('/api/ai/connections', { provider: 'openai-compatible', baseUrl: ai.url })).json.id;
  await admin.post('/api/people', { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' });
  mira = yana.browser();
  await mira.post('/api/auth/sign-in/email', { email: 'mira@example.com', password: 'correct horse 2' });
  miraId = ((await mira.get('/api/me')).json as { user: { id: string } }).user.id;
  spaceId = (await mira.post('/api/spaces', { name: 'Home', assistantName: 'Nora' })).json.id;
  const [first] = await yana.db.db.select().from(assistants).where(eq(assistants.spaceId, spaceId));
  nora = first?.id ?? '';
  maya = (
    await mira.post(`/api/spaces/${spaceId}/assistants`, {
      name: 'Maya',
      personality: 'calm',
      kite: null,
      instructions: '',
      about: 'Helps with money.',
    })
  ).json.id;
  for (const assistantId of [nora, maya]) {
    const found = await yana.db.db
      .select()
      .from(chats)
      .where(and(eq(chats.userId, miraId), eq(chats.assistantId, assistantId)));
    const chat = found[0] ?? (await yana.db.db.insert(chats).values({ userId: miraId, assistantId }).returning())[0];
    chatOf[assistantId] = chat?.id ?? '';
  }
}, 180_000);

afterAll(async () => {
  ai.server?.closeAllConnections();
  ai.server?.close();
  await yana?.close();
});

beforeEach(async () => {
  const { db } = yana.db;
  for (const table of [ideas, ideaRounds, messages, fileTexts, files, memoryFacts, memoryNotes, openWork, routines])
    await db.delete(table);
  await db.delete(aiUsage).where(eq(aiUsage.kind, 'ideas'));
  await db.update(chats).set({ deletedThrough: 0 });
  await db.update(user).set({ aboutYou: '', language: null });
  await db.update(spaces).set({ aboutYou: '', ideas: null });
  await yana.app.get(SettingsStore).update({
    ideas: null,
    memory: { mode: 'off' },
    aiDefaults: { assistantModel: { connectionId, model: 'test-model' } },
  });
  ai.asked = [];
  ai.status = 200;
  ai.held = null;
  ai.answer = () => JSON.stringify({ ideas: [] });
  await idle();
  (rounds as unknown as { waiting: Map<string, number> }).waiting.clear();
  await db.update(spaces).set({ timeZone: zoneAt(12) });
  await db.update(user).set({ timeZone: zoneAt(12) });
});

describe('a round of ideas', () => {
  it('reads every source of the person in the space, and saves what the model found', async () => {
    const made = await things();
    ai.answer = (request) =>
      JSON.stringify({
        ideas: [
          written({
            text: `You asked [[when to give notice|${keyOf(request, 'When do I have to give notice')}]] and the lease ends on 31 March. Nora can draft the notice.`,
            sources: [keyOf(request, 'The lease of the flat ends'), keyOf(request, 'Rent reminder')],
          }),
          written({
            title: 'Pick a mover this week',
            text: `Two quotes are in for [[Compare movers|${keyOf(request, 'Compare movers')}]]. Nora can put them side by side.`,
            picture: 'no such picture',
          }),
        ],
      });
    expect(await run()).toBe('ideas');

    const request = prompt() ?? '';
    for (const words of [
      'Today: ',
      'Write in: English',
      'I teach piano to children.',
      'This space is for the flat.',
      '- a1 Nora (the main one)',
      '- a2 Maya: Helps with money.',
      '(Nora, fact): The lease of the flat ends on 31 March.',
      'Compare movers. Two quotes are in.',
      'Rent reminder. Remind me to pay the rent.',
      'lease.pdf: The lease of the flat.',
      'Notice must be given 30 days before the end.',
      'Mira: When do I have to give notice for the flat?',
      'Nora: Thirty days before the lease ends.',
    ])
      expect(request).toContain(words);

    const shown = await page();
    expect(shown.state).toBe('ready');
    expect(shown.ideas).toMatchObject([
      {
        assistantId: nora,
        picture: 'home',
        title: 'Send the lease notice in time',
        text: 'You asked when to give notice and the lease ends on 31 March. Nora can draft the notice.',
        linked: { start: 10, end: 29, link: { kind: 'message', assistantId: nora, messageId: made.question } },
        action: 'Draft the notice',
        fresh: true,
      },
      // A picture that Yana does not have becomes the general one.
      { title: 'Pick a mover this week', picture: 'idea', linked: { link: { kind: 'openWork', assistantId: nora } } },
    ]);
    const [first] = await yana.db.db.select().from(ideas).where(eq(ideas.title, 'Send the lease notice in time'));
    expect(first?.sources.map((ref) => ref.kind).sort()).toEqual(['memory', 'message', 'routine']);
    expect(first?.sources.find((ref) => ref.kind === 'memory')?.id).toBe(made.memory);
    const [round] = await yana.db.db.select().from(ideaRounds);
    expect(round).toMatchObject({ userId: miraId, spaceId, outcome: 'ideas' });
    expect(round?.messageSeq).toBeGreaterThan(0);
  });

  it('counts the call as Ideas in the usage of the person and of the space, for no assistant', async () => {
    const made = await things();
    ai.answer = (request) =>
      JSON.stringify({
        ideas: [written({ text: `[[lease.pdf|${keyOf(request, 'lease.pdf:')}]] asks for notice. Nora can draft it.` })],
      });
    await run();
    expect(made.lease).not.toBe('');
    await expect
      .poll(async () => (await yana.db.db.select().from(aiUsage).where(eq(aiUsage.kind, 'ideas'))).length)
      .toBe(1);
    const [row] = await yana.db.db.select().from(aiUsage).where(eq(aiUsage.kind, 'ideas'));
    expect(row).toMatchObject({ userId: miraId, spaceId, assistantId: null, input: 900, output: 100 });
    const usage = (await mira.get(`/api/spaces/${spaceId}/usage?period=all`)).json as SpaceUsage;
    expect(usage.assistants.filter((line) => line.ideas)).toMatchObject([{ assistantId: null, ideas: true, calls: 1 }]);
    const server = (await admin.get('/api/settings/usage?period=all')).json;
    expect(JSON.stringify(server.people)).toContain(miraId);
  });

  it('leaves out each source that the person turned off', async () => {
    await things();
    const marks: Record<Exclude<IdeaSource, 'plugins' | 'web'>, string[]> = {
      chats: ['When do I have to give notice'],
      memory: ['The lease of the flat ends on 31 March.'],
      openWork: ['Compare movers'],
      routines: ['Rent reminder'],
      files: ['lease.pdf', 'Notice must be given'],
      aboutYou: ['I teach piano', 'This space is for the flat.'],
    };
    for (const source of Object.keys(marks) as IdeaSource[]) {
      await yana.db.db.delete(ideaRounds);
      expect((await settings({ sourcesOff: [source] })).status).toBe(204);
      await run();
      for (const [other, theirs] of Object.entries(marks))
        for (const each of theirs)
          if (other === source) expect(prompt(), `${source} off`).not.toContain(each);
          else expect(prompt(), `${source} off`).toContain(each);
    }
  });

  it('reads the memory of the server’s mode: facts, the lines of the notes, or none', async () => {
    await say(nora, 'user', 'Hello there, I am moving soon.');
    await fact(nora, 'A fact of Advanced memory.');
    await yana.db.db
      .insert(memoryNotes)
      .values({ assistantId: maya, userId: miraId, content: 'A line of Basic memory.\n\nA second line.' });
    await memoryMode('advanced');
    await run();
    expect(prompt()).toContain('(Nora, fact): A fact of Advanced memory.');
    expect(prompt()).not.toContain('Basic memory');
    await memoryMode('basic');
    ai.answer = (request) =>
      JSON.stringify({
        ideas: [
          written({
            text: `You keep [[a note|${keyOf(request, 'A second line.')}]] there. Maya can sort it.`,
            assistant: 'a2',
          }),
        ],
      });
    await run();
    expect(prompt()).toContain('(Maya, note): A line of Basic memory.');
    expect(prompt()).not.toContain('Advanced memory');
    expect(await titles()).toEqual(['Send the lease notice in time']);
    // The idea leaves when its line is forgotten, and stays while another line changes.
    await yana.db.db.update(memoryNotes).set({ content: 'Another first line.\nA second line.' });
    expect(await titles()).toEqual(['Send the lease notice in time']);
    await yana.db.db.update(memoryNotes).set({ content: 'Another first line.' });
    expect(await titles()).toEqual([]);
    await memoryMode('off');
    await run();
    expect(prompt()).toContain('Memories:\n- none');
  });

  it('keeps what looks like a secret out of the request and out of the ideas', async () => {
    await say(nora, 'user', 'The password for the router is Tr0ub4dor&3, keep it in mind.');
    await say(nora, 'assistant', 'I will not save passwords. Anything else about the router?');
    // What the person writes while a reply goes on belongs to the same exchange.
    await say(nora, 'user', 'And it is on the shelf.', 1, 'joined');
    await say(nora, 'assistant', 'The shelf, noted: Tr0ub4dor&3 stays out of my memory.');
    await say(nora, 'user', 'For the building fees I use the Visa 4539 1488 0343 6467, note that.');
    await say(nora, 'assistant', 'A card number is safer in the vault.');
    await say(nora, 'user', 'I want to renew my passport in May.');
    await say(nora, 'assistant', 'Noted, the passport in May.');
    // A number that is no card stays.
    await say(nora, 'user', 'My order 114 2233445 6677881 has not arrived.');
    await file(nora, 'bank.txt', 'Bank details of the landlord.', 'IBAN ES91 2100 0418 4502 0005 1332 for the rent.');
    await file(nora, 'old-bank.txt', 'Older bank details.', 'IBAN ES91 2100 0418 4502 0005 1332 again.', 30);
    await file(nora, 'trip.txt', 'Trip notes.', 'Flights to Lisbon on 12 May.');
    ai.answer = (request) =>
      JSON.stringify({
        ideas: [
          written({
            title: 'Keep the router safe',
            text: `You want to [[renew your passport|${keyOf(request, 'renew my passport')}]]. Nora can note it.`,
            message: 'Remember that my door code is 4471 and show me first.',
          }),
          written({
            text: `You want to [[renew your passport|${keyOf(request, 'renew my passport')}]] in May. Nora can list the steps.`,
          }),
        ],
      });
    expect(await run()).toBe('ideas');
    for (const words of [
      'Tr0ub4dor',
      'I will not save passwords',
      'on the shelf',
      '4539',
      'safer in the vault',
      'ES91',
      'for the rent',
      'Bank details of the landlord',
      'Older bank details',
    ])
      expect(prompt()).not.toContain(words);
    // The file is still named, and the rest of the chat is read.
    for (const words of [
      'bank.txt',
      'old-bank.txt',
      'Flights to Lisbon',
      'renew my passport',
      'the passport in May',
      '114 2233445',
    ])
      expect(prompt()).toContain(words);
    expect(await titles()).toEqual(['Send the lease notice in time']);
  });

  it('reads no chat that the person cleared, no routine report and no reply that is not finished', async () => {
    await say(nora, 'user', 'An old question that was cleared.');
    const [last] = await yana.db.db.select().from(messages);
    await yana.db.db
      .update(chats)
      .set({ deletedThrough: last?.seq ?? 0 })
      .where(eq(chats.id, chatOf[nora] ?? ''));
    await say(nora, 'user', 'A question that stays.');
    await say(nora, 'user', 'Older than two weeks.', 15);
    await yana.db.db.insert(messages).values([
      { chatId: chatOf[nora] ?? '', role: 'assistant', text: 'A half reply', status: 'streaming' },
      {
        chatId: chatOf[nora] ?? '',
        role: 'assistant',
        text: 'A report of a routine',
        routine: { id: '11111111-1111-4111-8111-111111111111', name: 'Rent' } as never,
      },
    ]);
    await run();
    expect(prompt()).toContain('A question that stays.');
    for (const words of ['was cleared', 'Older than two weeks', 'A half reply', 'A report of a routine'])
      expect(prompt()).not.toContain(words);
  });

  it('reads a file from the message box only once its message is sent', async () => {
    const waiting = await file(nora, 'draft.txt', 'A file that waits in the box.', 'Words of the waiting file.');
    const sent = await file(nora, 'sent.txt', 'A file that was sent.', 'Words of the sent file.');
    await yana.db.db.update(files).set({ origin: 'chat' });
    const message = await say(nora, 'user', 'Here is the file.');
    await yana.db.db.insert(messageFiles).values({ messageId: message, fileId: sent, name: 'sent.txt', kind: 'text' });
    await run();
    expect(prompt()).toContain('Words of the sent file.');
    expect(prompt()).not.toContain('draft.txt');
    expect(waiting).not.toBe('');
  });

  it('reads nothing of another person or of another space', async () => {
    await say(nora, 'user', 'I want to renew my passport in May.');
    const work = (await mira.post('/api/spaces', { name: 'Work', assistantName: 'Leo' })).json.id as string;
    const adminSpace = (await admin.post('/api/spaces', { name: 'Admin', assistantName: 'Ada' })).json.id as string;
    const adminId = ((await admin.get('/api/me')).json as { user: { id: string } }).user.id;
    for (const [owner, spaceOf, words] of [
      [miraId, work, 'of the other space'],
      [adminId, adminSpace, 'of the other person'],
    ] as const) {
      const [other] = await yana.db.db.select().from(assistants).where(eq(assistants.spaceId, spaceOf));
      const assistantId = other?.id ?? '';
      await yana.db.db
        .update(spaces)
        .set({ aboutYou: `About ${words}.` })
        .where(eq(spaces.id, spaceOf));
      const [chat] = await yana.db.db
        .insert(chats)
        .values({ userId: owner, assistantId })
        .onConflictDoNothing()
        .returning();
      const chatId =
        chat?.id ?? (await yana.db.db.select().from(chats).where(eq(chats.assistantId, assistantId)))[0]?.id;
      await yana.db.db.insert(messages).values({ chatId: chatId ?? '', role: 'user', text: `A message ${words}.` });
      await yana.db.db
        .insert(memoryFacts)
        .values({ assistantId, userId: owner, content: `A fact ${words}.`, kind: 'fact', source: 'chat' });
      await yana.db.db.insert(openWork).values({ assistantId, userId: owner, title: `Work ${words}` });
      await yana.db.db
        .insert(routines)
        .values({ userId: owner, assistantId, name: `Routine ${words}`, message: 'Do it.' });
      await yana.db.db.insert(files).values({
        userId: owner,
        assistantId,
        name: `file ${words}.txt`,
        kind: 'text',
        mediaType: 'text/plain',
        size: 1,
        chars: 1,
        sha256: words,
      });
      await yana.db.db.insert(ideas).values({
        userId: owner,
        spaceId: spaceOf,
        assistantId,
        picture: 'idea',
        title: `An idea ${words}`,
        text: '-',
        action: '-',
        message: '-',
        state: 'refused',
      });
    }
    await memoryMode('advanced');
    await run();
    expect(prompt()).toContain('renew my passport');
    expect(prompt()).not.toMatch(/of the other (space|person)/);
    await yana.db.db.update(user).set({ aboutYou: '' });
  });

  it('gives less of every source to a model with a small window, and still asks', async () => {
    for (let n = 0; n < 20; n += 1) await say(nora, 'user', `Message ${n}: ${'words '.repeat(200)}`);
    await run();
    const whole = prompt()?.length ?? 0;
    expect(prompt()).toContain('Message 0:');
    await yana.db.pool.query(
      `update ai_connections set models = jsonb_set(models, '{0,contextWindow}', '8000'::jsonb)`,
    );
    await yana.db.db.delete(ideaRounds);
    expect(await run()).toBe('none');
    const less = prompt()?.length ?? 0;
    expect(prompt()).toContain('Message 19:');
    expect(less).toBeLessThan(whole / 3);
    // 8,000 tokens, less a quarter for the answer, at two tokens for four bytes while the model was never counted.
    expect(less + (JSON.parse(ai.asked.at(-1) ?? '{}').messages[0].content as string).length).toBeLessThan(12_000);
    // Many short messages: what is collected shrinks until the request fits.
    await yana.db.db.delete(messages);
    await yana.db.db.delete(ideaRounds);
    for (let n = 0; n < 100; n += 1) await say(nora, 'user', `Short ${n}: ${'word '.repeat(7)}`);
    expect(await run()).toBe('none');
    expect(prompt()).toContain('Short 99:');
    expect(prompt()).not.toContain('Short 0:');
    await yana.db.pool.query(
      `update ai_connections set models = jsonb_set(models, '{0}', (models->0) - 'contextWindow')`,
    );
  });

  it('gives the text of a file only while it changed in the last two weeks', async () => {
    await file(nora, 'old.txt', 'An old file.', 'The words of the old file.', 20);
    await file(nora, 'new.txt', 'A new file.', 'The words of the new file.', 2);
    await run();
    expect(prompt()).toContain('old.txt: An old file.');
    expect(prompt()).toContain('The words of the new file.');
    expect(prompt()).not.toContain('The words of the old file.');
  });

  it('asks in the person’s language, with the day of the space’s time zone', async () => {
    await say(nora, 'user', 'Quiero renovar mi pasaporte.');
    await yana.db.db.update(user).set({ language: 'es' }).where(eq(user.id, miraId));
    await yana.db.db.update(spaces).set({ timeZone: 'Pacific/Kiritimati' }).where(eq(spaces.id, spaceId));
    await run();
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Kiritimati' }).format(new Date());
    expect(prompt()).toContain('Write in: Spanish');
    expect(prompt()).toContain(day);
    await yana.db.db.update(spaces).set({ timeZone: null }).where(eq(spaces.id, spaceId));
  });

  it('makes no call without anything of the person, and none while ideas are off or their model is gone', async () => {
    // Only a routine and the assistants: nothing the person said, saved or received.
    await yana.db.db
      .insert(routines)
      .values({ userId: miraId, assistantId: nora, name: 'Rent reminder', message: 'Remind me to pay the rent.' });
    expect(await run()).toBe('none');
    expect((await yana.db.db.select().from(ideaRounds))[0]?.outcome).toBe('none');
    await say(nora, 'user', 'I want to renew my passport in May.');
    await settings({ every: 'off' });
    expect(await run()).toBeNull();
    await settings({});
    await yana.app.get(SettingsStore).update({ ideas: { off: true } });
    expect(await run()).toBeNull();
    await yana.app.get(SettingsStore).update({ ideas: null, aiDefaults: {} });
    expect(await run()).toBeNull();
    expect(ai.asked).toHaveLength(0);
  });

  it('asks once and says that the round failed when the model fails or answers with no JSON', async () => {
    await say(nora, 'user', 'I want to renew my passport in May.');
    ai.status = 500;
    expect(await run()).toBe('failed');
    expect(ai.asked).toHaveLength(1);
    expect(await page()).toMatchObject({ state: 'failed', ideas: [] });
    ai.status = 200;
    ai.answer = () => 'I cannot help with that.';
    expect(await run()).toBe('failed');
    ai.answer = () => JSON.stringify({ ideas: [] });
    expect(await run()).toBe('none');
    expect((await page()).state).toBe('ready');
    expect(ai.asked).toHaveLength(3);
  });

  it('fills only the free places of the page, and makes no call when it is full', async () => {
    const passport = await say(nora, 'user', 'I want to renew my passport in May.');
    const five = (request: string) =>
      JSON.stringify({
        ideas: [1, 2, 3, 4, 5, 6].map((n) =>
          written({
            title: `Idea ${n} of ${ai.asked.length}`,
            text: `You want to [[renew your passport|${keyOf(request, 'renew my passport')}]]. Nora can list the steps.`,
          }),
        ),
      });
    ai.answer = five;
    expect(await run()).toBe('ideas');
    expect(await titles()).toEqual([1, 2, 3, 4, 5].map((n) => `Idea ${n} of 1`));
    expect(await run()).toBeNull();
    expect(ai.asked).toHaveLength(1);
    const [second] = (await page()).ideas.slice(1);
    await mira.post(`/api/spaces/${spaceId}/ideas/${second?.id}/refuse`);
    expect(await run()).toBe('ideas');
    expect(await titles()).toEqual(['Idea 1 of 2', 'Idea 1 of 1', 'Idea 3 of 1', 'Idea 4 of 1', 'Idea 5 of 1']);
    // What was refused and what was made before goes to the model, so that it does not come again.
    expect(prompt()).toContain('Ideas the person refused:\n- Idea 2 of 1');
    expect(prompt()).toContain('Ideas that were made before:\n- Idea 1 of 1');
    expect(passport).not.toBe('');
  });

  it('takes an idea off the page when its file is deleted, its work is done or its chat is cleared', async () => {
    const lease = await file(nora, 'lease.pdf', 'The lease.', 'Notice 30 days before the end.');
    await say(nora, 'user', 'I want to renew my passport in May.');
    await yana.db.db.insert(openWork).values({ assistantId: nora, userId: miraId, title: 'Compare movers' });
    const count = async () => (await mira.get(`/api/spaces/${spaceId}/ideas/fresh`)).json.count;
    ai.answer = (request) =>
      JSON.stringify({
        ideas: [
          written({
            title: 'From the work',
            text: `[[Compare movers|${keyOf(request, 'Compare movers')}]] waits. Nora can put the quotes side by side.`,
          }),
          written({
            title: 'From the file',
            text: `[[lease.pdf|${keyOf(request, 'lease.pdf:')}]]: Nora can draft it.`,
          }),
          written({
            title: 'From the chat',
            text: `You want to [[renew your passport|${keyOf(request, 'renew my passport')}]]. Nora can list the steps.`,
          }),
        ],
      });
    await run();
    expect(await titles()).toEqual(['From the work', 'From the file', 'From the chat']);
    await yana.db.db.update(openWork).set({ status: 'done' });
    // The number on the side menu follows at once.
    expect(await count()).toBe(2);
    expect(await titles()).toEqual(['From the file', 'From the chat']);
    await yana.db.db.delete(files).where(eq(files.id, lease));
    expect(await titles()).toEqual(['From the chat']);
    const [last] = await yana.db.db.select().from(messages);
    await yana.db.db
      .update(chats)
      .set({ deletedThrough: last?.seq ?? 0 })
      .where(eq(chats.id, chatOf[nora] ?? ''));
    expect(await titles()).toEqual([]);
    const states = await yana.db.db.select({ state: ideas.state }).from(ideas);
    expect(states).toEqual([{ state: 'gone' }, { state: 'gone' }, { state: 'gone' }]);
  });

  it('saves no idea of a source that the person turned off while the model was answering', async () => {
    await file(nora, 'lease.pdf', 'The lease.', 'Notice 30 days before the end.');
    ai.answer = async (request) => {
      await settings({ sourcesOff: ['files'] });
      return JSON.stringify({
        ideas: [written({ text: `[[lease.pdf|${keyOf(request, 'lease.pdf:')}]]: Nora can draft the notice.` })],
      });
    };
    expect(await run()).toBe('none');
    expect(await yana.db.db.select().from(ideas)).toEqual([]);
  });

  it('sends a refused title to the model only while its source is on, and still does not make it again', async () => {
    await file(nora, 'lease.pdf', 'The lease.', 'Notice 30 days before the end.');
    await say(nora, 'user', 'I want to renew my passport in May.');
    ai.answer = (request) =>
      JSON.stringify({
        ideas: [written({ text: `[[lease.pdf|${keyOf(request, 'lease.pdf:')}]]: Nora can draft the notice.` })],
      });
    await run();
    const [made] = (await page()).ideas;
    await mira.post(`/api/spaces/${spaceId}/ideas/${made?.id}/refuse`);
    await settings({ sourcesOff: ['files'] });
    // The same title again, now from the chat.
    ai.answer = (request) =>
      JSON.stringify({
        ideas: [
          written({
            title: 'send the lease notice, in time!',
            text: `You want to [[renew your passport|${keyOf(request, 'renew my passport')}]]. Nora can list the steps.`,
          }),
        ],
      });
    expect(await run()).toBe('none');
    expect(prompt()).toContain('Ideas the person refused:\n- none');
    await settings({});
    await run();
    expect(prompt()).toContain('Ideas the person refused:\n- Send the lease notice in time');
    // Nor after its file is deleted: the title would say what the file held.
    await yana.db.db.delete(files);
    expect(await run()).toBe('none');
    expect(prompt()).toContain('Ideas the person refused:\n- none');
  });

  it('tells the model the ideas that were made before only while their source is on', async () => {
    await file(nora, 'lease.pdf', 'The lease.', 'Notice 30 days before the end.');
    await say(nora, 'user', 'I want to renew my passport in May.');
    ai.answer = (request) =>
      JSON.stringify({
        ideas: [written({ text: `[[lease.pdf|${keyOf(request, 'lease.pdf:')}]]: Nora can draft the notice.` })],
      });
    await run();
    await settings({ sourcesOff: ['files'] });
    await run();
    expect(prompt()).toContain('Ideas that were made before:\n- none');
  });

  it('forgets an idea when About you is emptied or its routine is turned off', async () => {
    await yana.db.db.update(user).set({ aboutYou: 'I teach piano to children.' }).where(eq(user.id, miraId));
    await yana.db.db
      .insert(routines)
      .values({ userId: miraId, assistantId: nora, name: 'Rent reminder', message: 'Remind me to pay the rent.' });
    ai.answer = (request) =>
      JSON.stringify({
        ideas: [
          written({
            text: `You [[teach piano|${keyOf(request, 'About the person')}]]. Nora can plan the term.`,
            sources: [keyOf(request, 'Rent reminder')],
          }),
        ],
      });
    expect(await run()).toBe('ideas');
    expect(await titles()).toEqual(['Send the lease notice in time']);
    await yana.db.db.update(routines).set({ enabled: false });
    expect(await titles()).toEqual([]);
    // A refused title goes to the model only while what it rests on is there.
    await yana.db.db.update(ideas).set({ state: 'refused' });
    ai.answer = () => JSON.stringify({ ideas: [] });
    await run();
    expect(prompt()).toContain('Ideas the person refused:\n- none');
    await yana.db.db.update(ideas).set({ sources: [{ kind: 'aboutYou', id: miraId }] });
    await run();
    expect(prompt()).toContain('Ideas the person refused:\n- Send the lease notice in time');
    await yana.db.db.update(user).set({ aboutYou: '' });
    await say(nora, 'user', 'I want to renew my passport in May.');
    await run();
    expect(prompt()).toContain('Ideas the person refused:\n- none');
  });
});

describe('the settings of a space for its rounds', () => {
  const view = async () => (await mira.get(`/api/spaces/${spaceId}/ideas/settings`)).json as IdeasSettingsView;
  const now = async () => (await mira.post(`/api/spaces/${spaceId}/ideas/now`)).json as IdeasNow;

  it('reads as far back as the person chose', async () => {
    await say(nora, 'user', 'Said three days ago.', 3);
    await say(nora, 'user', 'Said ten days ago.', 10);
    await say(nora, 'user', 'Said twenty days ago.', 20);
    await file(nora, 'old.txt', 'An older file.', 'The text of the older file.', 20);
    for (const [range, words, held] of [
      ['week', 'last week', ['three']],
      ['twoWeeks', 'last two weeks', ['three', 'ten']],
      ['month', 'last month', ['three', 'ten', 'twenty']],
    ] as const) {
      await yana.db.db.delete(ideaRounds);
      expect((await settings({ range })).status).toBe(204);
      await run();
      for (const days of ['three', 'ten', 'twenty'])
        if (held.includes(days as never)) expect(prompt(), range).toContain(`Said ${days} days ago.`);
        else expect(prompt(), range).not.toContain(`Said ${days} days ago.`);
      expect(prompt()).toContain(`Chats of the ${words} (information only)`);
      expect(JSON.parse(ai.asked.at(-1) ?? '{}').messages[0].content).toContain(`the chats of the ${words}.`);
      // The text of a file, only while it changed in that time.
      expect(prompt()?.includes('The text of the older file.')).toBe(range === 'month');
    }
  });

  it('leaves out an assistant that the person left out: nothing of it is read, and no idea is for it', async () => {
    await say(nora, 'user', 'Nora, when is the lease over?');
    await say(maya, 'user', 'Maya, how much is the rent?');
    await fact(maya, 'The rent is 900 euros.');
    expect((await settings({ assistantsOff: [maya] })).status).toBe(204);
    // The model answers with an idea for the second assistant all the same.
    ai.answer = (request) =>
      JSON.stringify({
        ideas: [
          written({
            text: `You asked [[when the lease is over|${keyOf(request, 'when is the lease over')}]]. Nora can check.`,
          }),
          written({
            title: 'For the other one',
            text: `You asked [[when the lease is over|${keyOf(request, 'when is the lease over')}]]. Maya can check.`,
            assistant: 'a2',
          }),
        ],
      });
    expect(await run()).toBe('ideas');
    for (const words of ['Maya', 'how much is the rent', '900 euros']) expect(prompt()).not.toContain(words);
    expect(await titles()).toEqual(['Send the lease notice in time']);
    // An idea for Nora that rests on Maya's chat too leaves with Maya, and the model is not told its title again.
    await settings({});
    ai.answer = (request) =>
      JSON.stringify({
        ideas: [
          written({
            title: 'Of both chats',
            text: `You asked [[when the lease is over|${keyOf(request, 'when is the lease over')}]]. Nora can check.`,
            sources: [keyOf(request, 'when is the lease over'), keyOf(request, 'how much is the rent')],
          }),
        ],
      });
    expect(await run()).toBe('ideas');
    expect(await titles()).toContain('Of both chats');
    expect((await settings({ assistantsOff: [maya] })).status).toBe(204);
    expect(await titles()).not.toContain('Of both chats');
    await run();
    expect(prompt()).not.toContain('Of both chats');
    // Both left out: no round.
    await yana.db.db.delete(ideaRounds);
    await settings({ assistantsOff: [maya, nora] });
    ai.asked = [];
    expect(await run()).toBeNull();
    expect(ai.asked).toEqual([]);
  });

  it('makes one round when Get ideas now is pressed twice at the same moment, and counts its messages', async () => {
    await say(nora, 'user', 'When is the lease over?');
    const answers = await Promise.all([now(), now(), now()]);
    for (const answer of answers) expect(answer).toEqual({ result: 'started', since: expect.any(String) });
    // Claimed with the newest message: should the server stop now, the same messages are not paid for again.
    const [claimed] = await yana.db.db.select().from(ideaRounds).where(eq(ideaRounds.spaceId, spaceId));
    expect(claimed?.messageSeq).toBeGreaterThan(0);
    await until(async () => !(await view()).round.running);
    expect(ai.asked).toHaveLength(1);
  });

  it('makes a round at once with Get ideas now, whatever is due, and says how it ended', async () => {
    await say(nora, 'user', 'When is the lease over?');
    // A round was made today, and its ideas were never opened: nothing is due.
    await yana.db.db
      .insert(ideaRounds)
      .values({ userId: miraId, spaceId, ranAt: new Date(), outcome: 'none', messageSeq: 999_999 });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    ai.answer = async (request) => {
      await held;
      return JSON.stringify({
        ideas: [
          written({
            text: `You asked [[when the lease is over|${keyOf(request, 'When is the lease over')}]]. Nora can check.`,
          }),
        ],
      });
    };
    expect(await now()).toEqual({ result: 'started', since: expect.any(String) });
    await until(() => ai.asked.length === 1);
    expect((await view()).round).toEqual({ running: true, since: expect.any(String), at: null, outcome: null });
    // Asked again while it is made: the same round.
    expect(await now()).toEqual({ result: 'started', since: expect.any(String) });
    release();
    await until(async () => !(await view()).round.running);
    expect((await view()).round).toMatchObject({ running: false, outcome: 'ideas', at: expect.any(String) });
    expect(ai.asked).toHaveLength(1);
    expect(await titles()).toEqual(['Send the lease notice in time']);

    // A round that fails says so.
    ai.status = 500;
    expect(await now()).toEqual({ result: 'started', since: expect.any(String) });
    await until(async () => !(await view()).round.running);
    expect((await view()).round.outcome).toBe('failed');
    ai.status = 200;

    // Off: no round. A full page: no round.
    await settings({ every: 'off' });
    expect(await now()).toEqual({ result: 'notReady' });
    await settings({});
    await yana.db.db.insert(ideas).values(
      ['b', 'c', 'd', 'e'].map((title) => ({
        userId: miraId,
        spaceId,
        assistantId: nora,
        picture: 'idea' as const,
        title,
        text: '-',
        action: '-',
        message: '-',
      })),
    );
    ai.asked = [];
    expect(await now()).toEqual({ result: 'full' });
    expect(ai.asked).toEqual([]);
    // Not another person's space.
    expect((await admin.post(`/api/spaces/${spaceId}/ideas/now`)).status).toBe(404);
  });
});

describe('the rounds that are due', () => {
  const sweep = async () => {
    await idle();
    await rounds.sweep(true);
  };
  const round = async () => (await yana.db.db.select().from(ideaRounds).where(eq(ideaRounds.spaceId, spaceId)))[0];
  // Enough of the person in the space for a first round: ten messages, the first more than a week ago.
  const chatty = async (count = 10, daysAgo = 8) => {
    for (let n = 0; n < count; n += 1) await say(nora, 'user', `I want to renew my passport, part ${n}.`, daysAgo);
  };
  // The last round was that long ago.
  const ago = (ms: number, values: Partial<typeof ideaRounds.$inferInsert> = {}) =>
    yana.db.db
      .update(ideaRounds)
      .set({ ranAt: new Date(Date.now() - ms), ...values })
      .where(eq(ideaRounds.spaceId, spaceId));
  const one = (request: string): string =>
    JSON.stringify({
      ideas: [
        written({
          title: `Idea of round ${ai.asked.length}`,
          text: `You want to [[renew your passport|${keyOf(request, 'part 8')}]]. Nora can list the steps.`,
        }),
      ],
    });

  it('makes the first round after the person’s first week with ten messages', async () => {
    await chatty(9, 8);
    await sweep();
    await say(nora, 'user', 'And a tenth message.', 0);
    await yana.db.db.update(messages).set({ createdAt: new Date(Date.now() - 3 * DAY_MS) });
    await sweep();
    expect(ai.asked).toHaveLength(0);
    expect((await round())?.ranAt).toBeNull();
    await yana.db.db.update(messages).set({ createdAt: new Date(Date.now() - 8 * DAY_MS) });
    ai.answer = one;
    const told = vi.spyOn(yana.app.get(PhonesService), 'tellIdeas');
    await sweep();
    expect(ai.asked).toHaveLength(1);
    expect(await round()).toMatchObject({ outcome: 'ideas' });
    expect(await titles()).toEqual(['Idea of round 1']);
    // The person's phones are told, and not of a round that found nothing.
    expect(told.mock.calls).toEqual([[miraId, spaceId]]);
    ai.answer = () => JSON.stringify({ ideas: [] });
    await run();
    expect(told).toHaveBeenCalledTimes(1);
    told.mockRestore();
  });

  it('does not count the messages to an assistant that the person left out', async () => {
    await chatty(1);
    for (let n = 0; n < 9; n += 1) await say(maya, 'user', `For Maya, part ${n}.`, 8);
    await settings({ assistantsOff: [maya] });
    await sweep();
    expect(ai.asked).toHaveLength(0);
    await chatty(9);
    await say(maya, 'user', 'The newest, for Maya.', 0);
    await sweep();
    expect(ai.asked).toHaveLength(1);
    // Nothing new for Nora: no round a week later.
    await ago(8 * DAY_MS);
    await sweep();
    expect(ai.asked).toHaveLength(1);
  });

  it('makes a round when the person’s setting says so, by the days of the space’s time zone', async () => {
    await chatty();
    await sweep();
    expect(ai.asked).toHaveLength(1);
    const again = async (ms: number, asked: number) => {
      await say(nora, 'user', 'Something new.', 0);
      await ago(ms);
      await sweep();
      expect(ai.asked).toHaveLength(asked);
    };
    // Weekly at first.
    await again(6 * DAY_MS, 1);
    await again(7 * DAY_MS, 2);
    await settings({ every: 'threeDays' });
    await again(2 * DAY_MS, 2);
    await again(3 * DAY_MS, 3);
    // Daily: the day after, also when that is less than a day later. It is noon in the space.
    await settings({ every: 'daily' });
    await again(11 * HOUR_MS, 3);
    await again(13 * HOUR_MS, 4);
    // Not before eight in the morning of the person, whose phone it notifies, whatever the hour in the space.
    const own = (timeZone: string) => yana.db.db.update(user).set({ timeZone }).where(eq(user.id, miraId));
    await own(zoneAt(7));
    await again(2 * DAY_MS, 4);
    await own(zoneAt(8));
    await again(2 * DAY_MS, 5);
  });

  it('makes no round without a new message of the person, and a routine’s report is none', async () => {
    await chatty();
    await sweep();
    await ago(8 * DAY_MS);
    await say(nora, 'assistant', 'A reply that came later.', 0);
    await yana.db.db.insert(messages).values({
      chatId: chatOf[nora] ?? '',
      role: 'user',
      text: 'Run the rent reminder',
      routine: { id: '11111111-1111-4111-8111-111111111111', name: 'Rent' } as never,
    });
    await sweep();
    expect(ai.asked).toHaveLength(1);
    await say(nora, 'user', 'Something new.', 0);
    await sweep();
    expect(ai.asked).toHaveLength(2);
  });

  it('waits while the ideas of the last round were never opened, and not after a round that found nothing', async () => {
    await chatty();
    ai.answer = one;
    await sweep();
    expect(await titles()).toEqual(['Idea of round 1']);
    await say(nora, 'user', 'Something new.', 0);
    await ago(8 * DAY_MS);
    await sweep();
    expect(ai.asked).toHaveLength(1);
    // Opened before the ideas were there does not count.
    await ago(8 * DAY_MS, { openedAt: new Date(Date.now() - 9 * DAY_MS) });
    await sweep();
    expect(ai.asked).toHaveLength(1);
    ai.answer = () => JSON.stringify({ ideas: [] });
    await mira.post(`/api/spaces/${spaceId}/ideas/seen`, { ids: [] });
    await sweep();
    expect(ai.asked).toHaveLength(2);
    expect((await round())?.outcome).toBe('none');
    // A round that found nothing does not wait for the page.
    await say(nora, 'user', 'Something newer.', 0);
    await ago(8 * DAY_MS);
    await sweep();
    expect(ai.asked).toHaveLength(3);
  });

  it('tries a failed round again the next day, once, whatever the setting', async () => {
    await chatty();
    ai.status = 500;
    await sweep();
    expect((await round())?.outcome).toBe('failed');
    await sweep();
    expect(ai.asked).toHaveLength(1);
    // The next day, without a new message. It fails again.
    await ago(25 * HOUR_MS);
    await sweep();
    expect(ai.asked).toHaveLength(2);
    expect((await round())?.outcome).toBe('failedAgain');
    expect(((await mira.get(`/api/spaces/${spaceId}/ideas`)).json as IdeasPage).state).toBe('failed');
    // After that it waits for a new message and for the person's setting, as any round does.
    await ago(8 * DAY_MS);
    await sweep();
    expect(ai.asked).toHaveLength(2);
    await say(nora, 'user', 'Something new.', 0);
    await ago(25 * HOUR_MS);
    await sweep();
    expect(ai.asked).toHaveLength(2);
    ai.status = 200;
    await ago(8 * DAY_MS);
    await sweep();
    expect(ai.asked).toHaveLength(3);
    expect((await round())?.outcome).toBe('none');
  });

  it.each(['ideas', 'none'] as const)(
    'loses a round that broke after its model was called, and does not pay for it twice (the one before: %s)',
    async (before) => {
      await chatty();
      if (before === 'ideas') ai.answer = one;
      await sweep();
      expect((await round())?.outcome).toBe(before);
      await mira.post(`/api/spaces/${spaceId}/ideas/seen`, { ids: [] });
      await say(nora, 'user', 'Something new.', 0);
      await ago(8 * DAY_MS);
      // The answer came, and the round could not be saved: as when the server stops during the call.
      const save = vi.spyOn(rounds as unknown as { save: () => Promise<never> }, 'save');
      save.mockRejectedValueOnce(new Error('The database is away.'));
      await sweep();
      save.mockRestore();
      expect(ai.asked).toHaveLength(2);
      expect(await round()).toMatchObject({ outcome: null });
      // Not again later, and not after the person's days either: only with a new message.
      await sweep();
      await ago(8 * DAY_MS);
      await sweep();
      expect(ai.asked).toHaveLength(2);
      await say(nora, 'user', 'Something newer.', 0);
      await sweep();
      expect(ai.asked).toHaveLength(3);
    },
  );

  it('keeps the time of a round that could not be made, and looks at it again later', async () => {
    await chatty();
    await sweep();
    await say(nora, 'user', 'Something new.', 0);
    const before = new Date(Date.now() - 8 * DAY_MS);
    await ago(8 * DAY_MS);
    // The model of the server is gone.
    await yana.app.get(SettingsStore).update({ aiDefaults: {} });
    await sweep();
    expect(ai.asked).toHaveLength(1);
    expect(Math.abs(((await round())?.ranAt?.getTime() ?? 0) - before.getTime())).toBeLessThan(5_000);
    // It is back, and the round is not looked at again within the hour.
    await yana.app.get(SettingsStore).update({ aiDefaults: { assistantModel: { connectionId, model: 'test-model' } } });
    await sweep();
    expect(ai.asked).toHaveLength(1);
    (rounds as unknown as { waiting: Map<string, number> }).waiting.clear();
    await sweep();
    expect(ai.asked).toHaveLength(2);
  });

  it('makes a due round when the person opens the page, and by itself with the reminders', async () => {
    await chatty();
    ai.answer = one;
    await mira.post(`/api/spaces/${spaceId}/ideas/seen`, { ids: [] });
    await until(async () => (await titles()).length === 1);
    expect(ai.asked).toHaveLength(1);
    // The page is opened, the week is over and the person wrote: the reminders' own look finds it.
    await idle();
    await mira.post(`/api/spaces/${spaceId}/ideas/seen`, { ids: [] });
    await idle();
    await say(nora, 'user', 'Something new.', 0);
    await ago(8 * DAY_MS);
    await yana.db.db.update(ideaRounds).set({ openedAt: new Date() });
    (rounds as unknown as { swept: number }).swept = 0;
    await yana.app.get(RoutineScheduler).check();
    await until(() => ai.asked.length === 2);
    await idle();
    expect(ai.asked).toHaveLength(2);
    expect((await round())?.outcome).toBe('ideas');
  });

  it('makes none while ideas are off, for the person or for the server', async () => {
    await chatty();
    await settings({ every: 'off' });
    await sweep();
    await settings({});
    await yana.app.get(SettingsStore).update({ ideas: { off: true } });
    await sweep();
    expect(ai.asked).toHaveLength(0);
    expect((await round())?.ranAt).toBeNull();
    await yana.app.get(SettingsStore).update({ ideas: null });
    await sweep();
    expect(ai.asked).toHaveLength(1);
  });

  // More spaces of the person that are due.
  const more = async (count: number) => {
    for (let n = 0; n < count; n += 1) {
      const id = (await mira.post('/api/spaces', { name: `Space ${n}`, assistantName: `Helper${n}` })).json
        .id as string;
      const [helper] = await yana.db.db.select().from(assistants).where(eq(assistants.spaceId, id));
      const found = await yana.db.db
        .select()
        .from(chats)
        .where(eq(chats.assistantId, helper?.id ?? ''));
      const chat =
        found[0] ?? (await yana.db.db.insert(chats).values({ userId: miraId, assistantId: helper?.id }).returning())[0];
      await yana.db.db.insert(messages).values(
        Array.from({ length: 10 }, (_, each) => ({
          chatId: chat?.id ?? '',
          role: 'user' as const,
          text: `A message ${each} of space ${n}.`,
          createdAt: new Date(Date.now() - 8 * DAY_MS),
        })),
      );
    }
    await yana.db.db.update(spaces).set({ timeZone: zoneAt(12) });
  };

  it('makes the round of a page that is opened during a look next, before those that waited longer', async () => {
    await chatty();
    await more(4);
    // The last of the five in the order of the look, which makes three.
    const order = await (rounds as unknown as { due: () => Promise<{ spaceId: string }[]> }).due();
    const last = order.at(-1)?.spaceId ?? '';
    expect(order).toHaveLength(5);
    let answer = () => {};
    const held = new Promise<void>((done) => {
      answer = done;
    });
    ai.answer = async () => {
      await held;
      return JSON.stringify({ ideas: [] });
    };
    await idle();
    const look = rounds.sweep(true);
    await until(() => ai.asked.length === 1);
    await mira.post(`/api/spaces/${last}/ideas/seen`, { ids: [] });
    answer();
    await look;
    await idle();
    expect(ai.asked).toHaveLength(3);
    const made = await yana.db.db.select().from(ideaRounds).where(eq(ideaRounds.spaceId, last));
    expect(made[0]?.outcome).toBe('none');
  });

  it('makes a round once when two looks come together, and a few rounds in one look', async () => {
    await chatty();
    await Promise.all([sweep(), sweep()]);
    expect(ai.asked).toHaveLength(1);
    await more(5);
    // Two servers that read the same due round: one of them gets it.
    type Inside = { due: () => Promise<object[]>; claim: (due: object) => Promise<Date | null> };
    const [first] = await (rounds as unknown as Inside).due();
    const taken = await Promise.all([1, 2].map(() => (rounds as unknown as Inside).claim(first ?? {})));
    expect(taken.filter(Boolean)).toHaveLength(1);
    // That one is claimed and never made. Of the other four, a look makes three and the next makes the last.
    await sweep();
    expect(ai.asked).toHaveLength(4);
    await sweep();
    expect(ai.asked).toHaveLength(5);
    await sweep();
    expect(ai.asked).toHaveLength(5);
  });
});

describe('an idea that the person takes up', () => {
  // Three ideas on the page: two of Nora and one of Maya.
  const three = async () => {
    await yana.db.db.update(user).set({ aboutYou: 'I teach piano to children.' }).where(eq(user.id, miraId));
    await say(nora, 'user', 'The spring recital is in April.');
    ai.answer = () =>
      JSON.stringify({
        ideas: [
          written({ title: 'Plan the recital', text: 'You [[teach piano|about-you]]. Nora can plan the recital.' }),
          written({ title: 'Write to the parents', text: 'You [[teach piano|about-you]]. Nora can draft a note.' }),
          written({
            title: 'Set the lesson fees',
            text: 'You [[teach piano|about-you]]. Maya can work out the fees.',
            assistant: 'a2',
          }),
        ],
      });
    expect(await run()).toBe('ideas');
    return Object.fromEntries((await page()).ideas.map((idea) => [idea.title, idea.id]));
  };
  const send = (assistantId: string, body: object) => mira.post(`/api/chats/${chatOf[assistantId]}/messages`, body);
  // The replies have ended: nothing is written while the next test starts.
  const replied = () => until(async () => (await yana.db.db.$count(messages, eq(messages.status, 'streaming'))) === 0);
  const states = async () =>
    Object.fromEntries((await yana.db.db.select().from(ideas)).map((idea) => [idea.title, idea.state]));

  it('ends the idea when its message is sent, and two ideas with one message', async () => {
    const id = await three();
    // A message of the person's own ends none.
    expect((await send(nora, { text: 'Hello Nora.' })).status).toBe(201);
    await replied();
    expect(await titles()).toHaveLength(3);
    const sent = await send(nora, {
      text: 'Plan the recital and show me first.\nDraft a note to the parents.',
      ideas: [id['Plan the recital'], id['Write to the parents']],
    });
    expect(sent.status).toBe(201);
    await replied();
    expect(await titles()).toEqual(['Set the lesson fees']);
    expect(await states()).toMatchObject({ 'Plan the recital': 'done', 'Write to the parents': 'done' });
    const ended = await yana.db.db.select().from(ideas).where(eq(ideas.state, 'done'));
    expect(ended.every((idea) => idea.endedAt !== null)).toBe(true);
    // A round does not make it again.
    ai.answer = () =>
      JSON.stringify({
        ideas: [written({ title: 'Plan the recital!', text: 'You [[teach piano|about-you]]. Nora can plan it.' })],
      });
    await say(nora, 'user', 'Something new.', 0);
    await run();
    expect(await titles()).toEqual(['Set the lesson fees']);
  });

  it('ends the idea with a message that waits for the reply being written', async () => {
    const id = await three();
    let reply = () => {};
    ai.held = new Promise((done) => {
      reply = done;
    });
    const first = await send(nora, { text: 'Hello Nora.' });
    expect(first.json.reply).not.toBeNull();
    const waiting = await send(nora, { text: 'Plan the recital and show me first.', ideas: [id['Plan the recital']] });
    expect(waiting.status).toBe(201);
    expect(waiting.json.reply).toBeNull();
    expect(await states()).toMatchObject({ 'Plan the recital': 'done', 'Write to the parents': 'new' });
    ai.held = null;
    reply();
    await replied();
  });

  it('keeps the idea when the message was not sent, and an idea that is not this chat’s', async () => {
    const id = await three();
    // No words: refused.
    expect((await send(nora, { text: '', ideas: [id['Plan the recital']] })).status).toBe(400);
    // Another person's chat.
    expect(
      (await admin.post(`/api/chats/${chatOf[nora]}/messages`, { text: 'Hello.', ideas: [id['Plan the recital']] }))
        .status,
    ).toBe(404);
    // Maya's idea in Nora's chat, and an idea that does not exist.
    const sent = await send(nora, {
      text: 'Work out the fees.',
      ideas: [id['Set the lesson fees'], '11111111-1111-4111-8111-111111111111'],
    });
    expect(sent.status).toBe(201);
    await replied();
    expect(await titles()).toHaveLength(3);
  });
});

describe('the checks on the model’s answer', () => {
  const item = (key: string, kind: IdeaItem['ref']['kind'], assistantId: string | null): IdeaItem => ({
    key,
    ref: { kind, id: key },
    assistantId,
    link: kind === 'aboutYou' ? { kind } : { kind: 'memory', assistantId: assistantId ?? '' },
  });
  const input: IdeaInput = {
    today: '2027-01-01',
    range: 'twoWeeks',
    language: 'en',
    name: 'Mira',
    aboutYou: { ...item('about-you', 'aboutYou', null), text: 'I teach piano.' },
    spaceName: 'Home',
    spaceAbout: null,
    assistants: [
      { id: 'nora', name: 'Nora', main: true, about: '', uses: [] },
      { id: 'maya', name: 'Maya', main: false, about: '', uses: [] },
    ],
    memories: [
      { ...item('m1', 'memory', 'nora'), kind: 'fact', text: 'The lease ends on 31 March.' },
      { ...item('m2', 'memory', 'maya'), kind: 'fact', text: 'The car insurance renews in June.' },
    ],
    openWork: [],
    routines: [{ ...item('r1', 'routine', 'nora'), name: 'Rent reminder', message: 'Remind me to pay the rent.' }],
    files: [],
    messages: [],
    refused: ['Plan the summer trip'],
    quiet: ['Sort the tax papers'],
    made: ['Book the dentist'],
  };
  const good = { text: 'Your [[lease|m1]] ends on 31 March. Nora can draft the notice.' };
  const check = (...list: Written[]) => checkIdeas(JSON.stringify({ ideas: list.map(written) }), input);
  const why = (idea: Written) => check(idea).dropped[0]?.why;

  it('keeps an idea with one link to a source of the round, held by the assistant that the text names', () => {
    expect(check(good)).toEqual({
      ideas: [
        {
          title: 'Send the lease notice in time',
          text: 'Your lease ends on 31 March. Nora can draft the notice.',
          action: 'Draft the notice',
          message: 'Draft the notice for my landlord and show it to me first.',
          picture: 'home',
          assistantId: 'nora',
          linked: { start: 5, end: 10, link: { kind: 'memory', assistantId: 'nora' } },
          sources: [{ kind: 'memory', id: 'm1' }],
        },
      ],
      dropped: [],
    });
    // About you belongs to no assistant: any of them may take the idea.
    const own = check({ text: 'You [[teach piano|about-you]]. Maya can plan the lessons.', assistant: 'a2' });
    expect(own.ideas[0]).toMatchObject({ assistantId: 'maya', linked: { link: { kind: 'aboutYou' } } });
    expect(why({ text: 'You [[teach piano|about-you]]. Nora can plan the lessons.', assistant: 'a9' })).toMatch(
      /does not hold/,
    );
    // A web or mail address is allowed.
    expect(
      check({ ...good, message: 'Write to anna@example.com about https://example.com and show me first.' }).ideas,
    ).toHaveLength(1);
  });

  it('drops an idea without exactly one known link, or with a source that the round did not give', () => {
    expect(why({ text: 'Your lease ends on 31 March. Nora can draft the notice.' })).toMatch(/one link/);
    expect(why({ text: 'Your [[lease|m1]] and [[car|m2]]. Nora can draft the notice.' })).toMatch(/one link/);
    expect(why({ text: 'Your [[lease|m9]] ends. Nora can draft the notice.' })).toMatch(/one link/);
    expect(why({ ...good, sources: ['m1', 'f7'] })).toBe('an unknown source');
    expect(why({ ...good, sources: 'f7' as never })).toBe('an unknown source');
    expect(why({ ...good, title: { a: 1 } as never })).toBe('a part is empty');
    // A routine may be among what the idea rests on, and is never the link.
    expect(check({ ...good, sources: ['r1'] }).ideas[0]?.sources).toEqual([
      { kind: 'memory', id: 'm1' },
      { kind: 'routine', id: 'r1' },
    ]);
    expect(why({ text: 'Your [[rent reminder|r1]] runs. Nora can change it.' })).toMatch(/one link/);
    // Markup that is not a link, and a link without words.
    expect(why({ text: 'Your [[ lease [[lease|m1]] ends. Nora can draft the notice.' })).toMatch(/one link/);
    expect(why({ text: 'Your lease[[ |m1]] ends. Nora can draft the notice.' })).toMatch(/one link/);
  });

  it('drops an idea whose assistant does not hold the linked source or is not named in the text', () => {
    expect(why({ ...good, assistant: 'a2' })).toMatch(/does not hold/);
    expect(why({ ...good, assistant: 'a7' })).toMatch(/does not hold/);
    expect(why({ text: 'Your [[lease|m1]] ends on 31 March. Maya can draft the notice.' })).toMatch(/does not name/);
  });

  it('drops a message that the chat would read as a mention or a command, and hidden characters', () => {
    expect(why({ ...good, message: '@Maya draft the notice.' })).toMatch(/mention/);
    expect(why({ ...good, message: '/clear' })).toMatch(/mention/);
    expect(why({ ...good, message: 'Draft the notice\u200b and show me first.' })).toMatch(/mention/);
    expect(why({ ...good, title: 'Send the lease\u202e notice' })).toMatch(/mention/);
  });

  it('drops an idea with a part that is empty or too long, and one that holds a secret', () => {
    expect(why({ ...good, action: '' })).toBe('a part is empty');
    expect(why({ ...good, title: 'x'.repeat(71) })).toBe('a part is too long');
    expect(why({ ...good, action: 'x'.repeat(33) })).toBe('a part is too long');
    expect(why({ ...good, message: 'x'.repeat(501) })).toBe('a part is too long');
    expect(why({ text: `Your [[lease|m1]] ends. Nora can draft the notice. ${'x'.repeat(300)}` })).toBe(
      'a part is too long',
    );
    expect(why({ ...good, message: 'Use the password: Tr0ub4dor&3 and show me first.' })).toBe('looks like a secret');
    expect(why({ ...good, message: 'Pay with the Visa 4539 1488 0343 6467 and show me first.' })).toBe(
      'looks like a secret',
    );
    // A long number that is no card stays.
    expect(check({ ...good, message: 'Ask about order 114 2233445 6677881 and show me first.' }).ideas).toHaveLength(1);
  });

  it('drops a repeat: of a refused idea, one made before, a routine’s name, or another idea of the same answer', () => {
    for (const title of ['plan the summer trip.', 'Sort the  tax papers', 'BOOK THE DENTIST', 'Rent reminder'])
      expect(why({ ...good, title })).toBe('a repeat');
    const twice = check(good, good);
    expect([twice.ideas.length, twice.dropped[0]?.why]).toEqual([1, 'a repeat']);
  });

  it('takes no more ideas than there are places, and reads an answer around its JSON', () => {
    const three = [1, 2, 3].map((n) => written({ ...good, title: `Idea ${n}` }));
    const answer = `Here you are:\n\`\`\`json\n${JSON.stringify({ ideas: three })}\n\`\`\``;
    const { ideas: kept, dropped } = checkIdeas(answer, input, 2);
    expect(kept.map((idea) => idea.title)).toEqual(['Idea 1', 'Idea 2']);
    expect(dropped).toEqual([{ title: 'Idea 3', why: 'no place left' }]);
    expect(checkIdeas('I cannot.', input).dropped).toEqual([{ title: '', why: 'not JSON' }]);
    expect(checkIdeas('{"ideas": "none"}', input)).toEqual({ ideas: [], dropped: [] });
  });
});
