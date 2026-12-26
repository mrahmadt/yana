import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PluginCatalogService } from '../src/plugins/catalog';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

type Request = { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };

// A model server that speaks the OpenAI chat API: a request for plugins or an About gets `draft`, any other one "ok".
async function startFakeAi() {
  const state = { draft: {} as Record<string, unknown>, drafts: [] as Request[] };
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
      send(response, { role: 'assistant', content: text });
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
  yana = await startYana();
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
      instructions: 'Sort my mail.',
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
