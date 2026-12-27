import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ChatMessage, ToolCall } from '@app/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginCatalogService } from '../src/plugins/catalog';
import { AssistantReviews } from '../src/plugins/review';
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
    // Every request is refused.
    fail: false,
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
      if (state.fail) {
        response.statusCode = 400;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ error: { message: 'No such model', type: 'invalid_request_error' } }));
        return;
      }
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
    // The assistant goes on by itself.
    await vi.waitFor(async () => {
      const [notice, reply] = (await chat.messages()).slice(-2);
      expect(notice?.routine?.kind).toBe('enabled');
      expect(reply?.status).toBe('complete');
    }, 20_000);
    await chat.say('Use it');
    expect(sent()).toContain('The person enabled the plugin Meeting notes for you');
  });

  it('goes on with what was asked after Enable on a card, also an older one, once', async () => {
    const chat = await openChat();
    const own: string = (
      await admin.post('/api/plugins', {
        name: 'Trip notes',
        skills: [{ name: 'trip-notes', description: 'Write trip notes.', instructions: 'Write them.' }],
      })
    ).json.id;
    ai.script.push({ calls: [suggest(own)] }, { text: 'Trip notes would let me do that.' });
    const [card] = cards(await chat.say('Write my trip notes'));
    await admin.put(`/api/plugins/${own}/assistants/${chat.id}`, {});
    ai.script.push({ text: 'Here are your trip notes.' });
    expect((await answer(card?.id ?? '', 'enable')).status).toBe(204);
    // A reply comes by itself, after a notice that the pages do not show.
    await vi.waitFor(
      async () =>
        expect((await chat.messages()).at(-1)).toMatchObject({ status: 'complete', text: 'Here are your trip notes.' }),
      20_000,
    );
    const messages = await chat.messages();
    expect(messages.at(-2)).toMatchObject({ routine: { kind: 'enabled', name: 'Trip notes' }, text: '' });
    expect(sent()).toContain('the person pressed Enable on your card');
    expect(sent()).toContain('Write my trip notes');
    // A second press starts nothing more.
    expect((await answer(card?.id ?? '', 'enable')).status).toBe(204);
    expect(await chat.messages()).toHaveLength(messages.length);

    // The same for a card of an older reply; pressed in two windows at once, it starts one reply.
    const other = await openChat();
    ai.script.push({ calls: [suggest(own)] }, { text: 'Trip notes would let me do that.' });
    const [old] = cards(await other.say('Write my trip notes'));
    ai.script.push({ text: 'It is sunny.' });
    await other.say('And the weather?');
    const before = (await other.messages()).length;
    await admin.put(`/api/plugins/${own}/assistants/${other.id}`, {});
    ai.script.push({ text: 'The older trip notes.' });
    const both = await Promise.all([answer(old?.id ?? '', 'enable'), answer(old?.id ?? '', 'enable')]);
    expect(both.map((each) => each.status)).toEqual([204, 204]);
    await vi.waitFor(
      async () =>
        expect((await other.messages()).at(-1)).toMatchObject({ status: 'complete', text: 'The older trip notes.' }),
      20_000,
    );
    const after = await other.messages();
    expect(after).toHaveLength(before + 2);
    expect(after.at(-2)?.routine).toMatchObject({ kind: 'enabled', cardId: old?.id, name: 'Trip notes' });

    // Not when the newest reply did not end well: Try again comes first.
    const third = await openChat();
    ai.script.push({ calls: [suggest(own)] }, { text: 'Trip notes would let me do that.' });
    const [left] = cards(await third.say('Write my trip notes'));
    await yana.db.pool.query(
      `update messages set status = 'failed' where id = (select id from messages where chat_id = $1 order by seq desc limit 1)`,
      [third.chatId],
    );
    const count = (await third.messages()).length;
    await admin.put(`/api/plugins/${own}/assistants/${third.id}`, {});
    expect((await answer(left?.id ?? '', 'enable')).status).toBe(204);
    expect(await third.messages()).toHaveLength(count);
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
    // It may also offer to come back by itself.
    expect(sent()).toContain('One exception: end the reply with one');
    // And for a routine it looks for the plugin that its work needs.
    expect(sent()).toContain('Before proposing a new task whose work');

    await admin.patch(`/api/assistants/${chat.id}`, { suggestions: false });
    await chat.say('Hello');
    expect(tools()).not.toContain('plugin_find');
    expect(tools()).not.toContain('plugin_suggest');
    expect(sent()).not.toContain('Plugins you do not have:');
    expect(sent()).not.toContain('One exception: end the reply with one');
    expect(sent()).not.toContain('Before proposing a new task whose work');
    expect(sent()).toContain('Use routine only on a direct request');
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
});

const REPORT = {
  title: 'Weekly report',
  name: 'weekly-digest',
  description: 'When I ask for my weekly report.',
  instructions: '1. Done\n2. Open\n3. Next',
};
const write = (skill: Partial<typeof REPORT> & { changes?: string } = {}) => ({
  calls: [{ name: 'skill_suggest', args: { ...REPORT, ...skill } }],
});
const written = (message?: ChatMessage) =>
  (message?.tools ?? []).flatMap((call: ToolCall) => call.skillSuggestion ?? []);
const decide = (id: string | undefined, body: Record<string, unknown>, as = admin) =>
  as.post(`/api/assistants/skill-suggestions/${id}`, body);
const pluginsNow = async () =>
  (await admin.get('/api/plugins')).json as {
    id: string;
    name: string;
    assistants: string[];
    skills: { lastUsedAt?: string | null }[];
  }[];

describe('a skill written in a chat', () => {
  const standing = async (id: string) => (await admin.get(`/api/assistants/${id}/skill-suggestions`)).json;
  const writes = async (chat: Awaited<ReturnType<typeof openChat>>, skill?: Parameters<typeof write>[0]) => {
    ai.script.push(write(skill), { text: 'See the card.' });
    return written(await chat.say('Save this as a skill'))[0];
  };

  it('is saved only on Save, once, for that assistant, and works in the next message', async () => {
    const chat = await openChat();
    const before = (await pluginsNow()).length;
    const card = await writes(chat);
    expect(card).toMatchObject(REPORT);
    expect(await pluginsNow()).toHaveLength(before);
    expect(await standing(chat.id)).toEqual({ [card?.id ?? '']: { status: 'waiting', pluginId: null } });

    expect((await decide(card?.id, { decision: 'save' }, sara)).status).toBe(404);
    expect((await sara.get(`/api/assistants/${chat.id}/skill-suggestions`)).status).toBe(404);
    const answers = await Promise.all([1, 2].map(() => decide(card?.id, { decision: 'save' })));
    expect(answers.map((each) => each.status).sort()).toEqual([204, 409]);
    const saved = (await pluginsNow()).filter(
      (plugin) => plugin.name === REPORT.title && plugin.assistants[0] === chat.id,
    );
    expect(saved).toHaveLength(1);
    expect(saved[0]?.assistants).toEqual([chat.id]);
    expect(saved[0]?.skills[0]?.lastUsedAt).toBeNull();
    expect(await standing(chat.id)).toEqual({ [card?.id ?? '']: { status: 'saved', pluginId: saved[0]?.id } });

    ai.script.push({ calls: [{ name: 'load_skill', args: { name: REPORT.name } }] }, { text: 'Done.' });
    await chat.say('My weekly report, please');
    expect(sent()).toContain('The person saved the skill weekly-digest');
    expect(sent()).toContain('2. Open');
    // The plugin's page shows when it was last used.
    const used = (await pluginsNow()).find((plugin) => plugin.id === saved[0]?.id)?.skills[0]?.lastUsedAt;
    expect(Date.now() - Date.parse(used ?? '')).toBeLessThan(60_000);
  });

  it('is saved as the person edited it, and not saved nor lost when its name is taken', async () => {
    const chat = await openChat();
    const card = await writes(chat, { name: 'taken-later' });
    const own = await admin.post('/api/plugins', {
      name: 'Taken',
      skills: [{ name: 'taken-later', description: 'Other.', instructions: 'Other.' }],
    });
    await admin.put(`/api/plugins/${own.json.id}/assistants/${chat.id}`, {});
    const before = (await pluginsNow()).length;
    expect((await decide(card?.id, { decision: 'save' })).status).toBe(409);
    expect(await pluginsNow()).toHaveLength(before);
    expect(await standing(chat.id)).toMatchObject({ [card?.id ?? '']: { status: 'waiting' } });

    const plugin = { name: 'Mine', skills: [{ name: 'my-own', description: 'When asked.', instructions: 'My text.' }] };
    expect((await decide(card?.id, { decision: 'save', plugin })).status).toBe(204);
    expect((await pluginsNow()).find((each) => each.name === 'Mine')).toMatchObject({ assistants: [chat.id] });
  });

  it('is refused when it cannot be saved, or holds a secret; one card in a reply', async () => {
    const chat = await openChat();
    const several = (...skills: Parameters<typeof write>[0][]) => ({
      calls: skills.flatMap((skill) => write(skill).calls),
    });
    ai.script.push(
      several({ name: 'Not A Name' }, { instructions: ' ' }, { description: 'x'.repeat(1_025) }),
      several(
        { instructions: 'Sign in with password: hunter2!X9' },
        { changes: 'nothing-here' },
        {},
        { name: 'a-second' },
      ),
      { text: 'See the card.' },
    );
    const ended = await chat.say('Save this as a skill');
    expect(ended.tools.map((call) => call.status)).toEqual([...Array(5).fill('failed'), 'done', 'failed']);
    expect(written(ended)).toHaveLength(1);

    // Written again while the first waits: the newer card takes its place, and the model reads what waits.
    const newer = await writes(chat, { instructions: 'Shorter.' });
    expect(sent()).toContain('it is not saved, as the person has not answered yet');
    const [older] = written(ended);
    expect(await standing(chat.id)).toMatchObject({
      [older?.id ?? '']: { status: 'replaced' },
      [newer?.id ?? '']: { status: 'waiting' },
    });
    expect((await decide(older?.id, { decision: 'save' })).status).toBe(409);
    expect((await decide(newer?.id, { decision: 'dismiss' })).status).toBe(204);
    await chat.say('Hello');
    expect(sent()).toContain('do not suggest it again');
  });

  it('changes a skill of the person, unless it changed meanwhile or is part of a larger plugin', async () => {
    const chat = await openChat();
    const card = await writes(chat);
    await decide(card?.id, { decision: 'save' });
    const pluginId = (await standing(chat.id))[card?.id ?? ''].pluginId;
    // The same name without `changes`: refused.
    expect(await writes(chat)).toBeUndefined();

    // Only the new steps: its names and when to use it stay.
    ai.script.push(
      { calls: [{ name: 'skill_suggest', args: { instructions: 'New steps.', changes: REPORT.name } }] },
      { text: 'See the card.' },
    );
    const [change] = written(await chat.say('Change the steps'));
    expect(change).toMatchObject({ ...REPORT, instructions: 'New steps.', changes: { pluginId, before: REPORT } });
    expect((await decide(change?.id, { decision: 'save' })).status).toBe(204);
    const now = async () => (await pluginsNow()).find((each) => each.id === pluginId)?.skills;
    expect(await now()).toMatchObject([{ name: REPORT.name, instructions: 'New steps.' }]);

    const late = await writes(chat, { instructions: 'Newer steps.', changes: REPORT.name });
    await admin.put(`/api/plugins/${pluginId}`, {
      name: REPORT.title,
      skills: [{ name: REPORT.name, description: 'By hand.', instructions: 'By hand.' }],
    });
    expect((await decide(late?.id, { decision: 'save' })).status).toBe(409);
    expect(await now()).toMatchObject([{ instructions: 'By hand.' }]);

    const pair = await admin.post('/api/plugins', {
      name: 'Pair',
      skills: ['pair-one', 'pair-two'].map((name) => ({ name, description: 'Pair.', instructions: 'Pair.' })),
    });
    await admin.put(`/api/plugins/${pair.json.id}/assistants/${chat.id}`, {});
    expect(await writes(chat, { name: 'pair-one', changes: 'pair-one' })).toBeUndefined();
  });

  it('is offered only when asked with Suggestions off, and never in a routine or a group', async () => {
    const chat = await openChat();
    await chat.say('Hello');
    expect(sent()).toContain('Offer one yourself');
    await admin.patch(`/api/assistants/${chat.id}`, { suggestions: false });
    await chat.say('Hello');
    expect(tools()).toContain('skill_suggest');
    expect(sent()).toContain('do not offer one yourself');

    await admin.patch(`/api/assistants/${chat.id}`, { suggestions: true });
    const path = `/api/assistants/${chat.id}/routines`;
    const routine = (await admin.post(path, { kind: 'work', name: 'Digest', message: 'Sum up.' })).json.id;
    const before = ai.replies.length;
    await admin.post(`${path}/${routine}/runs`);
    await vi.waitFor(() => expect(ai.replies.length).toBeGreaterThan(before), { timeout: 15_000, interval: 50 });
    expect(tools()).toContain('plugin_suggest');
    expect(tools()).not.toContain('skill_suggest');

    const assistantIds = [chat.id, await newAssistant()];
    const group = (await admin.post(`/api/spaces/${spaceId}/groups`, { name: 'Team', assistantIds })).json.id;
    const { chatId } = (await admin.get(`/api/groups/${group}/chat`)).json;
    const answered = ai.replies.length;
    await admin.post(`/api/chats/${chatId}/messages`, { text: '@Nora Save this as a skill' });
    await vi.waitFor(() => expect(ai.replies.length).toBeGreaterThan(answered), { timeout: 15_000, interval: 50 });
    expect(tools()).not.toContain('skill_suggest');
  });
});

describe('the review every two weeks', () => {
  const REVIEW = {
    message: 'You corrected the weekly report twice. The card saves your form.',
    skill: {
      title: 'Weekly report',
      name: 'weekly-form',
      description: 'For my weekly report.',
      instructions: 'Done, Open, Next.',
    },
    plugin: { id: 'tasks', reason: 'Adds your tasks.' },
  };
  // A zone where it is noon now, and one where it is night.
  const zoneAt = (hour: number) => {
    const offset = (((hour - new Date().getUTCHours()) % 24) + 24) % 24;
    return offset === 0 ? 'UTC' : offset <= 12 ? `Etc/GMT-${offset}` : `Etc/GMT+${24 - offset}`;
  };
  const sql = (text: string, values: unknown[] = []) => yana.db.pool.query(text, values);
  const sweep = () => yana.app.get(AssistantReviews).sweep(true);
  // An assistant whose two weeks have passed, with messages of the person in them.
  const due = async (written = 10) => {
    const chat = await openChat();
    await sql(
      `update assistants set reviewed_at = now() - interval '15 days', review_at = now() - interval '1 day' where id = $1`,
      [chat.id],
    );
    for (let n = 0; n < written; n++)
      await sql(
        `insert into messages (chat_id, role, text, created_at) values ($1, 'user', $2, now() - interval '3 days')`,
        [chat.chatId, `Weekly report, please: notes ${n}`],
      );
    return chat;
  };
  const state = async (id: string) =>
    (
      await sql(
        `select review_at > now() + interval '13 days' as waits, review_at > now() as later, review_retry as retry, reviewed_at > now() - interval '1 hour' as reviewed from assistants where id = $1`,
        [id],
      )
    ).rows[0];
  const last = async (chat: Awaited<ReturnType<typeof openChat>>) => (await chat.messages()).at(-1);

  beforeEach(async () => {
    ai.draft = REVIEW;
    ai.fail = false;
    await sql(`update spaces set time_zone = $1`, [zoneAt(12)]);
    // Only the assistant of each test is due.
    await sql(`update assistants set review_at = now() + interval '14 days'`);
  });

  it('writes one message with a card for a skill and one for a plugin, once', async () => {
    const chat = await due();
    await Promise.all([sweep(), sweep()]);
    await sweep();
    expect(ai.drafts).toHaveLength(1);
    expect(String(ai.drafts[0]?.messages.at(-1)?.content)).toContain('Weekly report, please: notes 9');
    const messages = await chat.messages();
    expect(messages.filter((message) => message.routine?.kind === 'review')).toHaveLength(1);
    const message = messages.at(-1);
    expect(message).toMatchObject({ role: 'assistant', text: REVIEW.message, routine: { kind: 'review' } });
    const [skill] = written(message);
    expect(skill).toMatchObject(REVIEW.skill);
    expect(cards(message)).toMatchObject([{ key: 'tasks', name: 'Tasks', reason: 'Adds your tasks.' }]);
    expect(await state(chat.id)).toEqual({ waits: true, later: true, retry: false, reviewed: true });
    // It is news in the chat, and no notification on a phone.
    const listed = (await admin.get(`/api/spaces/${spaceId}/assistants`)).json as { id: string; unread?: boolean }[];
    expect(JSON.stringify(listed.find((each) => each.id === chat.id))).toContain('routineSeq');

    // The cards work as in a reply, for their person only.
    expect((await decide(skill?.id, { decision: 'save' }, sara)).status).toBe(404);
    expect((await decide(skill?.id, { decision: 'save' })).status).toBe(204);
    expect(
      (await pluginsNow()).find((each) => each.name === 'Weekly report' && each.assistants.includes(chat.id)),
    ).toBeTruthy();
    expect((await answer(cards(message)[0]?.id ?? '', 'ignore')).status).toBe(204);
    // The assistant reads its own message and what came of it.
    await chat.say('Thanks');
    expect(sent()).toContain('after you looked back at this chat');
    expect(sent()).toContain('The person saved the skill weekly-form');
  });

  it('comes a week after an assistant was made', async () => {
    const chat = await openChat();
    const { rows } = await sql(
      `select round(extract(epoch from review_at - reviewed_at) / 86400)::int as days from assistants where id = $1`,
      [chat.id],
    );
    expect(rows).toEqual([{ days: 7 }]);
  });

  it('waits for two weeks, ten messages, the day and the switch', async () => {
    const quiet = async (chat: Awaited<ReturnType<typeof openChat>>) => {
      await sweep();
      expect(ai.drafts).toHaveLength(0);
      expect((await last(chat))?.routine).toBeUndefined();
    };
    const few = await due(9);
    await quiet(few);
    const early = await due();
    await sql(`update assistants set review_at = now() + interval '1 day' where id = $1`, [early.id]);
    await quiet(early);
    await sql(`update assistants set review_at = now() + interval '14 days' where id = $1`, [early.id]);
    const night = await due();
    await sql(`update spaces set time_zone = $1`, [zoneAt(3)]);
    await quiet(night);
    await sql(`update spaces set time_zone = $1`, [zoneAt(12)]);
    await sql(`update assistants set review_at = now() + interval '14 days' where id = $1`, [night.id]);
    const off = await due();
    await admin.patch(`/api/assistants/${off.id}`, { suggestions: false });
    await quiet(off);
    // One more message, and the first one is reviewed.
    await sql(`insert into messages (chat_id, role, text) values ($1, 'user', 'One more')`, [few.chatId]);
    // Not in the middle of a conversation: only half an hour after its last message.
    await quiet(few);
    await sql(`update messages set created_at = created_at - interval '31 minutes' where chat_id = $1`, [few.chatId]);
    await sweep();
    expect((await last(few))?.routine).toEqual({ kind: 'review' });
  });

  it('writes nothing when the model finds nothing, or only what it may not propose', async () => {
    const chat = await due();
    ai.draft = { message: '', skill: null, plugin: null };
    await sweep();
    expect(ai.drafts).toHaveLength(1);
    expect((await last(chat))?.routine).toBeUndefined();
    expect(await state(chat.id)).toEqual({ waits: true, later: true, retry: false, reviewed: true });

    // A plugin that is not listed, one that was ignored, a skill that was refused, one whose name is taken, a secret.
    const other = await due();
    await admin.post(`/api/assistants/${other.id}/plugin-suggestions/ignore`, { key: 'tasks' });
    ai.script.push(write({ name: 'weekly-form' }), { text: 'See the card.' });
    const [refused] = written(await other.say('Save this as a skill'));
    expect((await decide(refused?.id, { decision: 'dismiss' })).status).toBe(204);
    await sql(`update messages set created_at = created_at - interval '1 hour' where chat_id = $1`, [other.chatId]);
    for (const draft of [
      { ...REVIEW, skill: null, plugin: { id: 'made-up', reason: 'No.' } },
      { ...REVIEW, skill: null },
      // One part of two may not be: nothing, as the message would name a card that is not there.
      { ...REVIEW, skill: { ...REVIEW.skill, name: 'fine-name' } },
      { ...REVIEW, plugin: null },
      {
        ...REVIEW,
        plugin: null,
        skill: { ...REVIEW.skill, name: 'safe', instructions: 'Sign in with password: hunter2!X9' },
      },
      { message: '', skill: { ...REVIEW.skill, name: 'no-words' }, plugin: null },
    ]) {
      ai.draft = draft;
      await sql(
        `update assistants set reviewed_at = now() - interval '15 days', review_at = now() - interval '1 day' where id = $1`,
        [other.id],
      );
      await sweep();
      expect((await last(other))?.routine).toBeUndefined();
    }
    expect(String(ai.drafts.at(-1)?.messages.at(-1)?.content)).toContain('- weekly-form: Weekly report.');
    expect(String(ai.drafts.at(-1)?.messages.at(-1)?.content)).not.toContain('- tasks: Tasks');
  });

  it('proposes a change of a skill of the person, with what it was', async () => {
    const chat = await due();
    const own = await admin.post('/api/plugins', {
      name: 'My report',
      skills: [{ name: 'my-report', description: 'For my report.', instructions: 'Done, Open, Next.' }],
    });
    await admin.put(`/api/plugins/${own.json.id}/assistants/${chat.id}`, {});
    ai.draft = {
      message: 'You added Risks twice.',
      skill: { instructions: 'Done, Open, Next, Risks.', changes: 'my-report' },
      // An empty part in place of null.
      plugin: { id: '', reason: '' },
    };
    await sweep();
    expect(String(ai.drafts.at(-1)?.messages.at(-1)?.content)).toContain(
      '- my-report (yours to change): For my report.',
    );
    const [card] = written(await last(chat));
    expect(card).toMatchObject({
      title: 'My report',
      name: 'my-report',
      instructions: 'Done, Open, Next, Risks.',
      changes: { pluginId: own.json.id, before: { title: 'My report', instructions: 'Done, Open, Next.' } },
    });
    // While that card waits, the next look proposes no second change of the skill.
    await sql(`update messages set created_at = created_at - interval '1 hour' where chat_id = $1`, [chat.chatId]);
    await sql(
      `update assistants set reviewed_at = now() - interval '15 days', review_at = now() - interval '1 day' where id = $1`,
      [chat.id],
    );
    await sweep();
    expect(String(ai.drafts.at(-1)?.messages.at(-1)?.content)).toContain('- my-report: My report. For my report.');
    expect((await chat.messages()).filter((message) => message.routine?.kind === 'review')).toHaveLength(1);
    expect((await decide(card?.id, { decision: 'save' })).status).toBe(204);
    expect((await pluginsNow()).find((each) => each.id === own.json.id)?.skills).toMatchObject([
      { instructions: 'Done, Open, Next, Risks.' },
    ]);
  });

  it('proposes a routine, which is saved from its card also after its first time has passed', async () => {
    const ROUTINE = {
      name: 'Morning ideas',
      task: 'Give me three ideas for a post on remote work.',
      repeat: 'weekdays',
      time: '08:00',
    };
    const again = (id: string) =>
      sql(
        `update assistants set reviewed_at = now() - interval '15 days', review_at = now() - interval '1 day' where id = $1`,
        [id],
      );
    const aged = (chatId: string) =>
      sql(`update messages set created_at = created_at - interval '1 hour' where chat_id = $1`, [chatId]);
    const decideRoutine = (chat: { id: string }, replyId: string, proposalId: string, decision: string, as = admin) =>
      as.post(`/api/assistants/${chat.id}/routines/proposals/${replyId}/${proposalId}`, { decision });
    const chat = await due();
    // One that cannot be: nothing is written.
    ai.draft = { message: 'You ask for ideas each morning.', routine: { ...ROUTINE, repeat: 'weekly', days: [] } };
    await sweep();
    expect((await last(chat))?.routine).toBeUndefined();
    await again(chat.id);
    ai.draft = { message: 'You ask for ideas each morning.', skill: null, plugin: null, routine: ROUTINE };
    await sweep();
    const message = await last(chat);
    expect(message).toMatchObject({ routine: { kind: 'review' }, text: 'You ask for ideas each morning.' });
    const proposal = message?.tools.find((call) => call.proposal)?.proposal;
    expect(proposal?.after).toMatchObject({
      name: 'Morning ideas',
      message: ROUTINE.task,
      schedule: { time: '08:00', repeat: { kind: 'weekdays' } },
    });
    // Read days later: the first time on the card has passed.
    await sql(`update messages set tools = replace(tools::text, $2, '2026-01-01T05:00:00.000Z')::jsonb where id = $1`, [
      message?.id,
      proposal?.after.schedule?.next[0],
    ]);
    expect((await decideRoutine(chat, message?.id ?? '', proposal?.id ?? '', 'save', sara)).status).not.toBe(204);
    const saved = await decideRoutine(chat, message?.id ?? '', proposal?.id ?? '', 'save');
    expect(saved.status).toBeLessThan(300);
    const { rows } = await sql(
      `select name, enabled, date > '2026-01-01' as later from routines where assistant_id = $1`,
      [chat.id],
    );
    expect(rows).toEqual([{ name: 'Morning ideas', enabled: true, later: true }]);

    // The next look reads it among the routines; one that was not saved is not proposed again.
    await aged(chat.chatId);
    await again(chat.id);
    ai.draft = {
      message: 'And a quiz each evening.',
      routine: { ...ROUTINE, name: 'Evening quiz', task: 'Five questions.' },
    };
    await sweep();
    expect(String(ai.drafts.at(-1)?.messages.at(-1)?.content)).toContain('- Morning ideas: Give me three ideas');
    const second = await last(chat);
    const quiz = second?.tools.find((call) => call.proposal)?.proposal;
    expect((await decideRoutine(chat, second?.id ?? '', quiz?.id ?? '', 'dismiss')).status).toBeLessThan(300);
    await aged(chat.chatId);
    await again(chat.id);
    await sweep();
    expect(String(ai.drafts.at(-1)?.messages.at(-1)?.content)).toMatch(
      /did not save[^\n]*\n- Evening quiz: Five questions\./,
    );
    // A newer message of the person leaves the card behind, as in a reply.
    const third = await last(chat);
    const left = third?.tools.find((call) => call.proposal)?.proposal;
    await chat.say('Thanks');
    expect((await decideRoutine(chat, third?.id ?? '', left?.id ?? '', 'save')).status).toBe(409);
  });

  it('proposes to remove a skill it wrote and did not use for sixty days, on a card with Remove and Keep', async () => {
    const again = async (chat: { id: string; chatId: string }) => {
      await sql(`update messages set created_at = created_at - interval '1 hour' where chat_id = $1`, [chat.chatId]);
      await sql(
        `update assistants set reviewed_at = now() - interval '15 days', review_at = now() - interval '1 day' where id = $1`,
        [chat.id],
      );
    };
    const prompt = () => String(ai.drafts.at(-1)?.messages.at(-1)?.content);
    const removal = (message?: ChatMessage) => message?.tools.find((call) => call.skillRemoval)?.skillRemoval;
    const answerRemoval = (messageId: string, id: string, decision: string, as = admin) =>
      as.post(`/api/assistants/skill-removals/${messageId}/${id}`, { decision });
    // An assistant with a skill that it wrote on a card.
    const withSkill = async (name: string) => {
      const chat = await due();
      ai.script.push(write({ name, title: `Form ${name}` }), { text: 'See the card.' });
      const [card] = written(await chat.say('Save this as a skill'));
      expect((await decide(card?.id, { decision: 'save' })).status).toBe(204);
      const plugin = (await pluginsNow()).find((each) => each.name === `Form ${name}`);
      return { chat, pluginId: plugin?.id ?? '' };
    };
    // Not used, and not changed either, for so many days.
    const unusedFor = async (pluginId: string, days: number) => {
      await sql(`update plugin_skills set last_used_at = now() - make_interval(days => $2) where plugin_id = $1`, [
        pluginId,
        days,
      ]);
      await sql(`update plugins set updated_at = now() - make_interval(days => $2) where id = $1`, [pluginId, days]);
    };

    const { chat, pluginId } = await withSkill('old-form');
    // Used a month ago: it is not in the list, and a removal that the model names anyway is nothing.
    await unusedFor(pluginId, 30);
    await again(chat);
    ai.draft = { message: 'You no longer use the old form.', remove: 'old-form' };
    await sweep();
    expect(prompt()).not.toContain('- old-form: When I ask');
    expect((await last(chat))?.routine).toBeUndefined();

    await unusedFor(pluginId, 61);
    await again(chat);
    await sweep();
    expect(prompt()).toMatch(/- old-form: When I ask for my weekly report\. \(not used since \d{4}-\d\d-\d\d\)/);
    const message = await last(chat);
    const card = removal(message);
    expect(card).toMatchObject({ pluginId, name: 'old-form', title: 'Form old-form' });
    expect(card?.decision).toBeUndefined();
    // Keep: the skill stays, and is not asked about again.
    expect((await answerRemoval(message?.id ?? '', card?.id ?? '', 'keep', sara)).status).toBe(404);
    expect((await answerRemoval(message?.id ?? '', card?.id ?? '', 'keep')).status).toBe(204);
    expect((await answerRemoval(message?.id ?? '', card?.id ?? '', 'remove')).status).toBe(204);
    expect(removal(await last(chat))?.decision).toBe('kept');
    expect((await pluginsNow()).find((each) => each.id === pluginId)?.assistants).toEqual([chat.id]);
    await again(chat);
    await sweep();
    expect(prompt()).not.toContain('- old-form: When I ask');
    await chat.say('Thanks');
    expect(sent()).toContain('The person keeps the skill old-form');

    // Remove: taken from the assistant and, as no other has it, deleted.
    const other = await withSkill('stale-form');
    await unusedFor(other.pluginId, 90);
    await again(other.chat);
    ai.draft = { message: 'You no longer use the stale form.', remove: 'stale-form' };
    await sweep();
    const second = await last(other.chat);
    expect((await answerRemoval(second?.id ?? '', removal(second)?.id ?? '', 'remove')).status).toBe(204);
    expect(removal(await last(other.chat))?.decision).toBe('removed');
    expect((await pluginsNow()).some((each) => each.id === other.pluginId)).toBe(false);
  });

  it('tries a failed review once more a day later, then waits for the next', async () => {
    const chat = await due();
    ai.fail = true;
    await sweep();
    expect(await state(chat.id)).toEqual({ waits: false, later: true, retry: true, reviewed: false });
    expect((await last(chat))?.routine).toBeUndefined();
    await sql(`update assistants set review_at = now() - interval '1 minute' where id = $1`, [chat.id]);
    await sweep();
    expect(await state(chat.id)).toEqual({ waits: true, later: true, retry: false, reviewed: true });
    expect((await last(chat))?.routine).toBeUndefined();
    ai.fail = false;
  });
});

describe('after a restart', () => {
  // Last: it restarts the server.
  it('a card stays one when the reply is recovered after a restart', async () => {
    const chat = await openChat();
    ai.script.push(
      { calls: [suggest('mail'), ...write().calls] },
      { calls: [{ name: 'practice_action', args: {} }] },
      { text: 'Done.' },
    );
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
    expect(written(ended)).toHaveLength(1);
    expect(await chat.states()).toEqual({ [cards(ended)[0]?.id ?? '']: 'waiting' });
  });
});
