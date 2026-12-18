import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AssistantView, ChatMessage, ToolCall } from '@app/contracts';
import { DBOS, DBOSClient } from '@dbos-inc/dbos-sdk';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ChatService } from '../src/chat/chat.service';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const INSTRUCTIONS = 'Help me try approvals.';
const WROTE_NOTE =
  'The person did not allow this. Do not try it again in this reply. The person wrote a new message instead; answer that message.';
const DENIED_NOTE =
  'The person did not allow this. Do not try it again in this reply. Say plainly that you did not do it, and ask what they want instead.';

// A model server that speaks the OpenAI chat API. A reply's requests (those with the assistant's instructions) take the
// next answer of `script`: tool calls, or text; when it is empty, "Done.". Every other request gets "ok".
async function startFakeAi() {
  const state = {
    // `ids`: the calls' ids, as a provider that gives the same id twice.
    script: [] as ({ calls: { name: string; args: Record<string, unknown> }[]; ids?: string[] } | { text: string })[],
    requests: [] as { messages: { role: string; content: string }[]; tools?: { function: { name: string } }[] }[],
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
    request.on('end', () => {
      const parsed = JSON.parse(body);
      response.setHeader('content-type', 'text/event-stream');
      const reply = String(parsed.messages?.[0]?.content ?? '').includes(INSTRUCTIONS);
      if (reply) state.requests.push(parsed);
      const next = reply ? state.script.shift() : undefined;
      if (next && 'calls' in next && parsed.tool_choice !== 'none') {
        send(response, {
          role: 'assistant',
          tool_calls: next.calls.map((call, index) => ({
            index,
            id: next.ids?.[index] ?? `call_${state.requests.length}_${index}`,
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

const PRACTICE = { name: 'practice_action', args: {} };

beforeAll(async () => {
  yana = await startYana({ APPROVAL_PRACTICE: 'on' });
  ai = await startFakeAi();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
  admin = yana.browser();
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Ahmad Admin', email: 'admin@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token },
  );
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  spaceId = (await admin.post('/api/spaces', { name: 'Work', assistantName: 'Main' })).json.id;
  await admin.post('/api/people', { name: 'Sara', email: 'sara@example.com', password: 'sara password 1' });
  sara = yana.browser();
  await sara.post('/api/auth/sign-in/email', { email: 'sara@example.com', password: 'sara password 1' });
  const connection = await admin.post('/api/ai/connections', { provider: 'openai-compatible', baseUrl: ai.url });
  await admin.put('/api/ai/defaults', {
    assistantModel: { connectionId: connection.json.id, model: 'test-model' },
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

// A new assistant, with its chat, so that each test has its own.
async function newChat(name = 'Nora', person = admin, space = spaceId) {
  const assistant = await person.post(`/api/spaces/${space}/assistants`, {
    name,
    personality: 'calm',
    kite: null,
    instructions: INSTRUCTIONS,
    about: '',
  });
  const chatId: string = (await person.get(`/api/assistants/${assistant.json.id}/chat`)).json.chatId;
  const messages = async (): Promise<ChatMessage[]> =>
    (await person.get(`/api/assistants/${assistant.json.id}/chat`)).json.messages;
  const reply = async (id: string) => (await messages()).find((message) => message.id === id);
  return {
    assistantId: assistant.json.id as string,
    chatId,
    messages,
    reply,
    // The assistant as the sidebar lists it.
    listed: async (): Promise<AssistantView> =>
      (await person.get(`/api/spaces/${space}/assistants`)).json.find(
        (item: AssistantView) => item.id === assistant.json.id,
      ),
    async say(text: string): Promise<string> {
      const sent = await person.post(`/api/chats/${chatId}/messages`, { text });
      expect(sent.status).toBe(201);
      return sent.json.reply?.id;
    },
    // The call of the reply that waits for approval, once its card is shown.
    async card(id: string, index = 0): Promise<ToolCall & { approval: NonNullable<ToolCall['approval']> }> {
      return vi.waitFor(
        async () => {
          const waiting = (await reply(id))?.tools.filter((call) => call.status === 'waiting') ?? [];
          const call = waiting[index];
          if (!call?.approval) throw new Error('No card yet');
          return call as ToolCall & { approval: NonNullable<ToolCall['approval']> };
        },
        { timeout: 15_000, interval: 50 },
      );
    },
    async ended(id: string): Promise<ChatMessage> {
      return vi.waitFor(
        async () => {
          const message = await reply(id);
          if (!message || message.status === 'streaming') throw new Error('Still streaming');
          return message;
        },
        { timeout: 15_000, interval: 50 },
      );
    },
  };
}

const answer = (id: string, decision: string, person = admin) => person.post(`/api/approvals/${id}`, { decision });
const rowOf = async (id: string) =>
  (await yana.db.pool.query('select state, how from approvals where id = $1', [id])).rows[0];
const workflowOf = async (messageId: string): Promise<string> =>
  (await yana.db.pool.query('select workflow_id from messages where id = $1', [messageId])).rows[0].workflow_id;
// The saved steps of the practice action's calls in a reply's workflow: one for each call that ran.
const practiceSteps = async (messageId: string, tool = 'practice_action') =>
  ((await DBOS.listWorkflowSteps(await workflowOf(messageId))) ?? []).filter((step) => step.name.startsWith(`${tool}.`))
    .length;
const WEB_FETCH = { name: 'web_fetch', args: { url: 'https://example.com/' } };
// The effort's tool calls in one step.
async function callsPerTurn(calls: number): Promise<() => Promise<void>> {
  const current = (await admin.get('/api/settings/effort')).json;
  const levels = { ...current.levels, balanced: { ...current.levels.balanced, callsPerTurn: calls } };
  expect((await admin.put('/api/settings/effort', { ...current, levels })).status).toBe(204);
  return async () => {
    await admin.put('/api/settings/effort', current);
  };
}
// What the model was told of the calls, in its latest request.
const toolResults = () =>
  (ai.requests.at(-1)?.messages ?? [])
    .filter((message) => message.role === 'tool')
    .map((message) => JSON.parse(message.content));

describe('approvals', () => {
  it('runs the practice action after Allow once, with Needs you while it waits', async () => {
    const chat = await newChat();
    ai.script.push({ calls: [PRACTICE] }, { text: 'I ran it.' });
    const id = await chat.say('Try an approval');
    const card = await chat.card(id);
    expect(card).toMatchObject({
      name: 'practice_action',
      approval: { action: 'run a practice action', detail: 'It does nothing. It is here to try approvals.' },
    });
    expect((await chat.listed()).newest).toMatchObject({ id, status: 'streaming', needsYou: true });
    expect(await practiceSteps(id)).toBe(0);

    expect((await answer(card.approval.id, 'allow')).status).toBe(204);
    const ended = await chat.ended(id);
    expect(ended.status).toBe('complete');
    expect(ended.text).toBe('I ran it.');
    expect(ended.tools).toEqual([
      expect.objectContaining({
        status: 'done',
        summary: 'Ran the practice action',
        approval: { ...card.approval, decision: 'allowed' },
      }),
    ]);
    expect(toolResults()).toEqual([{ done: true }]);
    expect(await practiceSteps(id)).toBe(1);
    expect(await rowOf(card.approval.id)).toEqual({ state: 'allowed', how: 'person' });
    expect((await chat.listed()).newest).not.toHaveProperty('needsYou');

    const again = await answer(card.approval.id, 'deny');
    expect(again.status).toBe(409);
    expect(again.json.message).toBe('This request was already answered.');
  });

  it('never runs a denied call, tells the model, and refuses the same tool for the rest of the reply', async () => {
    const chat = await newChat();
    ai.script.push({ calls: [PRACTICE] }, { calls: [PRACTICE] }, { text: 'I did not do it. What instead?' });
    const id = await chat.say('Try an approval');
    const card = await chat.card(id);
    expect((await answer(card.approval.id, 'deny')).status).toBe(204);
    const ended = await chat.ended(id);
    expect(ended.status).toBe('complete');
    expect(ended.tools.map((call) => [call.status, call.summary])).toEqual([
      ['failed', 'Not allowed: run a practice action'],
      ['failed', 'Not allowed: run a practice action'],
    ]);
    // A Deny is not a failure of the call: the card says how it was decided.
    expect(ended.tools[0]?.approval?.decision).toBe('denied');
    expect(toolResults()).toEqual([
      { denied: true, reason: 'The person chose Deny.', note: DENIED_NOTE },
      { denied: true, reason: 'The person did not allow this earlier in this reply.', note: DENIED_NOTE },
    ]);
    expect(await practiceSteps(id)).toBe(0);
    // The second call asked no one.
    const { rows } = await yana.db.pool.query('select count(*)::int as n from approvals where message_id = $1', [id]);
    expect(rows[0].n).toBe(1);
  });

  it('answers only the chat person, once, while the reply waits', async () => {
    const chat = await newChat();
    ai.script.push({ calls: [PRACTICE] });
    const id = await chat.say('Try an approval');
    const card = await chat.card(id);
    expect((await answer(card.approval.id, 'deny', sara)).status).toBe(404);
    expect((await answer(card.approval.id, 'maybe')).status).toBe(400);
    const answers = await Promise.all([answer(card.approval.id, 'allow'), answer(card.approval.id, 'deny')]);
    expect(answers.map((each) => each.status).sort()).toEqual([204, 409]);
    expect(answers.find((each) => each.status === 409)?.json.message).toBe('This request was already answered.');
    await chat.ended(id);
  });

  it('asks twice in one reply, one card after the other', async () => {
    const chat = await newChat();
    ai.script.push({ calls: [PRACTICE, PRACTICE] }, { text: 'One of two.' });
    const id = await chat.say('Try two approvals');
    // The calls of one step run one after another: the second asks once the first was answered.
    const first = await chat.card(id);
    expect((await chat.reply(id))?.tools.map((call) => call.status)).toEqual(['waiting', 'running']);
    expect((await answer(first.approval.id, 'allow')).status).toBe(204);
    const second = await vi.waitFor(
      async () => {
        const call = (await chat.reply(id))?.tools[1];
        if (call?.status !== 'waiting' || !call.approval) throw new Error('No second card yet');
        return call.approval;
      },
      { timeout: 15_000 },
    );
    expect(second.id).not.toBe(first.approval.id);
    expect((await answer(second.id, 'deny')).status).toBe(204);
    const ended = await chat.ended(id);
    expect(ended.tools.map((call) => call.status)).toEqual(['done', 'failed']);
    expect(await practiceSteps(id)).toBe(1);
  });

  it('ends the reply at Stop, without another model call or another call of the step', async () => {
    const chat = await newChat();
    ai.script.push({ calls: [PRACTICE, WEB_FETCH] });
    const id = await chat.say('Try an approval');
    const card = await chat.card(id);
    const before = ai.requests.length;
    const stopped = await admin.post(`/api/chats/${chat.chatId}/messages/${id}/stop`, { attempt: 1 });
    expect(stopped.status).toBe(200);
    const ended = await chat.ended(id);
    expect(ended.status).toBe('stopped');
    expect(ended.tools[0]).toMatchObject({
      status: 'failed',
      summary: 'Not allowed: the reply was stopped',
      approval: { decision: 'stopped' },
    });
    expect(await rowOf(card.approval.id)).toEqual({ state: 'denied', how: 'stop' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(ai.requests.length).toBe(before);
    expect(await practiceSteps(id)).toBe(0);
    expect(await practiceSteps(id, 'web_fetch')).toBe(0);
    expect((await chat.listed()).newest).not.toHaveProperty('needsYou');
    const late = await answer(card.approval.id, 'allow');
    expect(late.status).toBe(409);
  });

  it('counts a new message as Deny, and the reply answers it', async () => {
    const chat = await newChat();
    ai.script.push({ calls: [PRACTICE] }, { text: 'Fine, not that. Here is the weather.' });
    const id = await chat.say('Try an approval');
    const card = await chat.card(id);
    expect(await chat.say('Never mind, the weather?')).toBeUndefined();
    const ended = await chat.ended(id);
    expect(await rowOf(card.approval.id)).toEqual({ state: 'denied', how: 'message' });
    expect(ended.tools).toEqual([
      expect.objectContaining({
        status: 'failed',
        summary: 'Not allowed: you wrote instead of answering',
        approval: expect.objectContaining({ decision: 'replaced' }),
      }),
    ]);
    // The reply that goes on, with the message.
    const next = await vi.waitFor(
      async () => {
        const found = (await chat.messages()).find((message) => message.role === 'assistant' && message.id !== id);
        if (!found) throw new Error('No reply yet');
        return found;
      },
      { timeout: 15_000 },
    );
    expect((await chat.ended(next.id)).text).toBe('Fine, not that. Here is the weather.');
    const last = ai.requests.at(-1)?.messages ?? [];
    expect(JSON.stringify(last)).toContain('Never mind, the weather?');
    const told = last.filter((message) => message.role === 'tool').map((message) => JSON.parse(message.content));
    expect(told).toEqual([
      { denied: true, reason: 'The person wrote a new message instead of answering.', note: WROTE_NOTE },
    ]);
    expect(await practiceSteps(id)).toBe(0);
  });

  it('expires at its deadline, and the reply ends without another model call', async () => {
    const chat = await newChat();
    yana.config.APPROVAL_WAIT_MS = 1_500;
    try {
      ai.script.push({ calls: [PRACTICE, WEB_FETCH] });
      const id = await chat.say('Try an approval');
      const card = await chat.card(id);
      const before = ai.requests.length;
      const ended = await chat.ended(id);
      expect(ended.tools.map((call) => [call.status, call.summary, call.approval?.decision])).toEqual([
        ['failed', 'Not allowed: no answer within 7 days', 'expired'],
        // The rest of the step does not run once the reply ends.
        ['failed', 'Stopped before it finished.', undefined],
      ]);
      expect(await practiceSteps(id, 'web_fetch')).toBe(0);
      expect(await rowOf(card.approval.id)).toEqual({ state: 'expired', how: 'expired' });
      expect(ai.requests.length).toBe(before);
      expect((await answer(card.approval.id, 'allow')).status).toBe(409);
    } finally {
      delete yana.config.APPROVAL_WAIT_MS;
    }
  });

  it('closes the request when the assistant is deleted', async () => {
    const chat = await newChat('Gone');
    ai.script.push({ calls: [PRACTICE] });
    const id = await chat.say('Try an approval');
    const card = await chat.card(id);
    const workflowId = await workflowOf(id);
    expect((await admin.request('DELETE', `/api/assistants/${chat.assistantId}`)).status).toBe(204);
    expect((await yana.db.pool.query('select * from approvals where id = $1', [card.approval.id])).rows).toEqual([]);
    await vi.waitFor(async () => expect((await DBOS.getWorkflowStatus(workflowId))?.status).not.toBe('PENDING'), {
      timeout: 15_000,
    });
  });

  it('closes the request when the space or the account is deleted', async () => {
    const ended = async (workflowId: string) =>
      vi.waitFor(async () => expect((await DBOS.getWorkflowStatus(workflowId))?.status).not.toBe('PENDING'), {
        timeout: 15_000,
      });
    const space = (await admin.post('/api/spaces', { name: 'Temp', assistantName: 'Temp main' })).json.id;
    const inSpace = await newChat('In a space', admin, space);
    ai.script.push({ calls: [PRACTICE] });
    const first = await inSpace.say('Try an approval');
    await inSpace.card(first);
    const firstFlow = await workflowOf(first);
    expect((await admin.request('DELETE', `/api/spaces/${space}`)).status).toBe(204);
    await ended(firstFlow);

    await admin.post('/api/people', {
      name: 'Lina',
      email: 'lina@example.com',
      password: 'lina password 1',
    });
    const lina = yana.browser();
    await lina.post('/api/auth/sign-in/email', { email: 'lina@example.com', password: 'lina password 1' });
    const linaSpace = (await lina.post('/api/spaces', { name: 'Home', assistantName: 'Lina main' })).json.id;
    const ofLina = await newChat('Of Lina', lina, linaSpace);
    ai.script.push({ calls: [PRACTICE] });
    const second = await ofLina.say('Try an approval');
    await ofLina.card(second);
    const secondFlow = await workflowOf(second);
    const linaId = (await yana.db.pool.query('select id from "user" where email = \'lina@example.com\'')).rows[0].id;
    expect((await admin.request('DELETE', `/api/people/${linaId}`)).status).toBe(204);
    await ended(secondFlow);
  });

  it('answers with a new message only the request that waited as it was sent, in its transaction', async () => {
    const chat = await newChat();
    ai.script.push({ calls: [PRACTICE] }, { calls: [PRACTICE] });
    const id = await chat.say('Try an approval');
    const card = await chat.card(id);
    const note = await admin.upload(`/api/assistants/${chat.assistantId}/files`, 'note.txt', Buffer.from('Notes'));
    // Send waits after its transaction, as a slow server might.
    const files = (yana.app.get(ChatService) as unknown as { files: { refreshUnused: () => Promise<void> } }).files;
    let resume = () => {};
    const paused = new Promise<void>((resolve) => (resume = resolve));
    const original = files.refreshUnused.bind(files);
    const spy = vi.spyOn(files, 'refreshUnused').mockImplementationOnce(async (...args: unknown[]) => {
      await paused;
      return (original as (...each: unknown[]) => Promise<void>)(...args);
    });
    try {
      const sending = admin.post(`/api/chats/${chat.chatId}/messages`, {
        text: 'Read this instead',
        files: [note.json.id],
      });
      await vi.waitFor(async () => expect((await rowOf(card.approval.id))?.how).toBe('message'), { timeout: 10_000 });
      // The old request was answered with the message: allowing it now is too late.
      const late = await answer(card.approval.id, 'allow');
      expect(late.status).toBe(409);
      // The reply that answers the message asks again, and its request is its own.
      const next = await vi.waitFor(
        async () => {
          const found = (await chat.messages()).find((message) => message.role === 'assistant' && message.id !== id);
          if (!found) throw new Error('No reply yet');
          return found;
        },
        { timeout: 15_000 },
      );
      const again = await chat.card(next.id);
      resume();
      expect((await sending).status).toBe(201);
      expect(await rowOf(again.approval.id)).toEqual({ state: 'waiting', how: null });
      expect((await answer(again.approval.id, 'deny')).status).toBe(204);
      await chat.ended(next.id);
    } finally {
      resume();
      spy.mockRestore();
    }
  });

  it('opens no request for a reply that was stopped as it asked, and deletes an assistant with a stale request', async () => {
    const chat = await newChat('Stopped early');
    const service = yana.app.get(ChatService) as unknown as { openApproval: (...args: unknown[]) => Promise<unknown> };
    let resume = () => {};
    const paused = new Promise<void>((resolve) => (resume = resolve));
    let asking = false;
    const original = service.openApproval.bind(service);
    const spy = vi.spyOn(service, 'openApproval').mockImplementationOnce(async (...args: unknown[]) => {
      asking = true;
      await paused;
      return original(...args);
    });
    try {
      ai.script.push({ calls: [PRACTICE] });
      const id = await chat.say('Try an approval');
      await vi.waitFor(() => expect(asking).toBe(true), { timeout: 10_000 });
      expect((await admin.post(`/api/chats/${chat.chatId}/messages/${id}/stop`, { attempt: 1 })).status).toBe(200);
      resume();
      const workflowId = await workflowOf(id);
      await vi.waitFor(async () => expect((await DBOS.getWorkflowStatus(workflowId))?.status).not.toBe('PENDING'), {
        timeout: 15_000,
      });
      const { rows } = await yana.db.pool.query('select state from approvals where message_id = $1', [id]);
      expect(rows).toEqual([]);
      expect(await practiceSteps(id)).toBe(0);
      // A request left waiting by an older build, whose workflow was swept: the assistant is deleted all the same.
      await yana.db.pool.query(
        "insert into approvals (message_id, attempt, workflow_id, seq, call_id, tool, action, expires_at) values ($1, 1, 'reply:gone:1', 0, 'c', 'practice_action', 'run a practice action', now() + interval '1 day')",
        [id],
      );
      await DBOS.deleteWorkflows([workflowId]);
      expect((await admin.request('DELETE', `/api/assistants/${chat.assistantId}`)).status).toBe(204);
    } finally {
      resume();
      spy.mockRestore();
    }
  });

  it('keeps two calls that the provider gave the same id apart', async () => {
    const chat = await newChat();
    // In two model calls: within one, the AI SDK already tells them apart.
    ai.script.push(
      { calls: [PRACTICE], ids: ['call_0'] },
      { calls: [PRACTICE], ids: ['call_0'] },
      { text: 'One of two.' },
    );
    const id = await chat.say('Try two approvals');
    const first = await chat.card(id);
    expect(first.id).toBe('call_0');
    expect((await answer(first.approval.id, 'allow')).status).toBe(204);
    const second = await vi.waitFor(
      async () => {
        const call = (await chat.reply(id))?.tools.find((each) => each.status === 'waiting');
        if (!call?.approval) throw new Error('No second card yet');
        return call;
      },
      { timeout: 15_000 },
    );
    expect(second.id).toBe('call_0~2');
    expect((await answer(second.approval?.id ?? '', 'deny')).status).toBe(204);
    const ended = await chat.ended(id);
    expect(ended.tools.map((call) => [call.id, call.status, call.approval?.decision])).toEqual([
      ['call_0', 'done', 'allowed'],
      ['call_0~2', 'failed', 'denied'],
    ]);
  });

  it('offers no practice action while it is off', async () => {
    const chat = await newChat();
    yana.config.APPROVAL_PRACTICE = 'off';
    try {
      const id = await chat.say('Try an approval');
      await chat.ended(id);
      expect((ai.requests.at(-1)?.tools ?? []).map((tool) => tool.function.name)).not.toContain('practice_action');
    } finally {
      yana.config.APPROVAL_PRACTICE = 'on';
    }
  });
});

// Last: they restart the server.
describe('approvals across a restart', () => {
  it('waits again after a restart, with its card, and goes on when allowed', async () => {
    const chat = await newChat();
    ai.script.push({ calls: [PRACTICE] }, { text: 'Ran it after the restart.' });
    const id = await chat.say('Try an approval');
    const card = await chat.card(id);
    await yana.restart();
    const again = await chat.card(id);
    expect(again.approval).toEqual(card.approval);
    expect((await chat.listed()).newest).toMatchObject({ needsYou: true });
    expect((await answer(card.approval.id, 'allow')).status).toBe(204);
    const ended = await chat.ended(id);
    expect(ended).toMatchObject({ status: 'complete', text: 'Ran it after the restart.' });
    expect(ended.tools).toEqual([expect.objectContaining({ status: 'done', summary: 'Ran the practice action' })]);
    expect(await practiceSteps(id)).toBe(1);
  });

  it('keeps the calls counted and the answered cards after a restart', async () => {
    const restore = await callsPerTurn(2);
    try {
      const chat = await newChat();
      ai.script.push({ calls: [PRACTICE, PRACTICE, PRACTICE] }, { text: 'Two of three.' });
      const id = await chat.say('Try three approvals');
      const first = await chat.card(id);
      expect((await answer(first.approval.id, 'allow')).status).toBe(204);
      await vi.waitFor(
        async () =>
          expect((await chat.reply(id))?.tools.slice(0, 2).map((call) => call.status)).toEqual(['done', 'waiting']),
        { timeout: 15_000 },
      );
      await yana.restart();
      const second = await chat.card(id);
      // The first card, answered before the restart, is drawn again as it ended.
      expect((await chat.reply(id))?.tools[0]).toMatchObject({
        status: 'done',
        summary: 'Ran the practice action',
        approval: { ...first.approval, decision: 'allowed' },
      });
      expect((await answer(second.approval.id, 'allow')).status).toBe(204);
      const ended = await chat.ended(id);
      expect(ended.tools.map((call) => [call.status, call.summary])).toEqual([
        ['done', 'Ran the practice action'],
        ['done', 'Ran the practice action'],
        ['failed', 'Not run: too many calls at once'],
      ]);
      expect(await practiceSteps(id)).toBe(2);
    } finally {
      await restore();
    }
  });

  it('keeps an answer that came while the server was down', async () => {
    const chat = await newChat();
    ai.script.push({ calls: [PRACTICE] }, { text: 'Ran it.' });
    const id = await chat.say('Try an approval');
    const card = await chat.card(id);
    const workflowId = await workflowOf(id);
    await yana.restart(async () => {
      // As another server would answer it: the row and the wake-up in one transaction.
      const client = await DBOSClient.create({
        systemDatabaseUrl: yana.config.DATABASE_URL,
        systemDatabaseSchemaName: 'dbos',
        applicationName: 'yana',
      });
      const db = await yana.db.pool.connect();
      try {
        await db.query('begin');
        await db.query("update approvals set state = 'allowed', how = 'person', decided_at = now() where id = $1", [
          card.approval.id,
        ]);
        await client.sendInTransaction(db, workflowId, { answered: true }, `approval:${card.approval.id}`);
        await db.query('commit');
      } finally {
        db.release();
        await client.destroy();
      }
    });
    const ended = await chat.ended(id);
    expect(ended).toMatchObject({ status: 'complete', text: 'Ran it.' });
    expect(await practiceSteps(id)).toBe(1);
  });
});
