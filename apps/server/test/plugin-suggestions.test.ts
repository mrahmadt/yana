import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ChatMessage, ToolCall } from '@app/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginCatalogService } from '../src/plugins/catalog';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

type Request = { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };
type Step = { calls: { name: string; args: Record<string, unknown> }[] } | { text: string };

const INSTRUCTIONS = 'Sort my mail.';

// A model server that speaks the OpenAI chat API: a request for plugins or an About gets `draft`, a reply of an assistant
// the next step of `script`, any other one "ok".
async function startFakeAi() {
  const state = {
    draft: {} as Record<string, unknown>,
    drafts: [] as Request[],
    script: [] as Step[],
    replies: [] as Request[],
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
      const parsed = JSON.parse(body) as Request;
      const draft = String(parsed.messages[0]?.content ?? '').includes('Reply with one JSON object');
      if (draft) state.drafts.push(parsed);
      const text = draft ? JSON.stringify(state.draft) : 'ok';
      if (!body.includes('"stream":true')) {
        response.setHeader('content-type', 'application/json');
        response.end(
          JSON.stringify({
            id: 'chatcmpl-1',
            object: 'chat.completion',
            created: 0,
            model: 'test-model',
            choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
          }),
        );
        return;
      }
      response.setHeader('content-type', 'text/event-stream');
      const reply = !draft && Boolean(parsed.tools) && String(parsed.messages[0]?.content).includes(INSTRUCTIONS);
      if (reply) state.replies.push(parsed);
      const next = reply ? state.script.shift() : undefined;
      if (next && 'calls' in next) {
        send(response, {
          role: 'assistant',
          tool_calls: next.calls.map((call, index) => ({
            index,
            id: `call_${state.replies.length}_${index}`,
            type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          })),
        });
        send(response, {}, 'tool_calls');
      } else {
        send(response, { role: 'assistant', content: next?.text ?? text });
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

const entry = (id: string, name: string) => ({
  id,
  name,
  summary: `Work with ${name}.`,
  category: 'Work',
  publisher: 'Acme',
  tier: 'verified',
  homepage: 'https://acme.example',
  signIn: { kind: 'self' },
  server: { address: `https://${id}.example/mcp` },
});

let yana: Yana;
let ai: Awaited<ReturnType<typeof startFakeAi>>;
let admin: ReturnType<Yana['browser']>;
let sara: ReturnType<Yana['browser']>;
let spaceId: string;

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
  await admin.put('/api/ai/defaults', {
    assistantModel: { connectionId: connection.json.id, model: 'test-model' },
    backgroundModel: null,
    judgeModel: null,
    dictation: { kind: 'device' },
    readAloud: { kind: 'automatic' },
  });
  const catalog = yana.app.get(PluginCatalogService);
  await catalog.start((async () =>
    Response.json({
      format: 1,
      plugins: [entry('mail', 'Mail'), entry('notes', 'Notes'), entry('tasks', 'Tasks')],
    })) as unknown as typeof fetch);
  await catalog.refresh();
}, 180_000);

afterAll(async () => {
  ai?.close();
  await yana?.close();
});

beforeEach(() => {
  ai.drafts.length = 0;
  ai.script.length = 0;
  ai.draft = {
    about: 'Handles mail.',
    plugins: [
      { id: 'mail', reason: 'Sorts your inbox.' },
      { id: 'made-up', reason: 'Not a plugin.' },
      { id: 'mail', reason: 'Twice.' },
    ],
  };
});

const newAssistant = async (): Promise<string> =>
  (
    await admin.post(`/api/spaces/${spaceId}/assistants`, {
      name: 'Nora',
      personality: 'calm',
      kite: null,
      instructions: INSTRUCTIONS,
      about: '',
    })
  ).json.id;
const draft = (body: Record<string, unknown>, as = admin) =>
  as.post('/api/assistants/draft', { goal: 'Sort my mail.', ...body });
const listed = () => String(ai.drafts.at(-1)?.messages.at(-1)?.content ?? '').split('Plugins to choose from:')[1] ?? '';
const MAIL = { key: 'mail', name: 'Mail', reason: 'Sorts your inbox.' };

describe('plugins suggested for an assistant', () => {
  it('come with the About while it is made: only listed ones, each once, and only when asked for', async () => {
    const asked = await draft({ mode: 'about', suggest: true });
    expect(asked.json).toMatchObject({ about: 'Handles mail.', plugins: [MAIL] });
    expect(listed()).toContain('- mail: Mail. Work with Mail.');
    expect(ai.drafts).toHaveLength(1);
    const plain = await draft({ mode: 'about' });
    expect(plain.json).toMatchObject({ about: 'Handles mail.', plugins: [] });
    expect(listed()).toBe('');
  });

  it('come alone after a change, without those it has, those ignored for it, and none with Suggestions off', async () => {
    const id = await newAssistant();
    const other = await newAssistant();
    const alone = (assistantId: string) => draft({ mode: 'plugins', assistantId });
    expect((await alone(id)).json.plugins).toEqual([MAIL]);

    const ignore = (as: typeof admin, key = 'mail') =>
      as.post(`/api/assistants/${id}/plugin-suggestions/ignore`, { key });
    expect((await ignore(sara)).status).toBe(404);
    expect((await alone(id)).json.plugins).toEqual([MAIL]);
    expect((await ignore(admin)).status).toBe(204);
    expect((await ignore(admin)).status).toBe(204);
    expect((await alone(id)).json.plugins).toEqual([]);
    expect(listed()).not.toContain('- mail:');
    // For that assistant only.
    expect((await alone(other)).json.plugins).toEqual([MAIL]);

    // The person's own skill plugin comes first, by its own id, until the assistant has it.
    const own = await admin.post('/api/plugins', {
      name: 'Weekly report',
      skills: [{ name: 'weekly-report', description: 'Write my weekly report.', instructions: 'Write it.' }],
    });
    ai.draft = { plugins: [{ id: own.json.id, reason: 'Writes the report.' }] };
    expect((await alone(id)).json.plugins).toEqual([
      { key: own.json.id, name: 'Weekly report', reason: 'Writes the report.' },
    ]);
    expect(listed().trim().split('\n')[0]).toBe(`- ${own.json.id}: Weekly report (added). Write my weekly report.`);
    await admin.put(`/api/plugins/${own.json.id}/assistants/${id}`, {});
    expect((await alone(id)).json.plugins).toEqual([]);
    expect(listed()).not.toContain(own.json.id);

    // Off: no call at all.
    expect((await admin.get(`/api/assistants/${id}`)).json.suggestions).toBe(true);
    await admin.patch(`/api/assistants/${id}`, { suggestions: false });
    expect((await admin.get(`/api/assistants/${id}`)).json.suggestions).toBe(false);
    ai.drafts.length = 0;
    expect((await alone(id)).json.plugins).toEqual([]);
    expect(ai.drafts).toHaveLength(0);
    // Another person's assistant.
    expect((await draft({ mode: 'plugins', assistantId: id }, sara)).status).toBe(404);
  });
});

async function openChat(assistantId?: string) {
  const id = assistantId ?? (await newAssistant());
  const read = async () =>
    (await admin.get(`/api/assistants/${id}/chat`)).json as { chatId: string; messages: ChatMessage[] };
  const { chatId } = await read();
  const reply = async (replyId: string) => (await read()).messages.find((message) => message.id === replyId);
  const ended = (replyId: string) =>
    vi.waitFor(
      async () => {
        const message = await reply(replyId);
        if (!message || message.status === 'streaming') throw new Error('Still streaming');
        return message;
      },
      { timeout: 15_000, interval: 50 },
    );
  const send = async (text: string): Promise<string> =>
    (await admin.post(`/api/chats/${chatId}/messages`, { text })).json.reply.id;
  const states = async () => (await admin.get(`/api/assistants/${id}/plugin-suggestions`)).json;
  const messages = async () => (await read()).messages;
  return { id, chatId, messages, reply, ended, send, states, say: async (text: string) => ended(await send(text)) };
}
const suggest = (plugin: string, reason = 'Reads your inbox.') => ({
  name: 'plugin_suggest',
  args: { plugin, reason },
});
const cards = (message?: ChatMessage) =>
  (message?.tools ?? []).flatMap((call: ToolCall) => call.pluginSuggestion ?? []);
const tools = () => (ai.replies.at(-1)?.tools ?? []).map((tool) => tool.function.name);
const sent = () => JSON.stringify(ai.replies.at(-1)?.messages);
const answer = (id: string, decision: 'enable' | 'ignore', as = admin) =>
  as.post(`/api/assistants/plugin-suggestions/${id}`, { decision });

describe('a plugin suggested in a chat', () => {
  it('is one card for one listed plugin, which the person enables once the assistant has it', async () => {
    const chat = await openChat();
    const own: string = (
      await admin.post('/api/plugins', {
        name: 'Meeting notes',
        skills: [{ name: 'meeting-notes', description: 'Write meeting notes.', instructions: 'Write them.' }],
      })
    ).json.id;
    ai.script.push(
      { calls: [{ name: 'plugin_find', args: { need: 'read mail' } }] },
      { calls: [suggest('made-up'), suggest(own, ` ${'Long. '.repeat(60)}`), suggest('notes')] },
      { text: 'Mail would let me do that.' },
    );
    const ended = await chat.say('Read my mail');
    expect(sent()).toContain('- mail: Mail. Work with Mail.');
    expect(ended.tools.map((call) => call.status)).toEqual(['done', 'failed', 'done', 'failed']);
    const [card, ...more] = cards(ended);
    expect(more).toEqual([]);
    expect(card).toMatchObject({ key: own, name: 'Meeting notes' });
    expect(card?.reason).toHaveLength(160);
    const id = card?.id ?? '';
    expect(await chat.states()).toEqual({ [id]: 'waiting' });

    // Asked again while the card waits: no second card.
    ai.script.push({ calls: [suggest(own)] }, { text: 'It waits above.' });
    expect(cards(await chat.say('And now?'))).toEqual([]);
    expect(sent()).toContain('already waits in this chat');

    // Nobody else reads or answers it, and Enable does not hold before the assistant has the plugin.
    expect((await answer(id, 'enable', sara)).status).toBe(404);
    expect((await sara.get(`/api/assistants/${chat.id}/plugin-suggestions`)).status).toBe(404);
    expect((await answer(id, 'enable')).status).toBe(409);
    await admin.put(`/api/plugins/${own}/assistants/${chat.id}`, {});
    expect((await answer(id, 'enable')).status).toBe(204);
    expect(await chat.states()).toEqual({ [id]: 'enabled' });
    await chat.say('Use it');
    expect(sent()).toContain('The person enabled the plugin Meeting notes for you');
  });

  it('is not offered again after Ignore, and not at all with Suggestions off', async () => {
    const chat = await openChat();
    ai.script.push({ calls: [suggest('mail')] }, { text: 'See the card.' });
    const [card] = cards(await chat.say('Read my mail'));
    expect((await answer(card?.id ?? '', 'ignore')).status).toBe(204);
    ai.script.push({ calls: [{ name: 'plugin_find', args: { need: 'mail' } }] }, { calls: [suggest('mail')] });
    expect(cards(await chat.say('Read my mail again'))).toEqual([]);
    expect(sent()).toContain('The person chose Ignore for the plugin Mail');
    expect(sent()).not.toContain('- mail: Mail.');
    expect(tools()).toContain('plugin_suggest');
    expect(sent()).toContain('Plugins you do not have:');

    await admin.patch(`/api/assistants/${chat.id}`, { suggestions: false });
    await chat.say('Hello');
    expect(tools()).not.toContain('plugin_find');
    expect(tools()).not.toContain('plugin_suggest');
    expect(sent()).not.toContain('Plugins you do not have:');
  });

  it('comes with the report of a routine, once while it waits, and never waits itself', async () => {
    const chat = await openChat();
    const path = `/api/assistants/${chat.id}/routines`;
    const routine = (await admin.post(path, { kind: 'work', name: 'Mail digest', message: 'Sum up my mail.' })).json.id;
    const run = async (count: number) => {
      expect((await admin.post(`${path}/${routine}/runs`)).status).toBe(201);
      await vi.waitFor(
        async () => {
          const runs = (await admin.get(`${path}/${routine}/runs`)).json as { status: string }[];
          expect(runs.map((each) => each.status)).toEqual(Array(count).fill('complete'));
        },
        { timeout: 15_000, interval: 50 },
      );
      return (await chat.messages()).at(-1);
    };
    const suggesting = { calls: [suggest('mail', 'Sums up your mail.')] };
    ai.script.push({ calls: [{ name: 'plugin_find', args: { need: 'mail' } }] }, suggesting, {
      text: 'No mail plugin.',
    });
    const report = await run(1);
    expect(report?.text).toBe('No mail plugin.');
    const [card] = cards(report);
    expect(card).toMatchObject({ key: 'mail', reason: 'Sums up your mail.' });
    expect(report?.tools.find((call) => call.pluginSuggestion)?.offset).toBe('No mail plugin.'.length);
    const id = card?.id ?? '';
    expect(await chat.states()).toEqual({ [id]: 'waiting' });

    // The next run, even days later: no second card.
    await yana.db.pool.query(`update plugin_suggestions set created_at = now() - interval '9 days' where id = $1`, [
      id,
    ]);
    ai.script.push(suggesting, { text: 'Still none.' });
    expect(cards(await run(2))).toEqual([]);

    // Ignored: no longer listed. Off: no tools.
    expect((await answer(id, 'ignore')).status).toBe(204);
    ai.script.push(suggesting, { text: 'None.' });
    expect(cards(await run(3))).toEqual([]);
    expect(sent()).toContain('plugin_find does not list this id');
    expect(tools()).toContain('plugin_suggest');
    await admin.patch(`/api/assistants/${chat.id}`, { suggestions: false });
    await run(4);
    expect(tools()).not.toContain('plugin_suggest');
    expect(sent()).not.toContain('Plugins you do not have:');
  });

  // Last: it restarts the server.
  it('stays one card when the reply is recovered after a restart', async () => {
    const chat = await openChat();
    ai.script.push({ calls: [suggest('mail')] }, { calls: [{ name: 'practice_action', args: {} }] }, { text: 'Done.' });
    const replyId = await chat.send('Read my mail, then try an approval');
    const waiting = () =>
      vi.waitFor(
        async () => {
          const call = (await chat.reply(replyId))?.tools.find((each) => each.status === 'waiting');
          if (!call?.approval) throw new Error('No card yet');
          return call.approval;
        },
        { timeout: 15_000, interval: 50 },
      );
    await waiting();
    await yana.restart();
    const approval = await waiting();
    expect((await admin.post(`/api/approvals/${approval.id}`, { decision: 'allow' })).status).toBe(204);
    const ended = await chat.ended(replyId);
    expect(cards(ended)).toHaveLength(1);
    expect(await chat.states()).toEqual({ [cards(ended)[0]?.id ?? '']: 'waiting' });
  });
});
