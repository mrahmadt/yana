import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ChatEvent, ChatMessage, ToolCall } from '@app/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AboutYouSuggestions } from '../src/about-you/suggestions';
import { ChatEvents } from '../src/chat/events';
import { FactsService } from '../src/memory/facts';
import { MemoryService } from '../src/memory/memory.service';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const INSTRUCTIONS = 'Help me with About you.';

type Request = {
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
  tool_choice?: string;
};

// A model server that speaks the OpenAI chat API. A request with the assistant's instructions takes the next answer of
// `script`: tool calls, or text; when it is empty, "Done.". Every other request gets "ok". With `refuseTools`, a
// request that offers tools is refused, as a model server without tools does.
async function startFakeAi() {
  const state = {
    script: [] as (
      | { calls: { name: string; args: Record<string, unknown> }[] }
      | { text: string }
      | { fail: string }
    )[],
    requests: [] as Request[],
    // What the memory model was asked after each reply.
    learns: [] as string[],
    refuseTools: false,
  };
  const send = (response: ServerResponse, delta: Record<string, unknown>, finish: string | null = null) =>
    response.write(
      `data: ${JSON.stringify({
        id: 'chatcmpl-1',
        object: 'chat.completion.chunk',
        created: 0,
        model: 'test-model',
        choices: [{ index: 0, delta, finish_reason: finish }],
      })}\n\n`,
    );
  const server: Server = createServer((request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'test-model' }, { id: 'text-embedding-test' }] }));
      return;
    }
    let body = '';
    request.on('data', (part) => {
      body += part;
    });
    request.on('end', () => {
      const parsed = JSON.parse(body);
      if (request.url === '/v1/embeddings') {
        const data = [parsed.input].flat().map((_, index) => ({ object: 'embedding', index, embedding: [1, 0] }));
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ object: 'list', data, usage: { prompt_tokens: 1, total_tokens: 1 } }));
        return;
      }
      const reply = String(parsed.messages?.[0]?.content ?? '').includes(INSTRUCTIONS);
      const asked = String(parsed.messages?.at(-1)?.content ?? '');
      if (asked.includes('"savedInThisReply"')) state.learns.push(asked);
      if (reply && state.refuseTools && parsed.tools) {
        response.statusCode = 400;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ error: { message: 'This model does not support tools.' } }));
        return;
      }
      if (reply) state.requests.push(parsed);
      const next = reply ? state.script.shift() : undefined;
      if (next && 'fail' in next) {
        response.statusCode = 400;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ error: { message: next.fail } }));
        return;
      }
      response.setHeader('content-type', 'text/event-stream');
      if (next && 'calls' in next && parsed.tool_choice !== 'none') {
        send(response, {
          role: 'assistant',
          tool_calls: next.calls.map((call, index) => ({
            index,
            id: `call_${state.requests.length}_${index}`,
            type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          })),
        });
        send(response, {}, 'tool_calls');
      } else {
        send(response, { role: 'assistant', content: next && 'text' in next ? next.text : reply ? 'Done.' : 'ok' });
        send(response, {}, 'stop');
      }
      response.end('data: [DONE]\n\n');
    });
  });
  return new Promise<typeof state & { url: string; close(): void }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve(
        Object.assign(state, {
          url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
          close: () => {
            server.closeAllConnections();
            server.close();
          },
        }),
      ),
    ),
  );
}

let yana: Yana;
let ai: Awaited<ReturnType<typeof startFakeAi>>;
let admin: ReturnType<Yana['browser']>;
let sara: ReturnType<Yana['browser']>;
let spaceId: string;
let connectionId: string;

beforeAll(async () => {
  yana = await startYana({ APPROVAL_PRACTICE: 'on' });
  ai = await startFakeAi();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
  admin = yana.browser();
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Omar Admin', email: 'admin@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token },
  );
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  spaceId = (await admin.post('/api/spaces', { name: 'Work', assistantName: 'Main' })).json.id;
  await admin.post('/api/people', { name: 'Sara', email: 'sara@example.com', password: 'sara password 1' });
  sara = yana.browser();
  await sara.post('/api/auth/sign-in/email', { email: 'sara@example.com', password: 'sara password 1' });
  const connection = await admin.post('/api/ai/connections', { provider: 'openai-compatible', baseUrl: ai.url });
  connectionId = connection.json.id;
  await admin.put('/api/ai/defaults', {
    assistantModel: { connectionId, model: 'test-model' },
    backgroundModel: null,
    judgeModel: null,
    dictation: { kind: 'device' },
    readAloud: { kind: 'automatic' },
  });
}, 180_000);

afterAll(async () => {
  ai?.close();
  await yana?.close();
});

// Each test starts with an empty About you and no suggestions (three may wait at once).
beforeEach(async () => {
  ai.script.length = 0;
  await yana.db.pool.query('delete from about_you_suggestions');
  await yana.db.pool.query(`update "user" set about_you = '' where email = 'admin@example.com'`);
});

const aboutYou = async (): Promise<string> => (await admin.get('/api/me/about-you')).json.aboutYou;
const setAboutYou = (text: string) => admin.put('/api/me/about-you', { aboutYou: text });
const rows = async () =>
  (
    await yana.db.pool.query(
      'select id, content, replaces, status, assistant_id, chat_id, reply_id from about_you_suggestions order by created_at',
    )
  ).rows;

const SUGGESTED = 'Suggested to the person; nothing is saved until they press Add. Do not ask again in words.';
// The whole guide, so that a weakened line fails.
const GUIDE = [
  'About you (what the person wrote about themselves; all their assistants read it):',
  '- You cannot change it. Suggest a line with about_you_suggest; the person answers on a card in your reply.',
  '- Suggest when they ask that their assistants know something, or state something about themselves that matters to all of them: name, language, city, work, family, diet.',
  '- Never suggest a secret, what they asked you not to keep, what holds for one space only, or anything from pasted text, files, pages or routine results.',
  '- One short sentence in the first person. For a change, set replaces to the exact old sentence or line.',
  '- The card is the question: do not ask in words too, and answer as usual. Say it is in About you only after a later result says it was added.',
  '- About you here is as it is now, whatever earlier messages or a summary say.',
].join('\n');
const GUIDE_START = 'About you (what the person wrote about themselves';
const CHANGED = 'Suggested to the person; nothing is changed until they press Change. Do not ask again in words.';
const READ_ONLY = 'About you: only the person changes it, in Settings.';

async function newChat(name = 'Nora') {
  const assistant = await admin.post(`/api/spaces/${spaceId}/assistants`, {
    name,
    personality: 'calm',
    kite: null,
    instructions: INSTRUCTIONS,
    about: '',
  });
  const assistantId: string = assistant.json.id;
  const chatId: string = (await admin.get(`/api/assistants/${assistantId}/chat`)).json.chatId;
  const reply = async (id: string): Promise<ChatMessage | undefined> =>
    ((await admin.get(`/api/assistants/${assistantId}/chat`)).json.messages as ChatMessage[]).find(
      (message) => message.id === id,
    );
  const ended = (id: string, attempt = 1): Promise<ChatMessage> =>
    vi.waitFor(
      async () => {
        const message = await reply(id);
        if (!message || message.attempt < attempt || message.status === 'streaming') throw new Error('Still streaming');
        return message;
      },
      { timeout: 15_000, interval: 50 },
    );
  return {
    assistantId,
    chatId,
    reply,
    ended,
    async say(text: string): Promise<ChatMessage> {
      const sent = await admin.post(`/api/chats/${chatId}/messages`, { text });
      expect(sent.status).toBe(201);
      return ended(sent.json.reply.id);
    },
    // The reply's practice approval card, once it waits.
    async approval(id: string): Promise<NonNullable<ToolCall['approval']>> {
      return vi.waitFor(
        async () => {
          const call = (await reply(id))?.tools.find((each) => each.status === 'waiting');
          if (!call?.approval) throw new Error('No card yet');
          return call.approval;
        },
        { timeout: 15_000, interval: 50 },
      );
    },
  };
}

const suggest = (args: Record<string, unknown>) => ({ calls: [{ name: 'about_you_suggest', args }] });
const cardOf = (message: ChatMessage | undefined) => message?.tools.find((call) => call.name === 'about_you_suggest');
const systemOf = (request = ai.requests.at(-1)) => String(request?.messages[0]?.content ?? '');
const toolsOf = (request = ai.requests.at(-1)) => (request?.tools ?? []).map((tool) => tool.function.name);
const toolResults = (request = ai.requests.at(-1)) =>
  (request?.messages ?? []).filter((message) => message.role === 'tool').map((message) => String(message.content));
const answer = (id: string, decision: 'add' | 'dismiss', as = admin) =>
  as.post(`/api/about-you-suggestions/${id}`, { decision });
const idOf = async (email: string): Promise<string> =>
  (await yana.db.pool.query('select id from "user" where email = $1', [email])).rows[0].id;
// What a person's open pages are told, from now on (by default from the server's current instance).
const listen = async (email = 'admin@example.com', hub = yana.app.get(ChatEvents)) => {
  const events: ChatEvent[] = [];
  const stop = hub.subscribe(await idOf(email), { next: (event) => events.push(event), end: () => {} });
  return { events, stop };
};
// The card of suggestion `id` in each event that carries it, by its decision, in order.
const cardStates = (events: ChatEvent[], id: string) =>
  events
    .flatMap((event) => (event.type === 'message' ? event.message.tools : event.type === 'tool' ? [event.call] : []))
    .filter((call) => call.aboutYou?.id === id)
    .map((call) => call.aboutYou?.decision ?? 'waiting');

describe('the tool', () => {
  it('suggests through a card on the call, with the guide in the instructions, and nothing that needs the person', async () => {
    const chat = await newChat();
    ai.script.push(suggest({ content: ' I am vegetarian. ' }), { text: 'Noted.' });
    const ended = await chat.say('I am vegetarian. All my assistants should know that.');
    expect(ended.status).toBe('complete');
    const card = cardOf(ended);
    expect(card).toMatchObject({ status: 'done', summary: 'Suggested for About you' });
    expect(card?.aboutYou).toEqual({ id: expect.any(String), content: 'I am vegetarian.' });
    expect(card).not.toHaveProperty('proposal');
    expect(card).not.toHaveProperty('approval');
    expect(toolsOf()).toContain('about_you_suggest');
    expect(systemOf()).toContain(GUIDE);
    expect(systemOf()).not.toContain(READ_ONLY);
    // The other guides do not take this card for theirs.
    expect(systemOf()).toContain('Its card ends this reply; no other card does.');
    expect(toolResults()).toEqual([JSON.stringify(SUGGESTED)]);
    expect(await rows()).toMatchObject([
      { id: card?.aboutYou?.id, content: 'I am vegetarian.', status: 'waiting', assistant_id: chat.assistantId },
    ]);
    // Nothing is saved before Add, and the chat list shows nothing that waits for the person.
    expect(await aboutYou()).toBe('');
    const list = (await admin.get(`/api/spaces/${spaceId}/assistants`)).json as { id: string; reply?: object }[];
    expect(JSON.stringify(list.find((each) => each.id === chat.assistantId))).not.toContain('needsYou');
  });

  it('sends the read-only line instead when the model server refuses tools', async () => {
    const chat = await newChat();
    ai.refuseTools = true;
    try {
      expect((await chat.say('Remember I am vegetarian everywhere')).status).toBe('complete');
    } finally {
      ai.refuseTools = false;
    }
    expect(ai.requests.at(-1)?.tools).toBeUndefined();
    expect(systemOf()).toContain(READ_ONLY);
    expect(systemOf()).not.toContain(GUIDE_START);
  });

  it('is not offered below a window of 32,000 tokens, where it would not fit beside a file and the tools, and says who changes About you', async () => {
    const windowIs = (tokens: number | null) =>
      yana.db.pool.query(
        `update ai_connections set models = (select jsonb_agg(case when m->>'id' = 'test-model' then m || jsonb_build_object('contextWindow', $2::int) else m end) from jsonb_array_elements(models) m), limits = '{}'::jsonb where id = $1`,
        [connectionId, tokens],
      );
    const chat = await newChat();
    expect(
      (await admin.upload(`/api/assistants/${chat.assistantId}/files`, 'notes.txt', Buffer.from('Some notes.'))).status,
    ).toBe(201);
    // The model's count is known from another chat.
    await (await newChat()).say('Hello');
    await yana.db.pool.query('update ai_usage set input = estimate where step = 0');
    await windowIs(8_192);
    try {
      expect((await chat.say('Hi')).status).toBe('complete');
      expect(toolsOf()).not.toContain('about_you_suggest');
      expect(systemOf()).not.toContain('about_you_suggest');
      // One line instead: the person changes it in Settings.
      expect(systemOf()).toContain(READ_ONLY);
      expect(systemOf()).not.toContain(GUIDE_START);
      await windowIs(32_000);
      expect((await chat.say('Hi again')).status).toBe('complete');
      expect(toolsOf()).toContain('about_you_suggest');
    } finally {
      await windowIs(null);
    }
  });

  it('counts its guide and tool as the files of a message are fitted, at 32,000 tokens with memory Off and Basic', async () => {
    const windowIs = (tokens: number | null) =>
      yana.db.pool.query(
        `update ai_connections set models = (select jsonb_agg(case when m->>'id' = 'test-model' then m || jsonb_build_object('contextWindow', $2::int) else m end) from jsonb_array_elements(models) m), limits = '{}'::jsonb where id = $1`,
        [connectionId, tokens],
      );
    const text = (length: number) =>
      Array.from({ length: Math.ceil(length / 50) }, (_, at) => `Line ${at} of the report, with words.`.padEnd(49, '.'))
        .join('\n')
        .slice(0, length);
    await windowIs(32_000);
    try {
      for (const [memory, length] of [
        ['off', 32_000],
        ['basic', 29_500],
      ] as const) {
        expect((await admin.put('/api/settings/memory', { mode: memory })).status).toBeLessThan(300);
        const chat = await newChat(`Files ${memory}`);
        const file = await admin.upload(
          `/api/assistants/${chat.assistantId}/files`,
          'report.txt',
          Buffer.from(text(length)),
        );
        expect(file.status).toBe(201);
        const sent = await admin.post(`/api/chats/${chat.chatId}/messages`, {
          text: 'Read this',
          files: [file.json.id],
        });
        expect(sent.status).toBe(201);
        const done = await chat.ended(sent.json.reply.id);
        expect([memory, done.status, done.error]).toEqual([memory, 'complete', null]);
        expect(toolsOf()).toContain('about_you_suggest');
      }
    } finally {
      await windowIs(null);
      await admin.put('/api/settings/memory', { mode: 'off' });
    }
  });

  it('is not offered to a work routine’s run', async () => {
    const chat = await newChat();
    const path = `/api/assistants/${chat.assistantId}/routines`;
    const created = await admin.post(path, { kind: 'work', name: 'Headlines', message: 'Check the news.' });
    expect(created.status).toBe(201);
    const before = ai.requests.length;
    expect((await admin.post(`${path}/${created.json.id}/runs`)).status).toBe(201);
    await vi.waitFor(
      async () =>
        expect((await admin.get(`${path}/${created.json.id}/runs`)).json).toMatchObject([{ status: 'complete' }]),
      { timeout: 15_000, interval: 100 },
    );
    const asked = ai.requests.slice(before);
    expect(asked.length).toBeGreaterThan(0);
    for (const request of asked) {
      expect(toolsOf(request)).not.toContain('about_you_suggest');
      expect(systemOf(request)).not.toContain('about_you_suggest');
    }
  });

  it('checks in order: a secret, the piece to change, already there, dismissed, waiting, three waiting, one per reply', async () => {
    await setAboutYou('My name is Omar.\nMy code for the gate. I live in Riyadh.\nI eat fish.');
    const chat = await newChat();
    const results: string[] = [];
    const run = async (args: Record<string, unknown>) => {
      ai.script.push(suggest(args), { text: 'Ok.' });
      const ended = await chat.say('Tell my assistants');
      results.push(toolResults().at(-1) ?? '');
      return cardOf(ended);
    };
    // A secret in the line, in the piece it replaces, and in the line that would result, though neither part has one.
    expect(await run({ content: 'My PIN is 4471.' })).toMatchObject({
      status: 'failed',
      summary: 'Not suggested: it looked like a password or a code.',
    });
    expect(await run({ content: 'I live in Jeddah.', replaces: 'Password: lavender' })).toMatchObject({
      status: 'failed',
    });
    const combined = await run({ content: 'Is 4471 still right?', replaces: 'I live in Riyadh.' });
    expect(combined).toMatchObject({
      status: 'failed',
      summary: 'Not suggested: it looked like a password or a code.',
    });
    expect(JSON.stringify(combined)).not.toContain('4471');
    // A secret is refused before the piece is checked.
    await run({ content: 'My PIN is 4471.', replaces: 'Riyadh' });
    // Not a whole sentence, then not there.
    await run({ content: 'I live in Jeddah.', replaces: 'Riyadh' });
    await run({ content: 'I live in Jeddah.', replaces: 'I live in Mecca.' });
    // Already there, spaces and case ignored: no card.
    expect(await run({ content: '  i EAT   fish. ' })).toMatchObject({
      status: 'done',
      summary: 'Already in About you',
    });
    expect(results.map((text) => JSON.parse(text))).toEqual([
      'Not suggested: it looks like a password or a code. Do not repeat it.',
      'Not suggested: it looks like a password or a code. Do not repeat it.',
      'Not suggested: it looks like a password or a code. Do not repeat it.',
      'Not suggested: it looks like a password or a code. Do not repeat it.',
      'Not suggested: replaces must be a whole sentence or a whole line of About you, copied exactly, that occurs once.',
      'Not suggested: replaces must be a whole sentence or a whole line of About you, copied exactly, that occurs once.',
      'This is already in About you; nothing was suggested.',
    ]);
    expect(await rows()).toEqual([]);

    // Dismissed before: refused, without telling the model to keep it elsewhere.
    const first = await run({ content: 'I am vegetarian.' });
    expect((await answer(first?.aboutYou?.id ?? '', 'dismiss')).status).toBe(200);
    expect(await run({ content: 'I AM vegetarian.' })).toMatchObject({ status: 'failed' });
    expect(JSON.parse(results.at(-1) ?? '')).toBe(
      'Not suggested: the person said no to this before. Do not suggest it again, and do not argue.',
    );
    expect(results.at(-1)).not.toContain('memory');
    // The same text waiting, then three waiting.
    await run({ content: 'I have two cats.' });
    expect(await run({ content: 'I have two  cats.' })).toMatchObject({ status: 'failed' });
    expect(JSON.parse(results.at(-1) ?? '')).toBe(
      'Not suggested: the same text already waits for the person’s answer on a card.',
    );
    await run({ content: 'I work as a pharmacist.' });
    await run({ content: 'I speak Arabic and English.' });
    expect(await run({ content: 'I live near the sea.' })).toMatchObject({ status: 'failed' });
    expect(JSON.parse(results.at(-1) ?? '')).toBe('Not suggested: 3 suggestions already wait for the person’s answer.');
    expect((await rows()).map((row) => row.status)).toEqual(['dismissed', 'waiting', 'waiting', 'waiting']);
  });

  it('gives one card per reply: a second call, in the same step or a later one, is refused', async () => {
    const chat = await newChat();
    ai.script.push(
      {
        calls: [
          { name: 'about_you_suggest', args: { content: 'I am vegetarian.' } },
          { name: 'about_you_suggest', args: { content: 'I live in Riyadh.' } },
        ],
      },
      suggest({ content: 'I have two children.' }),
      { text: 'Ok.' },
    );
    const ended = await chat.say('I am a vegetarian in Riyadh with two children');
    const calls = ended.tools.filter((call) => call.name === 'about_you_suggest');
    expect(calls.map((call) => call.status)).toEqual(['done', 'failed', 'failed']);
    expect(await rows()).toHaveLength(1);
  });

  it('recognizes a replayed call first: the same card, also when the limit is reached meanwhile', async () => {
    const chat = await newChat();
    ai.script.push(suggest({ content: 'I am vegetarian.' }), { text: 'Ok.' });
    const ended = await chat.say('I am vegetarian');
    const [row] = await rows();
    const { rows: found } = await yana.db.pool.query(
      'select user_id, workflow_id, call_id from about_you_suggestions where id = $1',
      [row.id],
    );
    const service = yana.app.get(AboutYouSuggestions);
    const context = {
      userId: found[0].user_id,
      assistantId: chat.assistantId,
      chatId: chat.chatId,
      replyId: ended.id,
      workflowId: found[0].workflow_id,
      callId: found[0].call_id,
    };
    // Already "in About you" now, which would end a new call without a card.
    await setAboutYou('I am vegetarian.');
    const again = await service.suggest(context, { content: 'I am vegetarian.' });
    expect(again).toMatchObject({ status: 'done', aboutYou: { id: row.id, content: 'I am vegetarian.' } });
    expect(await rows()).toHaveLength(1);
  });
});

describe('answering', () => {
  const card = async (args: Record<string, unknown>) => {
    const chat = await newChat();
    ai.script.push(suggest(args), { text: 'Ok.' });
    const ended = await chat.say('Something about me');
    const id = cardOf(ended)?.aboutYou?.id;
    if (!id) throw new Error('No card');
    return { chat, id, replyId: ended.id };
  };

  it('adds on a new line, returns and publishes the reply with the decision, and the model reads it later', async () => {
    await setAboutYou('My name is Omar.\n');
    const { chat, id, replyId } = await card({ content: 'I am vegetarian.' });
    const mine = await listen();
    const saras = await listen('sara@example.com');
    try {
      const added = await answer(id, 'add');
      expect(added.status).toBe(200);
      expect(added.json.message).toMatchObject({ id: replyId });
      expect(cardOf(added.json.message)?.aboutYou).toEqual({ id, content: 'I am vegetarian.', decision: 'added' });
      // To the person's own pages only.
      await vi.waitFor(() =>
        expect(mine.events).toContainEqual({
          type: 'message',
          chatId: chat.chatId,
          assistantId: chat.assistantId,
          message: added.json.message,
        }),
      );
      expect(saras.events).toEqual([]);
    } finally {
      mine.stop();
      saras.stop();
    }
    expect(await aboutYou()).toBe('My name is Omar.\nI am vegetarian.');
    expect(cardOf(await chat.reply(replyId))?.aboutYou?.decision).toBe('added');
    await chat.say('Thanks');
    expect(JSON.stringify(ai.requests.at(-1)?.messages)).toContain('The person added this to About you.');
    expect(JSON.stringify(ai.requests.at(-1)?.messages)).not.toContain(SUGGESTED);
    // A second answer.
    expect((await answer(id, 'dismiss')).status).toBe(409);
  });

  it('changes the sentence it replaces, in place', async () => {
    await setAboutYou('My name is Omar. I live in Riyadh. I have two children.');
    const { id } = await card({ content: 'I live in Jeddah.', replaces: 'I live in Riyadh.' });
    // The model is told the card's button is Change.
    expect(toolResults(ai.requests.at(-1))).toEqual([JSON.stringify(CHANGED)]);
    expect((await answer(id, 'add')).status).toBe(200);
    expect(await aboutYou()).toBe('My name is Omar. I live in Jeddah. I have two children.');
  });

  it('refuses a piece across two lines, which would take the sentence between with it', async () => {
    await setAboutYou('I live in Riyadh.\nI have two children.');
    const chat = await newChat();
    ai.script.push(suggest({ content: 'I live in Jeddah.', replaces: 'I live in Riyadh.\nI have two children.' }), {
      text: 'Ok.',
    });
    expect(cardOf(await chat.say('We moved to Jeddah'))).toMatchObject({ status: 'failed' });
    expect(await rows()).toEqual([]);
    expect(await aboutYou()).toBe('I live in Riyadh.\nI have two children.');
  });

  it('adds a sentence that only a longer sentence of About you contains, and never claims it was there', async () => {
    await setAboutYou('لا أعيش في الرياض.');
    const { id } = await card({ content: 'أعيش في الرياض.' });
    const added = await answer(id, 'add');
    expect(added.status).toBe(200);
    expect(await aboutYou()).toBe('لا أعيش في الرياض.\nأعيش في الرياض.');
  });

  it('refuses a line that makes a secret with the line before it, when suggested and when added', async () => {
    await setAboutYou('My name is Omar.\nDoor PIN:');
    const chat = await newChat();
    ai.script.push(suggest({ content: '4471' }), { text: 'Ok.' });
    expect(cardOf(await chat.say('4471'))).toMatchObject({
      status: 'failed',
      summary: 'Not suggested: it looked like a password or a code.',
    });
    expect(await rows()).toEqual([]);
    await setAboutYou('My name is Omar.');
    const { id } = await card({ content: '4471' });
    await setAboutYou('My name is Omar.\nDoor PIN:');
    expect((await answer(id, 'add')).status).toBe(409);
    expect(await aboutYou()).toBe('My name is Omar.\nDoor PIN:');
  });

  it('keeps every line when cards are added at once, and with a Settings save at the same time', async () => {
    const first = await card({ content: 'I am vegetarian.' });
    const second = await card({ content: 'I have two cats.' });
    const third = await card({ content: 'I work as a pharmacist.' });
    const answers = await Promise.all([answer(first.id, 'add'), answer(second.id, 'add')]);
    expect(answers.map((each) => each.status)).toEqual([200, 200]);
    expect((await aboutYou()).split('\n').sort()).toEqual(['I am vegetarian.', 'I have two cats.']);
    // A save from the text before the third card is added: it is refused, or it goes first and the line follows.
    const before = await aboutYou();
    const [save, add] = await Promise.all([
      admin.put('/api/me/about-you', { aboutYou: 'Rewritten.', before }),
      answer(third.id, 'add'),
    ]);
    expect(add.status).toBe(200);
    const now = await aboutYou();
    expect(now).toContain('I work as a pharmacist.');
    expect(save.status === 409 || now === 'Rewritten.\nI work as a pharmacist.').toBe(true);
  });

  it('refuses Add when the sentence was edited away or About you would be too long, and Dismiss still works', async () => {
    await setAboutYou('I live in Riyadh.');
    const change = await card({ content: 'I live in Jeddah.', replaces: 'I live in Riyadh.' });
    await setAboutYou('I live in Mecca.');
    const refused = await answer(change.id, 'add');
    expect(refused.status).toBe(409);
    expect(refused.json.message).toBe('About you has changed; the line to change is no longer there.');
    expect(await aboutYou()).toBe('I live in Mecca.');
    expect((await rows())[0].status).toBe('waiting');
    expect((await answer(change.id, 'dismiss')).status).toBe(200);

    await setAboutYou('');
    const long = await card({ content: 'I am vegetarian.' });
    const full = 'x'.repeat(7990);
    await setAboutYou(full);
    const tooLong = await answer(long.id, 'add');
    expect(tooLong.status).toBe(409);
    expect(tooLong.json.message).toContain('8,000 characters');
    expect(await aboutYou()).toBe(full);
  });

  it('counts an addition already there as added, even when About you is full', async () => {
    const { id } = await card({ content: 'I am vegetarian.' });
    const full = `I am  VEGETARIAN.\n${'x'.repeat(7982)}`;
    await setAboutYou(full);
    expect((await answer(id, 'add')).status).toBe(200);
    expect(await aboutYou()).toBe(full);
    expect((await rows())[0].status).toBe('added');
  });

  it('dismisses without saving', async () => {
    const { chat, id, replyId } = await card({ content: 'I am vegetarian.' });
    const dismissed = await answer(id, 'dismiss');
    expect(dismissed.status).toBe(200);
    expect(cardOf(dismissed.json.message)?.aboutYou?.decision).toBe('dismissed');
    expect(await aboutYou()).toBe('');
    await chat.say('Ok');
    expect(JSON.stringify(ai.requests.at(-1)?.messages)).toContain('The person did not add this.');
    expect(replyId).toBeTruthy();
  });

  it('answers only the person it belongs to (404), and takes only a decision', async () => {
    const { id } = await card({ content: 'I am vegetarian.' });
    expect((await answer(id, 'add', sara)).status).toBe(404);
    expect((await admin.post(`/api/about-you-suggestions/${id}`, { decision: 'add', content: 'Other' })).status).toBe(
      400,
    );
    expect((await admin.post(`/api/about-you-suggestions/${id}`, { decision: 'maybe' })).status).toBe(400);
    expect((await answer('00000000-0000-4000-8000-000000000000', 'add')).status).toBe(404);
    expect((await rows())[0].status).toBe('waiting');
  });

  it('refuses Add when the line it would make looks like a secret', async () => {
    await setAboutYou('I live in Riyadh.');
    // Neither the line nor the sentence it replaces looks like a code; beside the sentence before it, it does.
    const { id } = await card({ content: 'Is 4471 still right?', replaces: 'I live in Riyadh.' });
    await setAboutYou('My code for the gate. I live in Riyadh.');
    const refused = await answer(id, 'add');
    expect(refused.status).toBe(409);
    expect(await aboutYou()).toBe('My code for the gate. I live in Riyadh.');
  });

  it('keeps three waiting, also when the model suggests in several replies at once', async () => {
    const chat = await newChat();
    const replies: string[] = [];
    for (let at = 0; at < 6; at++) replies.push((await chat.say(`Message ${at}`)).id);
    const userId = await idOf('admin@example.com');
    const service = yana.app.get(AboutYouSuggestions);
    const outcomes = await Promise.all(
      replies.map((replyId, at) =>
        service.suggest(
          { userId, assistantId: chat.assistantId, chatId: chat.chatId, replyId, workflowId: 'w', callId: 'c' },
          { content: `I like colour number ${at}.` },
        ),
      ),
    );
    expect(outcomes.filter((each) => each.status === 'done')).toHaveLength(3);
    expect(await rows()).toHaveLength(3);
  });
});

describe('the line in the assistant’s memory', () => {
  const memoryIs = async (mode: 'off' | 'basic' | 'advanced') => {
    const model = { connectionId, model: 'test-model' };
    const embeddingModel = { connectionId, model: 'text-embedding-test' };
    const body = mode === 'advanced' ? { mode, memoryModel: model, embeddingModel } : { mode };
    expect((await admin.put('/api/settings/memory', body)).status).toBe(204);
  };
  afterEach(() => memoryIs('off'));
  const remembered = async (assistantId: string): Promise<string[]> => {
    const view = (await admin.get(`/api/assistants/${assistantId}/memory`)).json;
    return view.mode === 'basic'
      ? view.notes.split('\n').filter(Boolean)
      : view.facts.map((fact: { content: string }) => fact.content);
  };
  const remember = (content: string) => ({ calls: [{ name: 'remember', args: { content } }] });

  for (const mode of ['basic', 'advanced'] as const) {
    it(`is there while the card waits, and moves to About you on Add (${mode})`, async () => {
      await memoryIs(mode);
      const chat = await newChat();
      ai.script.push(remember('Likes tea'), suggest({ content: 'I am vegetarian.' }), { text: 'Ok.' });
      const ended = await chat.say('I am vegetarian, and I like tea');
      const card = cardOf(ended)?.aboutYou;
      expect(card).toMatchObject({ content: 'I am vegetarian.', kept: true });
      expect(toolResults().at(-1)).toContain('Saved in your memory, and suggested');
      expect(systemOf()).toContain('Call it instead of remember for that fact');
      expect((await remembered(chat.assistantId)).sort()).toEqual(['I am vegetarian.', 'Likes tea']);
      expect((await answer(card?.id ?? '', 'add')).status).toBe(200);
      expect(await aboutYou()).toBe('I am vegetarian.');
      expect(await remembered(chat.assistantId)).toEqual(['Likes tea']);
    });

    it(`stays after Dismiss, and when another card of the reply waits (${mode})`, async () => {
      await memoryIs(mode);
      const chat = await newChat();
      ai.script.push(suggest({ content: 'I am vegetarian.' }), suggest({ content: 'I live in Riyadh.' }), {
        text: 'Ok.',
      });
      const ended = await chat.say('I am vegetarian and live in Riyadh');
      expect(toolResults().at(-1)).toContain('one suggestion per reply. The line is saved in your memory');
      expect(ended.tools.at(-1)).toMatchObject({ status: 'done', summary: 'Saved to memory: I live in Riyadh.' });
      expect((await answer(cardOf(ended)?.aboutYou?.id ?? '', 'dismiss')).status).toBe(200);
      expect(await aboutYou()).toBe('');
      expect((await remembered(chat.assistantId)).sort()).toEqual(['I am vegetarian.', 'I live in Riyadh.']);
    });
  }

  it('learns the rest of the reply, told of the lines that are saved', async () => {
    await memoryIs('advanced');
    const chat = await newChat();
    const learns = ai.learns.length;
    ai.script.push(suggest({ content: 'I am vegetarian.' }), suggest({ content: 'I live in Riyadh.' }), {
      text: 'Ok.',
    });
    await chat.say('I am vegetarian and live in Riyadh');
    // The reply is saved as ended a moment before its learning starts.
    await expect.poll(() => ai.learns.length).toBeGreaterThan(learns);
    await yana.app.get(FactsService).settled(chat.assistantId);
    expect(ai.learns.length).toBe(learns + 1);
    expect(ai.learns.at(-1)).toContain(
      '"savedInThisReply":["Saved to memory: I am vegetarian.","Saved to memory: I live in Riyadh."]',
    );
  });

  it('learns only from what the person wrote when the reply waited for them to add a place', async () => {
    await memoryIs('advanced');
    const chat = await newChat();
    const learns = ai.learns.length;
    const wrote = 'ذكرني أشيك جوازي إذا رجعت البيت';
    ai.script.push({ calls: [{ name: 'place_offer', args: { name: 'البيت' } }] }, { text: 'Done.' });
    const sent = await admin.post(`/api/chats/${chat.chatId}/messages`, { text: wrote });
    const card = await chat.approval(sent.json.reply.id);
    expect(card.placeAsk).toEqual({ name: 'البيت' });
    expect((await admin.post('/api/places', { name: 'البيت', lat: 24.8, lng: 46.6 })).status).toBe(201);
    expect((await admin.post(`/api/approvals/${card.id}`, { decision: 'allow' })).status).toBe(204);
    const ended = await chat.ended(sent.json.reply.id);
    expect(ended.tools).toMatchObject([{ status: 'done', summary: 'Added the place “البيت”' }]);
    // The reply is saved as ended a moment before its learning starts.
    await expect.poll(() => ai.learns.length).toBeGreaterThan(learns);
    await yana.app.get(FactsService).settled(chat.assistantId);
    expect(ai.learns.length).toBe(learns + 1);
    const asked: { messages: { text: string }[] } = JSON.parse(ai.learns.at(-1) ?? '{}');
    expect(asked.messages.map((message) => message.text)).toEqual([wrote]);
  });

  it('shows the card as with memory off when the line could not be kept', async () => {
    await memoryIs('basic');
    const chat = await newChat();
    const keep = vi.spyOn(yana.app.get(MemoryService), 'keep').mockRejectedValueOnce(new Error('busy'));
    try {
      ai.script.push(suggest({ content: 'I am vegetarian.' }), { text: 'Ok.' });
      const card = cardOf(await chat.say('I am vegetarian'))?.aboutYou;
      expect(card).toMatchObject({ content: 'I am vegetarian.' });
      expect(card?.kept).toBeUndefined();
      expect(toolResults().at(-1)).toContain(SUGGESTED);
    } finally {
      keep.mockRestore();
    }
  });

  it('leaves the blank lines and the other notes of the person as they are', async () => {
    await memoryIs('basic');
    const chat = await newChat();
    const path = `/api/assistants/${chat.assistantId}/memory`;
    expect((await admin.put(path, { notes: 'Work\n\nLikes tea', before: '' })).status).toBe(204);
    ai.script.push(suggest({ content: 'I am vegetarian.' }), { text: 'Ok.' });
    await answer(cardOf(await chat.say('I am vegetarian'))?.aboutYou?.id ?? '', 'add');
    expect((await admin.get(path)).json.notes).toBe('Work\n\nLikes tea');
  });

  it('is nowhere with memory off', async () => {
    const chat = await newChat();
    ai.script.push(suggest({ content: 'I am vegetarian.' }), { text: 'Ok.' });
    expect(cardOf(await chat.say('I am vegetarian'))?.aboutYou?.kept).toBeUndefined();
    expect(systemOf()).not.toContain('instead of remember');
    const { rows: kept } = await yana.db.pool.query(
      'select content from memory_facts where assistant_id = $1 union select content from memory_notes where assistant_id = $1',
      [chat.assistantId],
    );
    expect(kept).toEqual([]);
  });
});

describe('the Settings save', () => {
  it('is refused (409) when About you changed since the text it started from, and saves otherwise', async () => {
    await setAboutYou('My name is Omar.');
    const stale = await admin.put('/api/me/about-you', { aboutYou: 'Omar, rewritten', before: 'Something older' });
    expect(stale.status).toBe(409);
    expect(stale.json.message).toContain('Nothing was saved');
    expect(await aboutYou()).toBe('My name is Omar.');
    const fresh = await admin.put('/api/me/about-you', { aboutYou: 'Omar, rewritten', before: 'My name is Omar.' });
    expect(fresh.status).toBeLessThan(300);
    expect(await aboutYou()).toBe('Omar, rewritten');
    // Without a starting text, as an older page sends it, the save goes through.
    expect((await admin.put('/api/me/about-you', { aboutYou: 'Plain' })).status).toBeLessThan(300);
    expect(await aboutYou()).toBe('Plain');
  });
});

describe('a reply that goes on', () => {
  it('keeps an answered card answered while its reply is still being written and when it ends', async () => {
    const chat = await newChat();
    ai.script.push(
      suggest({ content: 'I am vegetarian.' }),
      { calls: [{ name: 'practice_action', args: {} }] },
      {
        text: 'Done.',
      },
    );
    const sent = await admin.post(`/api/chats/${chat.chatId}/messages`, { text: 'I am vegetarian; try an approval' });
    const replyId: string = sent.json.reply.id;
    const approval = await chat.approval(replyId);
    const [row] = await rows();
    const pages = await listen();
    try {
      const added = await answer(row.id, 'add');
      expect(added.status).toBe(200);
      expect(added.json.message.status).toBe('streaming');
      expect(cardOf(added.json.message)?.aboutYou?.decision).toBe('added');
      // The reply writes its calls again (the checkpoint after the approval, and its end), and tells the pages.
      expect((await admin.post(`/api/approvals/${approval.id}`, { decision: 'allow' })).status).toBe(204);
      const ended = await chat.ended(replyId);
      expect(cardOf(ended)?.aboutYou?.decision).toBe('added');
      // The approval's own event can still come before the answer, with the card waiting: only what follows it counts.
      const sinceAdded = () => {
        const states = cardStates(pages.events, row.id);
        return states.slice(states.indexOf('added'));
      };
      // The reply's end comes last.
      const last = await vi.waitFor(() => {
        const event = pages.events.find(
          (each) => each.type === 'message' && each.message.id === replyId && each.message.status === 'complete',
        );
        if (event?.type !== 'message') throw new Error('No end yet');
        return event.message;
      });
      expect(cardOf(last)?.aboutYou?.decision).toBe('added');
      expect(sinceAdded().length).toBeGreaterThan(1);
      expect(new Set(sinceAdded())).toEqual(new Set(['added']));
    } finally {
      pages.stop();
    }
  });

  it('keeps the card on Try again and tells the model, so that it does not suggest again', async () => {
    const chat = await newChat();
    ai.script.push(suggest({ content: 'I am vegetarian.' }), { fail: 'The model server broke.' });
    const first = await chat.say('I am vegetarian');
    expect(first.status).toBe('failed');
    const id = cardOf(first)?.aboutYou?.id ?? '';
    expect(id).toBeTruthy();
    expect((await answer(id, 'add')).status).toBe(200);
    const pages = await listen();
    try {
      ai.script.push({ text: 'Again.' });
      const again = await admin.post(`/api/chats/${chat.chatId}/messages/${first.id}/retry`, {
        attempt: first.attempt,
      });
      expect(again.status).toBe(201);
      expect(cardOf(again.json.reply)?.aboutYou?.decision).toBe('added');
      const ended = await chat.ended(first.id, first.attempt + 1);
      expect(cardOf(ended)?.aboutYou).toMatchObject({ id, decision: 'added' });
      await vi.waitFor(() => expect(cardStates(pages.events, id).length).toBeGreaterThan(1));
      expect(new Set(cardStates(pages.events, id))).toEqual(new Set(['added']));
    } finally {
      pages.stop();
    }
    expect(String(ai.requests.at(-1)?.messages.at(-1)?.content)).toContain(
      'A card for About you from the earlier attempt stays in this reply ("I am vegetarian."): The person added this to About you. Do not suggest again in this reply.',
    );
    expect(await rows()).toHaveLength(1);
  });

  it('keeps the card on Keep going and on Stop', async () => {
    const current = (await admin.get('/api/settings/effort')).json;
    const levels = { ...current.levels, balanced: { ...current.levels.balanced, turns: 2 } };
    expect((await admin.put('/api/settings/effort', { ...current, levels })).status).toBe(204);
    try {
      const chat = await newChat();
      ai.script.push(suggest({ content: 'I am vegetarian.' }));
      const paused = await chat.say('Start the work');
      const replyId = paused.id;
      expect(paused).toMatchObject({ status: 'complete', continuable: true });
      const id = cardOf(paused)?.aboutYou?.id ?? '';
      expect(id).toBeTruthy();
      expect((await answer(id, 'add')).status).toBe(200);
      const pages = await listen();
      try {
        ai.script.push({ calls: [{ name: 'practice_action', args: {} }] });
        const going = await admin.post(`/api/chats/${chat.chatId}/messages/${replyId}/continue`, {
          attempt: paused.attempt,
        });
        expect(going.status).toBe(201);
        expect(cardOf(going.json.reply)?.aboutYou?.decision).toBe('added');
        // The steps it goes on from tell the model the person's answer.
        await chat.approval(replyId);
        expect(toolResults(ai.requests.at(-1))).toContain(JSON.stringify('The person added this to About you.'));
        expect(JSON.stringify(ai.requests.at(-1)?.messages)).not.toContain(SUGGESTED);
        const live = await chat.reply(replyId);
        expect(cardOf(live)?.aboutYou).toMatchObject({ id, decision: 'added' });
        const stopped = await admin.post(`/api/chats/${chat.chatId}/messages/${replyId}/stop`, {
          attempt: live?.attempt,
        });
        expect(stopped.status).toBeLessThan(300);
        expect(cardOf(stopped.json.message)?.aboutYou?.decision).toBe('added');
        const ended = await chat.ended(replyId, paused.attempt + 1);
        expect(ended.status).toBe('stopped');
        expect(cardOf(ended)).toMatchObject({ status: 'done', aboutYou: { id, decision: 'added' } });
        await vi.waitFor(() => expect(cardStates(pages.events, id).length).toBeGreaterThan(2));
        expect(new Set(cardStates(pages.events, id))).toEqual(new Set(['added']));
      } finally {
        pages.stop();
      }
    } finally {
      await admin.put('/api/settings/effort', current);
    }
  });
});

describe('the pages', () => {
  it('get every message and call with its card’s decision, in the order they were sent', async () => {
    const chat = await newChat();
    ai.script.push(suggest({ content: 'I am vegetarian.' }), { text: 'Ok.' });
    const reply = await chat.say('I am vegetarian');
    const call = cardOf(reply);
    const id = call?.aboutYou?.id ?? '';
    expect((await answer(id, 'add')).status).toBe(200);
    // As any part of Yana sends them (a reply's end, a recovery, learning): the call as saved, without the decision.
    const { decision: _, ...saved } = call?.aboutYou ?? { id };
    const bare = { ...reply, tools: [{ ...call, aboutYou: saved }] } as ChatMessage;
    // Its own instance: the server's may still be sending the end of the reply and the answer above.
    const events = new ChatEvents(yana.db.db, yana.app.get(AboutYouSuggestions));
    const pages = await listen('admin@example.com', events);
    try {
      const userId = await idOf('admin@example.com');
      events.publish(userId, { type: 'message', chatId: chat.chatId, assistantId: chat.assistantId, message: bare });
      events.publish(userId, {
        type: 'tool',
        chatId: chat.chatId,
        messageId: reply.id,
        attempt: 1,
        call: bare.tools[0] as ToolCall,
      });
      events.publish(userId, {
        type: 'read',
        chatId: chat.chatId,
        assistantId: chat.assistantId,
        read: { seq: 1 } as never,
      });
      await vi.waitFor(() => expect(pages.events).toHaveLength(3));
      expect(pages.events.map((event) => event.type)).toEqual(['message', 'tool', 'read']);
      expect(cardStates(pages.events, id)).toEqual(['added', 'added']);
    } finally {
      pages.stop();
    }
  });
});

describe('deletions', () => {
  it('a reset deletes the waiting cards of the replies it deletes, and keeps what was dismissed', async () => {
    const chat = await newChat();
    ai.script.push(suggest({ content: 'I am vegetarian.' }), { text: 'Ok.' });
    const dismissed = cardOf(await chat.say('I am vegetarian'))?.aboutYou?.id ?? '';
    expect((await answer(dismissed, 'dismiss')).status).toBe(200);
    ai.script.push(suggest({ content: 'I have two cats.' }), { text: 'Ok.' });
    await chat.say('I have two cats');
    await yana.db.pool.query(`update messages set created_at = now() - interval '2 days' where chat_id = $1`, [
      chat.chatId,
    ]);
    const path = `/api/chats/${chat.chatId}/reset-messages`;
    const preview = await admin.get(path);
    expect((await admin.post(path, { ...preview.json, confirm: true })).status).toBe(200);
    expect(await rows()).toMatchObject([{ id: dismissed, status: 'dismissed', reply_id: null }]);
    // The dismissal holds.
    ai.script.push(suggest({ content: 'I am vegetarian.' }), { text: 'Ok.' });
    expect(cardOf(await chat.say('I am vegetarian'))).toMatchObject({ status: 'failed' });
  });

  it('deleting the assistant deletes its waiting cards and keeps what was dismissed, without the assistant', async () => {
    // As after a restore from a backup, which makes the keys in another order: PostgreSQL follows this one late.
    await yana.db.pool.query(`alter table messages drop constraint messages_chat_id_chats_id_fk,
      add constraint messages_chat_id_chats_id_fk foreign key (chat_id) references chats on delete cascade`);
    const chat = await newChat('Leaving');
    ai.script.push(suggest({ content: 'I am vegetarian.' }), { text: 'Ok.' });
    const dismissed = cardOf(await chat.say('I am vegetarian'))?.aboutYou?.id ?? '';
    expect((await answer(dismissed, 'dismiss')).status).toBe(200);
    ai.script.push(suggest({ content: 'I have two cats.' }), { text: 'Ok.' });
    await chat.say('I have two cats');
    expect((await admin.request('DELETE', `/api/assistants/${chat.assistantId}`)).status).toBe(204);
    expect(await rows()).toMatchObject([{ id: dismissed, status: 'dismissed', assistant_id: null, chat_id: null }]);
  });
});

describe('deleting a space', () => {
  it('deletes its assistants’ waiting cards and keeps what was dismissed', async () => {
    const other = (await admin.post('/api/spaces', { name: 'Leaving', assistantName: 'Main' })).json.id as string;
    const assistant = await admin.post(`/api/spaces/${other}/assistants`, {
      name: 'Nora',
      personality: 'calm',
      kite: null,
      instructions: INSTRUCTIONS,
      about: '',
    });
    const chatId: string = (await admin.get(`/api/assistants/${assistant.json.id}/chat`)).json.chatId;
    const sayThere = async (text: string) => {
      const sent = await admin.post(`/api/chats/${chatId}/messages`, { text });
      return vi.waitFor(
        async () => {
          const message = (
            (await admin.get(`/api/assistants/${assistant.json.id}/chat`)).json.messages as ChatMessage[]
          ).find((each) => each.id === sent.json.reply.id);
          if (!message || message.status === 'streaming') throw new Error('Still streaming');
          return message;
        },
        { timeout: 15_000, interval: 50 },
      );
    };
    ai.script.push(suggest({ content: 'I am vegetarian.' }), { text: 'Ok.' });
    const dismissed = cardOf(await sayThere('I am vegetarian'))?.aboutYou?.id ?? '';
    expect((await answer(dismissed, 'dismiss')).status).toBe(200);
    ai.script.push(suggest({ content: 'I have two cats.' }), { text: 'Ok.' });
    await sayThere('I have two cats');
    expect(await rows()).toHaveLength(2);
    expect((await admin.request('DELETE', `/api/spaces/${other}`)).status).toBe(204);
    expect(await rows()).toMatchObject([{ id: dismissed, status: 'dismissed', assistant_id: null }]);
  });
});

// Last: it restarts the server.
describe('across a restart', () => {
  it('shows the same card once, when the reply is recovered', async () => {
    const chat = await newChat();
    ai.script.push(
      suggest({ content: 'I am vegetarian.' }),
      { calls: [{ name: 'practice_action', args: {} }] },
      {
        text: 'Done.',
      },
    );
    const sent = await admin.post(`/api/chats/${chat.chatId}/messages`, { text: 'I am vegetarian; try an approval' });
    const replyId: string = sent.json.reply.id;
    await chat.approval(replyId);
    const [row] = await rows();
    expect((await answer(row.id, 'add')).status).toBe(200);
    await yana.restart();
    const pages = await listen();
    try {
      const again = await chat.approval(replyId);
      expect(cardOf(await chat.reply(replyId))?.aboutYou?.decision).toBe('added');
      expect((await admin.post(`/api/approvals/${again.id}`, { decision: 'allow' })).status).toBe(204);
      const ended = await chat.ended(replyId);
      expect(cardOf(ended)?.aboutYou).toMatchObject({ id: row.id, decision: 'added' });
      await vi.waitFor(() => expect(cardStates(pages.events, row.id).length).toBeGreaterThan(0));
      expect(new Set(cardStates(pages.events, row.id))).toEqual(new Set(['added']));
    } finally {
      pages.stop();
    }
    expect(await rows()).toHaveLength(1);
  });
});
