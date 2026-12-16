import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ChatEvent, ChatMessage } from '@app/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChatEvents } from '../src/chat/events';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

// A model server that speaks the OpenAI chat API: it streams the pieces of `reply`, records what it was sent, can
// stop after the first piece until `release` is called, can break off there, and can answer with an HTTP error.
function startFakeAi() {
  const state = {
    reply: ['Hel', 'lo ', 'there'],
    fail: 0,
    hold: false,
    // The answer ends after its first piece, as when a connection is cut.
    cut: false,
    requests: [] as { messages: { role: string; content: string }[] }[],
    release: () => {},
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
      response.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
      return;
    }
    let body = '';
    request.on('data', (part) => {
      body += part;
    });
    request.on('end', async () => {
      state.requests.push(JSON.parse(body));
      if (state.fail) {
        response.statusCode = state.fail;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ error: { message: 'It broke.' } }));
        return;
      }
      response.setHeader('content-type', 'text/event-stream');
      const [first = '', ...rest] = state.reply;
      send(response, { role: 'assistant', content: first });
      if (state.hold) await new Promise<void>((resolve) => (state.release = resolve));
      if (state.cut) {
        response.end();
        return;
      }
      for (const piece of rest) send(response, { content: piece });
      send(response, {}, 'stop');
      response.end('data: [DONE]\n\n');
    });
  });
  return new Promise<typeof state & { url: string; close(): void }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve(
        Object.assign(state, {
          url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
          close: () => {
            state.release();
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
const streams: { close(): void }[] = [];

// A page that listens to the person's events.
async function listen(person: ReturnType<Yana['browser']>) {
  const controller = new AbortController();
  const events: ChatEvent[] = [];
  const response = await fetch(`${yana.url}/api/events`, {
    headers: { cookie: person.cookie() },
    signal: controller.signal,
  });
  expect(response.status).toBe(200);
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  void (async () => {
    let buffer = '';
    for (;;) {
      const { value, done } = (await reader?.read()) ?? { value: undefined, done: true };
      if (done) return;
      buffer += value;
      for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
        const data = buffer
          .slice(0, end)
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .join('\n');
        buffer = buffer.slice(end + 2);
        if (data) events.push(JSON.parse(data));
      }
    }
  })().catch(() => {});
  const stream = {
    events,
    close: () => controller.abort(),
    // The first event that `find` accepts, waited for.
    async until<T>(find: (event: ChatEvent) => T | undefined | false): Promise<T> {
      for (let waited = 0; waited < 10_000; waited += 20) {
        for (const event of events) {
          const found = find(event);
          if (found) return found;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`No such event among ${JSON.stringify(events)}`);
    },
    // The reply as it ended.
    ended: (id: string, attempt = 1) =>
      stream.until(
        (event) =>
          event.type === 'message' &&
          event.message.id === id &&
          event.message.attempt === attempt &&
          event.message.status !== 'streaming' &&
          event.message,
      ),
  };
  streams.push(stream);
  return stream;
}

const ADMIN = { name: 'Ahmad Admin', email: 'admin@example.com', password: 'correct horse 1' };
const SARA = { name: 'Sara', email: 'sara@example.com', password: 'sara password 1' };

let admin: ReturnType<Yana['browser']>;
let sara: ReturnType<Yana['browser']>;
let assistantId: string;
let chatId: string;

beforeAll(async () => {
  yana = await startYana();
  ai = await startFakeAi();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
  admin = yana.browser();
  await admin.post('/api/auth/sign-up/email', ADMIN, { 'x-setup-token': token });
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  const space = (await admin.post('/api/spaces', { name: 'Work', assistantName: 'Main' })).json;
  const assistant = await admin.post(`/api/spaces/${space.id}/assistants`, {
    name: 'Kite',
    personality: 'calm',
    kite: null,
    instructions: 'Help me plan my week.',
    about: '',
  });
  assistantId = assistant.json.id;
  await admin.put('/api/me/about-you', { aboutYou: 'I live in Riyadh.' });
  await admin.put(`/api/spaces/${space.id}/about-you`, { aboutYou: 'I lead a team of six.' });
  chatId = (await admin.get(`/api/assistants/${assistantId}/chat`)).json.chatId;

  await admin.post('/api/people', SARA);
  sara = yana.browser();
  await sara.post('/api/auth/sign-in/email', { email: SARA.email, password: SARA.password });

  const connection = await admin.post('/api/ai/connections', { provider: 'openai-compatible', baseUrl: ai.url });
  expect(connection.status).toBe(201);
  const saved = await admin.put('/api/ai/defaults', {
    assistantModel: { connectionId: connection.json.id, model: 'test-model' },
    backgroundModel: null,
    judgeModel: null,
    dictation: { kind: 'device' },
    readAloud: { kind: 'automatic' },
  });
  expect(saved.status).toBe(204);
});

afterAll(async () => {
  for (const stream of streams) stream.close();
  ai?.close();
  await yana?.close();
});

const messagesOf = async (person = admin, id = assistantId): Promise<ChatMessage[]> =>
  (await person.get(`/api/assistants/${id}/chat`)).json.messages;

describe('chat', () => {
  it('needs a default model', async () => {
    const { rows } = await yana.db.pool.query('select ai_defaults from server_settings');
    await yana.db.pool.query("update server_settings set ai_defaults = '{}'");
    const before = await messagesOf();
    const sent = await admin.post(`/api/chats/${chatId}/messages`, { text: 'Hi' });
    expect(sent.status).toBe(400);
    expect(sent.json.message).toContain('No AI model is set up yet');
    expect(await messagesOf()).toEqual(before);
    await yana.db.pool.query('update server_settings set ai_defaults = $1', [rows[0].ai_defaults]);
  });

  it('streams the reply to the person’s pages and keeps the chat', async () => {
    const page = await listen(admin);
    expect((await admin.post(`/api/chats/${chatId}/messages`, { text: ' ' })).status).toBe(400);
    const sent = await admin.post(`/api/chats/${chatId}/messages`, { text: 'Hi' });
    expect(sent.status).toBe(201);
    expect(sent.json.message).toMatchObject({ role: 'user', text: 'Hi', status: 'complete' });
    expect(sent.json.reply).toMatchObject({ role: 'assistant', text: '', status: 'streaming', attempt: 1 });

    const ended = await page.ended(sent.json.reply.id);
    expect(ended).toMatchObject({ text: 'Hello there', status: 'complete', error: null });
    // The page was told both messages, then each piece with where it goes.
    const told = page.events.filter((event) => event.type !== 'ping');
    expect(told.slice(0, 2)).toMatchObject([
      { type: 'message', chatId, message: { id: sent.json.message.id } },
      { type: 'message', chatId, message: { id: sent.json.reply.id, status: 'streaming' } },
    ]);
    const pieces = told.filter((event) => event.type === 'delta');
    expect(pieces.map((piece) => [piece.offset, piece.text])).toEqual([
      [0, 'Hel'],
      [3, 'lo '],
      [6, 'there'],
    ]);
    expect(pieces.every((piece) => piece.messageId === sent.json.reply.id && piece.attempt === 1)).toBe(true);

    expect(await messagesOf()).toMatchObject([
      { role: 'user', text: 'Hi' },
      { role: 'assistant', text: 'Hello there', status: 'complete' },
    ]);

    // What the model was sent: the instructions, then the person's message under its time.
    const [system, first] = ai.requests.at(-1)?.messages ?? [];
    expect(system?.content).toContain('You are Kite. You are chatting with Ahmad.');
    expect(system?.content).toContain('Asia/Riyadh');
    expect(system?.content).toContain('Help me plan my week.');
    expect(system?.content).toContain('I live in Riyadh.');
    expect(system?.content).toContain('I lead a team of six.');
    expect(first).toEqual({
      role: 'user',
      content: expect.stringMatching(/^\[\w{3} \d{4}-\d\d-\d\d \d\d:\d\d\]\nHi$/),
    });

    // The next reply is given the conversation so far.
    const next = await admin.post(`/api/chats/${chatId}/messages`, { text: 'And then?' });
    await page.ended(next.json.reply.id);
    expect(ai.requests.at(-1)?.messages.map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'user',
    ]);
    expect(ai.requests.at(-1)?.messages[2]?.content).toBe('Hello there');
    page.close();
  });

  it('keeps each person’s chats to themselves, the admin included', async () => {
    // Sara cannot reach the admin's chat, whatever message she names.
    const reply = '00000000-0000-4000-8000-000000000000';
    expect((await sara.get(`/api/assistants/${assistantId}/chat`)).status).toBe(404);
    expect((await sara.post(`/api/chats/${chatId}/messages`, { text: 'Hi' })).status).toBe(404);
    expect((await sara.post(`/api/chats/${chatId}/messages/${reply}/stop`, { attempt: 1 })).status).toBe(404);
    expect((await sara.post(`/api/chats/${chatId}/messages/${reply}/retry`, { attempt: 1 })).status).toBe(404);
    expect((await yana.browser().get(`/api/assistants/${assistantId}/chat`)).status).toBe(401);
    expect((await fetch(`${yana.url}/api/events`)).status).toBe(401);
    const made = await yana.db.pool.query('select count(*)::int as n from chats');
    expect(made.rows[0].n).toBe(1);

    // The admin cannot reach Sara's, and hears nothing of it.
    const space = (await sara.post('/api/spaces', { name: 'Home', assistantName: 'Nora' })).json;
    const saras = (await sara.get(`/api/assistants/${space.mainAssistantId}/chat`)).json;
    expect((await admin.get(`/api/assistants/${space.mainAssistantId}/chat`)).status).toBe(404);
    expect((await admin.post(`/api/chats/${saras.chatId}/messages`, { text: 'Hi' })).status).toBe(404);
    const adminPage = await listen(admin);
    const saraPage = await listen(sara);
    const sent = await sara.post(`/api/chats/${saras.chatId}/messages`, { text: 'Hello' });
    await saraPage.ended(sent.json.reply.id);
    // Once the admin's page has heard a reply of the admin's own, anything of Sara's would have reached it too.
    const own = await admin.post(`/api/chats/${chatId}/messages`, { text: 'Mine' });
    await adminPage.ended(own.json.reply.id);
    const heard = (page: typeof adminPage) =>
      new Set(page.events.flatMap((event) => (event.type === 'ping' ? [] : [event.chatId])));
    expect([...heard(adminPage)]).toEqual([chatId]);
    expect([...heard(saraPage)]).toEqual([saras.chatId]);
    adminPage.close();
    saraPage.close();
  });

  it('stops a reply and keeps its text; a chat opened meanwhile has the text so far', async () => {
    const page = await listen(admin);
    ai.hold = true;
    const sent = await admin.post(`/api/chats/${chatId}/messages`, { text: 'A long one' });
    const reply = sent.json.reply.id;
    await page.until((event) => event.type === 'delta' && event.messageId === reply);
    // The row is behind the run, and the chat is given what the run has.
    expect((await messagesOf()).at(-1)).toMatchObject({ id: reply, status: 'streaming', text: 'Hel' });
    // One reply at a time.
    const second = await admin.post(`/api/chats/${chatId}/messages`, { text: 'Another' });
    expect(second.status).toBe(409);

    // A Stop that was meant for another try of the reply does nothing.
    expect((await admin.post(`/api/chats/${chatId}/messages/${reply}/stop`)).status).toBe(400);
    expect((await admin.post(`/api/chats/${chatId}/messages/${reply}/stop`, { attempt: 2 })).json).toEqual({
      message: null,
    });
    expect((await messagesOf()).at(-1)).toMatchObject({ id: reply, status: 'streaming' });

    const stopped = await admin.post(`/api/chats/${chatId}/messages/${reply}/stop`, { attempt: 1 });
    expect(stopped.status).toBe(200);
    expect(stopped.json.message).toMatchObject({ id: reply, status: 'stopped', text: 'Hel' });
    expect(await page.ended(reply)).toMatchObject({ status: 'stopped', text: 'Hel' });
    ai.hold = false;
    ai.release();
    // Stopping again, or stopping a reply that has ended, changes nothing.
    expect((await admin.post(`/api/chats/${chatId}/messages/${reply}/stop`, { attempt: 1 })).json).toEqual({
      message: null,
    });
    expect((await messagesOf()).at(-1)).toMatchObject({ status: 'stopped', text: 'Hel' });
    expect((await messagesOf()).map((message) => message.text)).not.toContain('Another');
    page.close();
  });

  it('shows why a reply failed and writes it again in the same message, once', async () => {
    const page = await listen(admin);
    ai.fail = 500;
    const first = await admin.post(`/api/chats/${chatId}/messages`, { text: 'Try that' });
    await page.ended(first.json.reply.id);
    const sent = await admin.post(`/api/chats/${chatId}/messages`, { text: 'Try this' });
    const reply = sent.json.reply.id;
    expect(await page.ended(reply)).toMatchObject({
      status: 'failed',
      text: '',
      error: 'The server returned an error (HTTP 500).',
    });
    // Only the newest message can be tried again, and only a reply.
    const retry = (id: string) => admin.post(`/api/chats/${chatId}/messages/${id}/retry`, { attempt: 1 });
    expect((await retry(first.json.reply.id)).status).toBe(409);
    expect((await retry(sent.json.message.id)).status).toBe(409);
    // Nor a try that the person did not see.
    expect((await admin.post(`/api/chats/${chatId}/messages/${reply}/retry`, { attempt: 2 })).status).toBe(409);

    ai.fail = 0;
    const tries = await Promise.all([
      admin.post(`/api/chats/${chatId}/messages/${reply}/retry`, { attempt: 1 }),
      admin.post(`/api/chats/${chatId}/messages/${reply}/retry`, { attempt: 1 }),
    ]);
    expect(tries.map((answer) => answer.status).sort()).toEqual([201, 409]);
    expect(tries.find((answer) => answer.status === 201)?.json.reply).toMatchObject({
      id: reply,
      status: 'streaming',
      attempt: 2,
      text: '',
      error: null,
    });
    expect(await page.ended(reply, 2)).toMatchObject({ status: 'complete', text: 'Hello there' });
    // The reply that failed is not part of what the model reads; the message it answers is.
    expect(ai.requests.at(-1)?.messages.at(-1)?.content).toMatch(/Try this$/);
    expect((await admin.post(`/api/chats/${chatId}/messages/${reply}/retry`, { attempt: 2 })).status).toBe(409);
    page.close();
  });

  it('keeps the text of a reply that broke off, as failed', async () => {
    const page = await listen(admin);
    ai.cut = true;
    const sent = await admin.post(`/api/chats/${chatId}/messages`, { text: 'Cut this' });
    const ended = await page.ended(sent.json.reply.id);
    ai.cut = false;
    page.close();
    // What came is kept, and the reply can be tried again.
    expect(ended).toMatchObject({ status: 'failed', text: 'Hel', error: 'The server failed unexpectedly.' });
  });

  it('ends a reply that was cut off when its chat is used again', async () => {
    // As after a crash: a row that says a reply is being written, and no run.
    await yana.db.pool.query(
      "insert into messages (chat_id, role, text, status) values ($1, 'user', 'Lost', 'complete'), ($1, 'assistant', 'Half', 'streaming')",
      [chatId],
    );
    expect((await messagesOf()).at(-1)).toMatchObject({
      status: 'failed',
      text: 'Half',
      error: 'Yana restarted while this reply was being written.',
    });
    // The chat goes on.
    const page = await listen(admin);
    const sent = await admin.post(`/api/chats/${chatId}/messages`, { text: 'Still there?' });
    expect(sent.status).toBe(201);
    await page.ended(sent.json.reply.id);
    page.close();
  });

  it('stops telling a page that went away', async () => {
    const page = await listen(sara);
    const listeners = Reflect.get(yana.app.get(ChatEvents), 'listeners') as Map<string, unknown>;
    expect(listeners.size).toBe(1);
    page.close();
    for (let waited = 0; listeners.size > 0 && waited < 5000; waited += 20)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(listeners.size).toBe(0);
  });
});
