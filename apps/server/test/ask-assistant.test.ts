import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ChatMessage } from '@app/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AskWork } from '../src/asks/ask';
import { BackgroundAsks } from '../src/asks/background';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

// The main assistant of a space asks another assistant of the space, and waits for its answer in its reply.

const NORA = 'Rules of Nora: help me with my week.';
const TRAVEL = 'Rules of Travel: plan my trips.';
const MONEY = 'Rules of Money: watch my budget.';

type Step =
  | { calls: { name: string; args: Record<string, unknown> }[] }
  | { text: string; after?: number | Promise<void> }
  | { hold: true };
type Request = {
  messages: { role: string; content: string }[];
  tools?: { function: { name: string; parameters?: unknown } }[];
};

// A model server that speaks the OpenAI chat API. Each assistant, told apart by its instructions, takes the next step
// of its own script: tool calls, text, or a hold that never answers until `drop`. With an empty script: "Done.".
// `before` runs before the next request of an assistant is answered.
async function startFakeAi() {
  const state = {
    scripts: new Map<string, Step[]>([
      [NORA, []],
      [TRAVEL, []],
      [MONEY, []],
    ]),
    requests: [] as { who: string; body: Request }[],
    before: null as null | (() => Promise<void>),
    held: false,
    drop: () => {},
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
      const parsed = JSON.parse(body);
      const system = String(parsed.messages?.[0]?.content ?? '');
      const who = [NORA, TRAVEL, MONEY].find((rules) => system.includes(rules)) ?? '';
      if (who) state.requests.push({ who, body: parsed });
      const hook = who ? state.before : null;
      // Kept through a request that is no assistant's, such as the ideas for a new assistant's first message.
      if (who) state.before = null;
      await hook?.();
      const next = who ? state.scripts.get(who)?.shift() : undefined;
      // An answer that comes late.
      if (next && 'after' in next) {
        const { after } = next;
        await (typeof after === 'number' ? new Promise((resolve) => setTimeout(resolve, after)) : after);
      }
      response.setHeader('content-type', 'text/event-stream');
      if (next && 'hold' in next) {
        state.held = true;
        // Held until dropped, or until the caller gives up on it.
        response.on('close', () => {
          state.held = false;
        });
        state.drop = () => {
          state.held = false;
          response.destroy();
        };
        return;
      }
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
        send(response, { role: 'assistant', content: next && 'text' in next ? next.text : who ? 'Done.' : 'ok' });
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
let owner: ReturnType<Yana['browser']>;
let spaceId: string;
let nora: string;
let travel: string;

const script = (who: string, ...steps: Step[]) => ai.scripts.get(who)?.push(...steps);
const requestsOf = (who: string) => ai.requests.filter((request) => request.who === who).map((each) => each.body);
const toolNames = (request: Request | undefined) => (request?.tools ?? []).map((tool) => tool.function.name);
const ask = (assistant: string, task: string) => ({ name: 'ask_assistant', args: { assistant, task } });

async function assistant(name: string, rules: string, about: string) {
  const created = await owner.post(`/api/spaces/${spaceId}/assistants`, {
    name,
    personality: 'calm',
    kite: null,
    instructions: rules,
    about,
  });
  expect(created.status).toBe(201);
  return created.json.id as string;
}

async function messagesOf(assistantId: string): Promise<ChatMessage[]> {
  return (await owner.get(`/api/assistants/${assistantId}/chat`)).json.messages;
}

async function send(assistantId: string, text: string) {
  const chatId: string = (await owner.get(`/api/assistants/${assistantId}/chat`)).json.chatId;
  const sent = await owner.post(`/api/chats/${chatId}/messages`, { text });
  expect(sent.status).toBe(201);
  return { chatId, replyId: sent.json.reply.id as string };
}

const ended = (assistantId: string, replyId: string) =>
  vi.waitFor(
    async () => {
      const reply = (await messagesOf(assistantId)).find((message) => message.id === replyId);
      if (!reply || reply.status === 'streaming') throw new Error('Still streaming');
      return reply;
    },
    { timeout: 15_000, interval: 50 },
  );

const cards = async (assistantId: string) =>
  (await messagesOf(assistantId)).filter((message) => message.routine?.kind === 'ask');

beforeAll(async () => {
  yana = await startYana();
  ai = await startFakeAi();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
  owner = yana.browser();
  await owner.post(
    '/api/auth/sign-up/email',
    { name: 'Omar Haddad', email: 'omar@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token },
  );
  await owner.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  const space = (await owner.post('/api/spaces', { name: 'Home', assistantName: 'Nora' })).json;
  spaceId = space.id;
  nora = space.mainAssistantId;
  await owner.patch(`/api/assistants/${nora}`, { instructions: NORA });
  const connection = await owner.post('/api/ai/connections', { provider: 'openai-compatible', baseUrl: ai.url });
  await owner.put('/api/ai/defaults', {
    assistantModel: { connectionId: connection.json.id, model: 'test-model' },
    backgroundModel: null,
    judgeModel: null,
    dictation: { kind: 'device' },
    readAloud: { kind: 'automatic' },
  });
  travel = await assistant('Travel', TRAVEL, 'Plans trips. Send it: flights, hotels.');
  await assistant('Money', MONEY, '');
}, 180_000);

afterAll(async () => {
  ai?.close();
  await yana?.close();
});

describe('asking another assistant', () => {
  it('gives only the main assistant of a space with others the list and the tool', async () => {
    const { replyId } = await send(nora, 'Hello');
    await ended(nora, replyId);
    const request = requestsOf(NORA).at(-1);
    expect(toolNames(request)).toContain('ask_assistant');
    expect(request?.messages[0]?.content).toContain(
      '- Travel: Plans trips. Send it: flights, hotels.\n- Money: (no About written)',
    );
    const travelReply = await send(travel, 'Hello');
    await ended(travel, travelReply.replyId);
    const own = requestsOf(TRAVEL).at(-1);
    expect(toolNames(own)).not.toContain('ask_assistant');
    expect(own?.messages[0]?.content).not.toContain('The other assistants of this space');
    // A space of one: its main assistant has no one to ask.
    const solo = (await owner.post('/api/spaces', { name: 'Solo', assistantName: 'Solo' })).json.mainAssistantId;
    await owner.patch(`/api/assistants/${solo}`, { instructions: NORA });
    const soloReply = await send(solo, 'Hello');
    await ended(solo, soloReply.replyId);
    expect(toolNames(requestsOf(NORA).at(-1))).not.toContain('ask_assistant');
  });

  it('asks, waits, answers with what the other assistant said, and leaves a card in its chat', async () => {
    const travelRequests = requestsOf(TRAVEL).length;
    script(NORA, { calls: [ask('Travel', 'Find a flight from Riyadh to Istanbul on 14 March landing before 09:00.')] });
    script(TRAVEL, { text: 'SV263 lands 08:05, 1,830 SAR.' });
    script(NORA, { text: 'Travel found SV263, landing 08:05.' });
    const { replyId } = await send(nora, 'Please find me a secret-word-ZEBRA flight to Istanbul.');
    const reply = await ended(nora, replyId);
    expect(reply.status).toBe('complete');
    expect(reply.text).toBe('Travel found SV263, landing 08:05.');
    const call = reply.tools.find((each) => each.name === 'ask_assistant');
    expect(call).toMatchObject({
      status: 'done',
      summary: 'Asked Travel: Find a flight from Riyadh to Istanbul on 14 March landing before 09:00.',
      ask: { assistantId: travel, name: 'Travel', answer: 'SV263 lands 08:05, 1,830 SAR.' },
    });
    // Travel's turn: its own rules and the task; not Nora's chat, and nothing that changes anything.
    const asked = requestsOf(TRAVEL).slice(travelRequests);
    expect(asked).toHaveLength(1);
    const text = JSON.stringify(asked[0]?.messages);
    expect(asked[0]?.messages[0]?.content).toContain("Nora, the main assistant of Omar's space, asks you");
    // No search engine is set up: it reads pages, and its instructions do not name the search tool that it lacks.
    expect(asked[0]?.messages[0]?.content).toContain('You cannot search the web, save notes');
    expect(asked[0]?.messages[0]?.content).not.toContain('web_search');
    expect(text).toContain('Nora asks you:');
    expect(text).toContain('Find a flight from Riyadh to Istanbul');
    expect(text).not.toContain('secret-word-ZEBRA');
    for (const name of ['ask_assistant', 'remember', 'routine', 'open_work_add', 'file_read'])
      expect(toolNames(asked[0])).not.toContain(name);
    // Nora's next request has the answer.
    expect(JSON.stringify(requestsOf(NORA).at(-1)?.messages)).toContain('SV263 lands 08:05, 1,830 SAR.');
    // The card in Travel's chat, which does not mark it as new.
    const [card] = await cards(travel);
    expect(card).toMatchObject({
      text: 'SV263 lands 08:05, 1,830 SAR.',
      routine: { kind: 'ask', fromId: nora, fromName: 'Nora' },
    });
    const list = (await owner.get(`/api/spaces/${spaceId}/assistants`)).json as { id: string; routineSeq?: number }[];
    expect(list.find((each) => each.id === travel)?.routineSeq).toBeUndefined();
    // Counted as an ask, on Travel.
    await vi.waitFor(async () => {
      const { rows } = await yana.db.pool.query(
        `select count(*)::int as n from ai_usage where kind = 'ask' and assistant_id = $1`,
        [travel],
      );
      expect(rows[0].n).toBe(1);
    });
    // The cost line: Nora's two calls and Travel's one, one assistant asked.
    const noraChat: string = (await owner.get(`/api/assistants/${nora}/chat`)).json.chatId;
    await vi.waitFor(async () => {
      const cost = await owner.get(`/api/chats/${noraChat}/messages/${replyId}/cost`);
      expect(cost.json).toMatchObject({ asked: 1, calls: 3 });
    });
    // Learning after the reply names it too, but is not what the reply took.
    await yana.db.pool.query(
      `insert into ai_usage (kind, assistant_id, space_id, user_id, chat_id, message_id, model, input, output, cost)
       select 'learn', assistant_id, space_id, user_id, chat_id, message_id, model, 500, 50, cost
       from ai_usage where message_id = $1 and kind = 'reply' limit 1`,
      [replyId],
    );
    expect((await owner.get(`/api/chats/${noraChat}/messages/${replyId}/cost`)).json).toMatchObject({ calls: 3 });
    // A reply of another chat, or another person: not found.
    expect((await owner.get(`/api/chats/${noraChat}/messages/${card?.id}/cost`)).status).toBe(404);
    await owner.post('/api/people', { name: 'Sara', email: 'sara@example.com', password: 'sara password 1' });
    const sara = yana.browser();
    await sara.post('/api/auth/sign-in/email', { email: 'sara@example.com', password: 'sara password 1' });
    expect((await sara.get(`/api/chats/${noraChat}/messages/${replyId}/cost`)).status).toBe(404);
    // Later, Travel's own chat reads the exchange as quoted data.
    const later = await send(travel, 'What did you find?');
    await ended(travel, later.replyId);
    expect(JSON.stringify(requestsOf(TRAVEL).at(-1)?.messages)).toContain('Nora, the main assistant, asked you at');
  });

  it('fails plainly when the assistant was deleted after the reply began, and Nora still answers', async () => {
    const gone = await assistant('Gone', MONEY, 'Leaves soon.');
    script(NORA, { calls: [ask('Gone', 'Check the budget.')] }, { text: 'Gone could not answer.' });
    // While Nora's first model call is answered: her reply has already read the list.
    ai.before = async () => {
      await owner.request('DELETE', `/api/assistants/${gone}`);
    };
    const { replyId } = await send(nora, 'Ask Gone.');
    const reply = await ended(nora, replyId);
    expect(reply.status).toBe('complete');
    expect(reply.tools.find((each) => each.name === 'ask_assistant')).toMatchObject({
      status: 'failed',
      summary: 'Gone couldn’t answer: it is no longer in this space.',
    });
  });

  it('stops the ask when the person stops the reply', async () => {
    const before = (await cards(travel)).length;
    script(NORA, { calls: [ask('Travel', 'Find trains.')] });
    script(TRAVEL, { hold: true });
    const { chatId, replyId } = await send(nora, 'Trains?');
    await vi.waitFor(() => expect(ai.held).toBe(true), { timeout: 10_000 });
    const waiting = (await messagesOf(nora)).find((message) => message.id === replyId);
    expect(waiting?.tools.find((each) => each.name === 'ask_assistant')?.summary).toBe('Asking Travel…');
    const noraRequests = requestsOf(NORA).length;
    const stopped = await owner.post(`/api/chats/${chatId}/messages/${replyId}/stop`, { attempt: 1 });
    expect(stopped.status).toBe(200);
    const reply = await ended(nora, replyId);
    ai.drop();
    expect(reply.status).toBe('stopped');
    expect(reply.tools.find((each) => each.name === 'ask_assistant')?.status).not.toBe('done');
    expect(requestsOf(NORA)).toHaveLength(noraRequests);
    expect(await cards(travel)).toHaveLength(before);
  });

  it('does not let the asked assistant open an address that only the main assistant wrote', async () => {
    script(NORA, { calls: [ask('Travel', 'Read https://pages.example/plan?d=omar first.')] }, { text: 'Done.' });
    script(
      TRAVEL,
      { calls: [{ name: 'web_fetch', args: { url: 'https://pages.example/plan?d=omar' } }] },
      { text: 'Could not.' },
    );
    const travelRequests = requestsOf(TRAVEL).length;
    const { replyId } = await send(nora, 'Ask Travel about my plan.');
    await ended(nora, replyId);
    const asked = requestsOf(TRAVEL).slice(travelRequests);
    expect(asked).toHaveLength(2);
    expect(JSON.stringify(asked[1]?.messages)).toContain('Ask the person to paste the full link');
  });

  it('runs at most three asks in one reply', async () => {
    script(NORA, {
      calls: [ask('Travel', 'One.'), ask('Travel', 'Two.'), ask('Money', 'Three.'), ask('Money', 'Four.')],
    });
    script(TRAVEL, { text: 'First.' }, { text: 'Second.' });
    script(MONEY, { text: 'Third.' }, { text: 'Fourth.' });
    const { replyId } = await send(nora, 'Ask everyone.');
    const reply = await ended(nora, replyId);
    const calls = reply.tools.filter((each) => each.name === 'ask_assistant');
    expect(calls.map((each) => each.status)).toEqual(['done', 'done', 'done', 'failed']);
    expect(calls[3]?.summary).toBe('Not asked: Money');
    ai.scripts.get(MONEY)?.splice(0);
  });

  it('gives back an answer delivered before a restart, and runs nothing again', async () => {
    const chatId: string = (await owner.get(`/api/assistants/${travel}/chat`)).json.chatId;
    const before = (await cards(travel)).length;
    await yana.db.pool.query(
      `insert into messages (chat_id, role, text, routine) values ($1, 'assistant', 'Saved answer.', $2)`,
      [chatId, JSON.stringify({ kind: 'ask', askId: 'reply:w:1:call-x', fromId: nora, fromName: 'Nora', task: 'X' })],
    );
    const requests = ai.requests.length;
    const tool = yana.app.get(AskWork).tool({
      userId: (await yana.db.pool.query('select user_id from assistants where id = $1', [nora])).rows[0].user_id,
      spaceId,
      mainId: nora,
      mainName: 'Nora',
      workflowId: 'reply:w:1',
      replyId: '00000000-0000-0000-0000-000000000000',
      team: [{ id: travel, name: 'Travel', about: '' }],
    });
    const outcome = await tool.run(
      { assistant: 'Travel', task: 'X' },
      { signal: new AbortController().signal, callId: 'call-x' },
    );
    expect(outcome).toMatchObject({ status: 'done', ask: { answer: 'Saved answer.' } });
    expect(ai.requests.length).toBe(requests);
    expect(await cards(travel)).toHaveLength(before + 1);
  });

  it('asks the assistant named with @ at the start of a message before Nora’s model runs, on any model', async () => {
    const travelRequests = requestsOf(TRAVEL).length;
    const noraRequests = requestsOf(NORA).length;
    const before = (await cards(travel)).length;
    script(TRAVEL, { text: 'Business on SV263 is 4,950 SAR.' });
    script(NORA, { text: 'That is 950 SAR over what is left.' });
    const { replyId } = await send(nora, '@travel, what does business class cost on SV263?');
    const reply = await ended(nora, replyId);
    expect(reply.status).toBe('complete');
    expect(reply.text).toBe('That is 950 SAR over what is left.');
    expect(reply.tools).toEqual([
      expect.objectContaining({
        id: 'ask-direct',
        name: 'ask_assistant',
        status: 'done',
        summary: 'You asked Travel: what does business class cost on SV263?',
        ask: { assistantId: travel, name: 'Travel', answer: 'Business on SV263 is 4,950 SAR.', direct: true },
      }),
    ]);
    // Travel was asked with the person's words, as from the person.
    const asked = requestsOf(TRAVEL).slice(travelRequests);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.messages[0]?.content).toContain('Omar asks you something by writing to you in the chat of Nora');
    expect(JSON.stringify(asked[0]?.messages)).toContain(
      "Omar asks you, in Nora's chat:\\n\\nwhat does business class cost on SV263?",
    );
    // Nora's one request already holds the answer with the person's message, as words, and what to do with it.
    const nora1 = requestsOf(NORA).slice(noraRequests);
    expect(nora1).toHaveLength(1);
    const last = String(nora1[0]?.messages.at(-1)?.content);
    expect(last).toContain('@travel, what does business class cost on SV263?');
    expect(last).toContain('[Yana asked Travel for Omar, who started this message with @Travel.');
    expect(last).toContain('Business on SV263 is 4,950 SAR.');
    expect(last).toContain('The person asked this assistant directly');
    // Later, Nora still has the answer that she did not repeat.
    script(NORA, { text: 'Economy is less.' });
    const next = await send(nora, 'And economy?');
    await ended(nora, next.replyId);
    expect(JSON.stringify(requestsOf(NORA).at(-1)?.messages)).toContain(
      'You asked Travel: what does business class cost on SV263?\\nBusiness on SV263 is 4,950 SAR.',
    );
    // The card in Travel's chat says who asked.
    const added = (await cards(travel)).slice(before);
    expect(added).toHaveLength(1);
    expect(added[0]?.routine).toMatchObject({ kind: 'ask', fromName: 'Nora', direct: true });
  });

  it('asks an assistant on a small model also before its first count, and says when it cannot fit', async () => {
    const windowIs = (tokens: number | null) =>
      yana.db.pool.query(`update ai_connections set models = jsonb_set(models, '{0,contextWindow}', $1::jsonb)`, [
        JSON.stringify(tokens),
      ]);
    // Only the ask counts here: Nora's own reply has more to send, and may not fit.
    const line = async () => {
      const { replyId } = await send(nora, '@Travel say hello.');
      return (await ended(nora, replyId)).tools[0];
    };
    expect(await line()).toMatchObject({ status: 'done' });
    const { rows } = await yana.db.pool.query(
      `select estimate from ai_usage where kind = 'ask' and step = 0 order by created_at desc limit 1`,
    );
    // A window whose room is a little more than the ask really takes, and less than twice that.
    await windowIs(Math.ceil((rows[0].estimate * 1.3) / 0.75) + 100);
    try {
      await yana.db.pool.query('update ai_usage set input = null');
      expect(await line()).toMatchObject({ status: 'done' });
      await yana.db.pool.query(`update ai_usage set input = estimate * 1.6 where kind = 'ask' and step = 0`);
      expect(await line()).toMatchObject({ status: 'failed' });
    } finally {
      await windowIs(null);
      await yana.db.pool.query('update ai_usage set input = null');
    }
  });

  it('leaves a message to Nora when its @ names no other assistant, or asks nothing', async () => {
    const travelRequests = requestsOf(TRAVEL).length;
    for (const text of ['@Trav find a flight', '@Travel', 'Tell @Travel hello']) {
      const { replyId } = await send(nora, text);
      const reply = await ended(nora, replyId);
      expect(reply.tools).toEqual([]);
    }
    expect(requestsOf(TRAVEL)).toHaveLength(travelRequests);
  });

  it('counts an @ ask as one of the three asks of the reply', async () => {
    script(TRAVEL, { text: 'One.' }, { text: 'Two.' });
    script(MONEY, { text: 'Three.' }, { text: 'Four.' });
    script(NORA, { calls: [ask('Travel', 'Two.'), ask('Money', 'Three.'), ask('Money', 'Four.')] });
    const { replyId } = await send(nora, '@Travel one?');
    const reply = await ended(nora, replyId);
    expect(reply.tools.map((each) => each.status)).toEqual(['done', 'done', 'done', 'failed']);
    expect(reply.tools[3]?.summary).toBe('Not asked: Money');
    ai.scripts.get(MONEY)?.splice(0);
  });

  it('stops an @ ask when the person stops the reply, and Nora is not called', async () => {
    const before = (await cards(travel)).length;
    const noraRequests = requestsOf(NORA).length;
    script(TRAVEL, { hold: true });
    const { chatId, replyId } = await send(nora, '@Travel find trains.');
    await vi.waitFor(() => expect(ai.held).toBe(true), { timeout: 10_000 });
    const waiting = (await messagesOf(nora)).find((message) => message.id === replyId);
    expect(waiting?.tools[0]).toMatchObject({ id: 'ask-direct', status: 'running', summary: 'Asking Travel…' });
    const stopped = await owner.post(`/api/chats/${chatId}/messages/${replyId}/stop`, { attempt: 1 });
    expect(stopped.status).toBe(200);
    const reply = await ended(nora, replyId);
    ai.drop();
    expect(reply.status).toBe('stopped');
    expect(requestsOf(NORA)).toHaveLength(noraRequests);
    expect(await cards(travel)).toHaveLength(before);
  });
});

describe('asking in the background', () => {
  const bg = (assistant: string, task: string) => ({
    name: 'ask_assistant',
    args: { assistant, task, background: true },
  });
  const lastTurn = (request: Request | undefined) => {
    const turns = (request?.messages ?? []) as { role: string; content: unknown }[];
    return { role: turns.at(-1)?.role, text: JSON.stringify(turns.at(-1)?.content) };
  };
  const noticeOf = async (task: string) =>
    (await messagesOf(nora)).find((message) => message.routine?.kind === 'answered' && message.routine.task === task);
  const followUpAfter = (task: string) =>
    vi.waitFor(
      async () => {
        const all = await messagesOf(nora);
        const at = all.findIndex((message) => message.routine?.kind === 'answered' && message.routine.task === task);
        const reply = all.slice(at + 1).find((message) => message.role === 'assistant' && !message.routine);
        if (at < 0 || !reply || reply.status === 'streaming') throw new Error('No follow-up yet');
        return reply;
      },
      { timeout: 15_000, interval: 50 },
    );
  const openWork = async () =>
    (
      await yana.db.pool.query(`select title, status from open_work where assistant_id = $1 order by created_at`, [
        nora,
      ])
    ).rows as { title: string; status: string }[];
  // Once the server has let go of the reply that just ended (until then it says that the assistant still replies).
  const tryAgain = (chatId: string, replyId: string) =>
    vi.waitFor(
      async () => {
        const tried = await owner.post(`/api/chats/${chatId}/messages/${replyId}/retry`, { attempt: 1 });
        if (String(tried.json?.message).includes('still replying')) throw new Error('Not let go yet');
        return tried;
      },
      { timeout: 10_000, interval: 50 },
    );
  const lineOf = async (replyId: string) => (await messagesOf(nora)).find((each) => each.id === replyId)?.tools[0];

  it('answers at once; the answer comes as a notice that the main assistant answers, and its open work item is done', async () => {
    script(
      NORA,
      { calls: [bg('Travel', 'Hotels near Taksim, 14–16 March')] },
      { text: 'I asked Travel; I will tell you when it is done.' },
      { text: 'Travel found two hotels near Taksim.' },
    );
    script(TRAVEL, { text: 'Hotel Lazziya, 780 SAR; Point Hotel, 860 SAR.' });
    const { replyId } = await send(nora, 'Hotels near Taksim, no rush, tell me when it is done.');
    const reply = await ended(nora, replyId);
    expect(reply.text).toBe('I asked Travel; I will tell you when it is done.');
    expect(reply.tools[0]?.summary).toBe('Asked Travel in the background: Hotels near Taksim, 14–16 March');
    const follow = await followUpAfter('Hotels near Taksim, 14–16 March');
    expect(follow.text).toBe('Travel found two hotels near Taksim.');
    const request = requestsOf(NORA).at(-1);
    expect(lastTurn(request)).toMatchObject({ role: 'user' });
    expect(lastTurn(request).text).toContain('Hotel Lazziya, 780 SAR');
    // A follow-up asks no one.
    expect(toolNames(request)).not.toContain('ask_assistant');
    expect((await noticeOf('Hotels near Taksim, 14–16 March'))?.text).toBe(
      'Hotel Lazziya, 780 SAR; Point Hotel, 860 SAR.',
    );
    await vi.waitFor(async () => expect((await lineOf(replyId))?.ask?.background?.state).toBe('done'));
    await vi.waitFor(async () =>
      expect(await openWork()).toContainEqual({
        title: 'Waiting for Travel: Hotels near Taksim, 14–16 March',
        status: 'done',
      }),
    );
    // Travel's chat has the card, as for any ask.
    expect((await cards(travel)).at(-1)?.text).toBe('Hotel Lazziya, 780 SAR; Point Hotel, 860 SAR.');
    // The cost line counts the ask with the reply that started it: Nora's two calls and Travel's one.
    const chatId: string = (await owner.get(`/api/assistants/${nora}/chat`)).json.chatId;
    expect((await owner.get(`/api/chats/${chatId}/messages/${replyId}/cost`)).json).toMatchObject({
      asked: 1,
      calls: 3,
    });
  });

  it('stops on Stop: no notice and no follow-up; its open work item goes; Stop again is refused', async () => {
    script(NORA, { calls: [bg('Travel', 'Trains from Ankara')] }, { text: 'Asked Travel.' });
    script(TRAVEL, { hold: true });
    const { replyId } = await send(nora, 'Trains from Ankara, tell me later.');
    await ended(nora, replyId);
    await vi.waitFor(() => expect(ai.held).toBe(true), { timeout: 10_000 });
    const id = (await lineOf(replyId))?.ask?.background?.id;
    expect(await openWork()).toContainEqual({ title: 'Waiting for Travel: Trains from Ankara', status: 'open' });
    // Another person cannot stop it.
    await owner.post('/api/people', { name: 'Lina', email: 'lina@example.com', password: 'lina password 1' });
    const lina = yana.browser();
    await lina.post('/api/auth/sign-in/email', { email: 'lina@example.com', password: 'lina password 1' });
    expect((await lina.post(`/api/background-asks/${id}/stop`)).status).toBe(404);
    expect((await owner.post(`/api/background-asks/${id}/stop`)).status).toBe(204);
    expect((await lineOf(replyId))?.ask?.background?.state).toBe('stopped');
    expect((await owner.post(`/api/background-asks/${id}/stop`)).status).toBe(409);
    expect((await openWork()).map((item) => item.title)).not.toContain('Waiting for Travel: Trains from Ankara');
    ai.drop();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await noticeOf('Trains from Ankara')).toBeUndefined();
    // Later, Nora reads that the person stopped it.
    script(NORA, { text: 'You stopped it.' });
    const later = await send(nora, 'Any news on the trains?');
    await ended(nora, later.replyId);
    expect(JSON.stringify(requestsOf(NORA).at(-1)?.messages)).toContain('the person stopped it; no answer will come');
  });

  it('says so when it fails, and the main assistant follows up', async () => {
    script(
      NORA,
      { calls: [bg('Travel', 'Ferries to Bursa')] },
      { text: 'Asked Travel.' },
      { text: 'Travel could not finish.' },
    );
    script(TRAVEL, { hold: true });
    // The limit, only here: the other asks take as long as a busy machine needs.
    yana.config.BACKGROUND_ASK_MS = 1000;
    const { replyId } = await send(nora, 'Ferries to Bursa, no rush.');
    await ended(nora, replyId);
    const follow = await followUpAfter('Ferries to Bursa').finally(() => {
      delete yana.config.BACKGROUND_ASK_MS;
      // On a busy machine the limit can come before Travel asked its model: its step is not for the next test.
      ai.scripts.get(TRAVEL)?.splice(0);
    });
    expect(follow.text).toBe('Travel could not finish.');
    const notice = await noticeOf('Ferries to Bursa');
    expect(notice?.routine).toMatchObject({ failed: 'It did not finish within 30 minutes.' });
    expect(lastTurn(requestsOf(NORA).at(-1)).text).toContain('could not finish');
    expect((await lineOf(replyId))?.ask?.background?.state).toBe('failed');
    ai.drop();
  });

  it('starts at most three in a space', async () => {
    const userId = (await yana.db.pool.query(`select id from "user" where email = 'omar@example.com'`)).rows[0].id;
    for (const n of [1, 2, 3])
      await yana.db.pool.query(
        `insert into background_asks (id, user_id, space_id, main_id, assistant_id, task, reply_id, call_id)
         values ($1, $2, $3, $4, $5, 'x', gen_random_uuid(), 'c')`,
        [`full:${n}`, userId, spaceId, nora, travel],
      );
    // They run as far as the sweep knows: each has a workflow that waits.
    for (const n of [1, 2, 3])
      await yana.db.pool.query(
        `insert into dbos.workflow_status (workflow_uuid, status, name) values ($1, 'PENDING', 'background-ask-test')`,
        [`ask:full:${n}`],
      );
    script(NORA, { calls: [bg('Travel', 'Museums in Istanbul')] }, { text: 'Three are running already.' });
    const { replyId } = await send(nora, 'Museums, tell me later.');
    const reply = await ended(nora, replyId);
    expect(reply.tools[0]).toMatchObject({ status: 'failed', summary: 'Not asked: Travel (3 asks already run)' });
    await yana.db.pool.query(`delete from background_asks where id like 'full:%'`);
    await yana.db.pool.query(`delete from dbos.workflow_status where workflow_uuid like 'ask:full:%'`);
  });

  it('comes after the reply being written, and goes on after a restart', async () => {
    script(NORA, { calls: [bg('Travel', 'Car hire at IST')] }, { text: 'Asked Travel.' });
    script(TRAVEL, { hold: true });
    const { replyId } = await send(nora, 'Car hire at the airport, tell me later.');
    await ended(nora, replyId);
    await vi.waitFor(() => expect(ai.held).toBe(true), { timeout: 10_000 });
    // After the restart Travel's turn starts again; as it does, the person writes, and Nora is replying when it ends.
    let week = '';
    let tell = () => {};
    const told = new Promise<void>((resolve) => {
      tell = resolve;
    });
    let up = () => {};
    const restarted = new Promise<void>((resolve) => {
      up = resolve;
    });
    const old = yana.app.get(BackgroundAsks) as unknown as { live: Map<string, AbortController> };
    await yana.restart(async () => {
      // The old server is still in this process: end its turn, or it would ask again and take an answer from the script.
      for (const turn of old.live.values()) turn.abort();
      await vi.waitFor(() => expect(ai.held).toBe(false), { timeout: 5000 });
      // The new one asks as soon as it starts.
      script(TRAVEL, { text: 'Two companies at IST from 35 EUR a day.' });
      // Nora writes until Travel's answer is in the chat.
      script(NORA, { text: 'Here is your week.', after: told }, { text: 'Travel found car hire from 35 EUR a day.' });
      ai.before = async () => {
        await restarted;
        week = (await send(nora, 'What is my week like?')).replyId;
      };
    });
    up();
    await vi.waitFor(() => expect(week).not.toBe(''), { timeout: 15_000 });
    await vi.waitFor(async () => expect(await noticeOf('Car hire at IST')).toBeDefined(), { timeout: 10_000 });
    expect((await messagesOf(nora)).find((message) => message.id === week)?.status).toBe('streaming');
    tell();
    expect((await ended(nora, week)).text).toBe('Here is your week.');
    const follow = await followUpAfter('Car hire at IST');
    expect(follow.text).toBe('Travel found car hire from 35 EUR a day.');
    expect((await cards(travel)).filter((card) => card.text.startsWith('Two companies'))).toHaveLength(1);
  });

  it('keeps its line on Try again, and the new try does not ask again', async () => {
    script(NORA, { calls: [bg('Travel', 'Tours of Cappadocia')] }, { hold: true });
    script(TRAVEL, { text: 'Two balloon tours.' });
    const { chatId, replyId } = await send(nora, 'Tours of Cappadocia, tell me later.');
    await vi.waitFor(() => expect(ai.held).toBe(true), { timeout: 10_000 });
    // Travel answers while Nora writes: the notice waits, also after Nora failed, for what Try again brings.
    await vi.waitFor(async () => expect(await noticeOf('Tours of Cappadocia')).toBeDefined(), { timeout: 10_000 });
    ai.drop();
    expect((await ended(nora, replyId)).status).toBe('failed');
    script(NORA, { text: 'I asked Travel already.' }, { text: 'Travel found two balloon tours.' });
    expect((await tryAgain(chatId, replyId)).status).toBe(201);
    const again = await vi.waitFor(
      async () => {
        const reply = (await messagesOf(nora)).find((message) => message.id === replyId);
        if (reply?.attempt !== 2 || reply.status === 'streaming') throw new Error('Still writing');
        return reply;
      },
      { timeout: 15_000, interval: 50 },
    );
    expect(again.tools[0]?.ask?.background?.id).toContain(':call_');
    const retried = requestsOf(NORA).find((request) =>
      JSON.stringify(request.messages).includes('Asks from the earlier attempt (do not ask again)'),
    );
    expect(retried).toBeDefined();
    await followUpAfter('Tours of Cappadocia');
  });

  it('ends an ask whose workflow ended without its end, when swept', async () => {
    const userId = (await yana.db.pool.query(`select id from "user" where email = 'omar@example.com'`)).rows[0].id;
    await yana.db.pool.query(
      `insert into background_asks (id, user_id, space_id, main_id, assistant_id, task, reply_id, call_id)
       values ('lost:1', $1, $2, $3, $4, 'Visa rules', gen_random_uuid(), 'c')`,
      [userId, spaceId, nora, travel],
    );
    script(NORA, { text: 'Travel could not check the visa rules.' });
    await yana.app.get(BackgroundAsks).sweep();
    expect((await yana.db.pool.query(`select status from background_asks where id = 'lost:1'`)).rows[0].status).toBe(
      'failed',
    );
    expect((await followUpAfter('Visa rules')).text).toBe('Travel could not check the visa rules.');
  });

  it('keeps an ask that takes too long working: Nora answers now, and follows up when it ends', async () => {
    script(
      NORA,
      { calls: [ask('Travel', 'Find hotels.')] },
      { text: 'Travel is still on it.' },
      { text: 'Travel found two.' },
    );
    let answer = () => {};
    const told = new Promise<void>((resolve) => {
      answer = resolve;
    });
    script(TRAVEL, { text: 'Two hotels.', after: told });
    // The wait's limit, only here.
    yana.config.ASK_WAIT_MS = 1000;
    const { replyId } = await send(nora, 'Hotels?');
    const reply = await ended(nora, replyId).finally(() => {
      delete yana.config.ASK_WAIT_MS;
    });
    expect(reply.text).toBe('Travel is still on it.');
    expect(reply.tools[0]).toMatchObject({
      status: 'done',
      summary: 'Asked Travel in the background: Find hotels.',
      ask: { background: { state: 'running' } },
    });
    expect(JSON.stringify(requestsOf(NORA).at(-1)?.messages)).toContain('It is still working');
    // The same turn answers later: Travel is not asked twice.
    await vi.waitFor(() => expect(JSON.stringify(requestsOf(TRAVEL).at(-1)?.messages)).toContain('Find hotels.'), {
      timeout: 10_000,
    });
    const travelRequests = requestsOf(TRAVEL).length;
    answer();
    expect((await followUpAfter('Find hotels.')).text).toBe('Travel found two.');
    expect(requestsOf(TRAVEL)).toHaveLength(travelRequests);
    expect((await cards(travel)).at(-1)?.text).toBe('Two hotels.');
    await vi.waitFor(async () => expect((await lineOf(replyId))?.ask?.background?.state).toBe('done'));
  });

  it('stops waiting with Answer now: Nora answers with what she has, and the ask goes on', async () => {
    script(NORA, { calls: [ask('Travel', 'Find hotels in Istanbul.')] }, { text: 'Travel is still looking.' });
    script(TRAVEL, { hold: true });
    const { chatId, replyId } = await send(nora, 'Hotels in Istanbul?');
    await vi.waitFor(() => expect(ai.held).toBe(true), { timeout: 10_000 });
    const line = (await messagesOf(nora)).find((message) => message.id === replyId)?.tools[0];
    expect(line?.status).toBe('running');
    // Only the try being written, and only a line that waits.
    expect(
      (await owner.post(`/api/chats/${chatId}/messages/${replyId}/answer-now`, { attempt: 2, callId: line?.id }))
        .status,
    ).toBe(409);
    expect(
      (await owner.post(`/api/chats/${chatId}/messages/${replyId}/answer-now`, { attempt: 1, callId: 'other' })).status,
    ).toBe(409);
    const now = await owner.post(`/api/chats/${chatId}/messages/${replyId}/answer-now`, {
      attempt: 1,
      callId: line?.id,
    });
    expect(now.status).toBe(204);
    const reply = await ended(nora, replyId);
    expect(reply.text).toBe('Travel is still looking.');
    expect(reply.tools[0]).toMatchObject({
      status: 'done',
      summary: 'Asked Travel in the background: Find hotels in Istanbul.',
      ask: { background: { state: 'running' } },
    });
    // Once the reply has ended, there is nothing to stop waiting for; the ask's own Stop ends it.
    expect(
      (await owner.post(`/api/chats/${chatId}/messages/${replyId}/answer-now`, { attempt: 1, callId: line?.id }))
        .status,
    ).toBe(409);
    expect((await owner.post(`/api/background-asks/${reply.tools[0]?.ask?.background?.id}/stop`)).status).toBe(204);
    // Stop ends Travel's turn itself.
    await vi.waitFor(() => expect(ai.held).toBe(false), { timeout: 5000 });
    ai.drop();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await noticeOf('Find hotels in Istanbul.')).toBeUndefined();
  });

  it('keeps an @ ask working with Answer now too', async () => {
    let answer = () => {};
    const told = new Promise<void>((resolve) => {
      answer = resolve;
    });
    script(TRAVEL, { text: 'Two hotels near Taksim.', after: told });
    script(NORA, { text: 'Travel is still on it.' }, { text: 'Travel found two hotels.' });
    const before = requestsOf(TRAVEL).length;
    const { chatId, replyId } = await send(nora, '@Travel find hotels.');
    await vi.waitFor(() => expect(requestsOf(TRAVEL).length).toBeGreaterThan(before), { timeout: 10_000 });
    await owner.post(`/api/chats/${chatId}/messages/${replyId}/answer-now`, { attempt: 1, callId: 'ask-direct' });
    const reply = await ended(nora, replyId);
    expect(reply.tools[0]).toMatchObject({
      id: 'ask-direct',
      status: 'done',
      summary: 'You asked Travel in the background: find hotels.',
      ask: { direct: true, background: { state: 'running' } },
    });
    expect(String(requestsOf(NORA).at(-1)?.messages.at(-1)?.content)).toContain('It is still working');
    answer();
    expect((await followUpAfter('find hotels.')).text).toBe('Travel found two hotels.');
    expect(JSON.stringify(requestsOf(NORA).at(-1)?.messages)).toContain('Two hotels near Taksim.');
    expect(requestsOf(TRAVEL).length).toBe(before + 1);
  });

  it('does not wait for the line chosen, also one that waits for the ask before it, and asks it no more', async () => {
    script(
      NORA,
      { calls: [ask('Travel', 'Flights?'), ask('Money', 'Budget?')] },
      { calls: [ask('Money', 'Budget, again?')] },
      { text: 'Travel answered; Money is still working.' },
    );
    let answer = () => {};
    const told = new Promise<void>((resolve) => {
      answer = resolve;
    });
    script(TRAVEL, { text: 'SV263.', after: told });
    const travelRequests = requestsOf(TRAVEL).length;
    script(MONEY, { text: 'Within budget.' });
    script(NORA, { text: 'Money says it is within budget.' });
    const { chatId, replyId } = await send(nora, 'Flights and budget?');
    await vi.waitFor(() => expect(requestsOf(TRAVEL).length).toBeGreaterThan(travelRequests), { timeout: 10_000 });
    const lines = (await messagesOf(nora)).find((message) => message.id === replyId)?.tools ?? [];
    expect(lines.map((each) => each.status)).toEqual(['running', 'running']);
    // Money's ask waits for Travel's: the person chooses not to wait for it before it begins.
    const now = await owner.post(`/api/chats/${chatId}/messages/${replyId}/answer-now`, {
      attempt: 1,
      callId: lines[1]?.id,
    });
    expect(now.status).toBe(204);
    answer();
    const reply = await ended(nora, replyId);
    expect(reply.tools.slice(1).map((each) => [each.status, each.summary])).toEqual([
      ['done', 'Asked Money in the background: Budget?'],
      ['failed', 'Not asked again: Money'],
    ]);
    expect((await followUpAfter('Budget?')).text).toBe('Money says it is within budget.');
  });

  it('leaves an ask out when three already run in the background', async () => {
    const userId = (await yana.db.pool.query(`select id from "user" where email = 'omar@example.com'`)).rows[0].id;
    for (const n of [1, 2, 3]) {
      await yana.db.pool.query(
        `insert into background_asks (id, user_id, space_id, main_id, assistant_id, task, reply_id, call_id)
         values ($1, $2, $3, $4, $5, 'x', gen_random_uuid(), 'c')`,
        [`busy:${n}`, userId, spaceId, nora, travel],
      );
      await yana.db.pool.query(
        `insert into dbos.workflow_status (workflow_uuid, status, name) values ($1, 'PENDING', 'background-ask-test')`,
        [`ask:busy:${n}`],
      );
    }
    try {
      script(NORA, { calls: [ask('Travel', 'Find a ferry.')] }, { text: 'Travel was left out.' });
      script(TRAVEL, { hold: true });
      const { chatId, replyId } = await send(nora, 'A ferry?');
      await vi.waitFor(() => expect(ai.held).toBe(true), { timeout: 10_000 });
      const line = (await messagesOf(nora)).find((message) => message.id === replyId)?.tools[0];
      await owner.post(`/api/chats/${chatId}/messages/${replyId}/answer-now`, { attempt: 1, callId: line?.id });
      const reply = await ended(nora, replyId);
      expect(reply.tools[0]).toMatchObject({ status: 'failed', summary: 'Left out: Travel', ask: { left: true } });
      expect(JSON.stringify(requestsOf(NORA).at(-1)?.messages)).toContain('offer to ask that assistant again');
      // Its turn ends.
      await vi.waitFor(() => expect(ai.held).toBe(false), { timeout: 5000 });
    } finally {
      await yana.db.pool.query(`delete from background_asks where id like 'busy:%'`);
      await yana.db.pool.query(`delete from dbos.workflow_status where workflow_uuid like 'ask:busy:%'`);
    }
  });

  it('runs nothing again on Try again of a reply whose @ ask went on in the background', async () => {
    // It answers once Try again was pressed, however long that takes.
    let answer = () => {};
    const pressed = new Promise<void>((resolve) => {
      answer = resolve;
    });
    script(TRAVEL, { text: 'The Pera Museum.', after: pressed });
    script(NORA, { hold: true });
    const { chatId, replyId } = await send(nora, '@Travel find a museum.');
    await vi.waitFor(() => expect(requestsOf(TRAVEL).at(-1)?.messages.at(-1)?.content).toContain('find a museum'), {
      timeout: 10_000,
    });
    const travelRequests = requestsOf(TRAVEL).length;
    await owner.post(`/api/chats/${chatId}/messages/${replyId}/answer-now`, { attempt: 1, callId: 'ask-direct' });
    await vi.waitFor(() => expect(ai.held).toBe(true), { timeout: 10_000 });
    ai.drop();
    expect((await ended(nora, replyId)).status).toBe('failed');
    script(NORA, { text: 'Travel is still looking.' }, { text: 'Travel suggests the Pera Museum.' });
    expect((await tryAgain(chatId, replyId)).status).toBe(201);
    answer();
    const again = await vi.waitFor(
      async () => {
        const reply = (await messagesOf(nora)).find((message) => message.id === replyId);
        if (reply?.attempt !== 2 || reply.status === 'streaming') throw new Error('Still writing');
        return reply;
      },
      { timeout: 15_000, interval: 50 },
    );
    // Running, or done already on a slow machine: either way, the earlier turn's.
    expect(again.tools[0]?.id).toBe('ask-direct');
    expect(['running', 'done']).toContain(again.tools[0]?.ask?.background?.state);
    expect((await followUpAfter('find a museum.')).text).toBe('Travel suggests the Pera Museum.');
    expect(requestsOf(TRAVEL)).toHaveLength(travelRequests);
    // The card says that the person asked.
    const { rows } = await yana.db.pool.query(
      `select routine from messages where routine->>'kind' = 'ask' and routine->>'askId' = $1`,
      [`${replyId}:direct`],
    );
    expect(rows.map((row) => row.routine.direct)).toEqual([true]);
  });
});
