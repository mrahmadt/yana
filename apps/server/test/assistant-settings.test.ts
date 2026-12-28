import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { VIDEO_MODELS } from '@app/ai';
import type { AssistantDetail, ChatMessage, ModelChoices } from '@app/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiService } from '../src/ai/ai.service';
import { aiConnections } from '../src/db/schema';
import type { SecretBox } from '../src/secret-box';
import { SettingsStore } from '../src/settings/settings-store';
import { createSetupLink } from '../src/setup/links';
import { SECRET_BOX } from '../src/tokens';
import { PUBLIC_URL, startYana, type Yana } from './harness';

// A model server that speaks the OpenAI chat API: it offers two models, answers "Hi", and records which model each
// chat request asked for.
function startFakeAi() {
  const asked: string[] = [];
  const state: { loaded: number | null } = { loaded: null };
  const server: Server = createServer((request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'model-a' }, { id: 'model-b' }] }));
      return;
    }
    // Ollama's list of the models in its memory.
    if (request.method === 'GET') {
      const loaded = request.url === '/api/ps' && state.loaded !== null;
      response.statusCode = loaded ? 200 : 404;
      response.end(JSON.stringify({ models: [{ name: 'model-a', context_length: state.loaded }] }));
      return;
    }
    let body = '';
    request.on('data', (part) => {
      body += part;
    });
    request.on('end', () => {
      asked.push(JSON.parse(body).model);
      response.setHeader('content-type', 'text/event-stream');
      for (const [delta, finish] of [
        [{ role: 'assistant', content: 'Hi' }, null],
        [{}, 'stop'],
      ] as const)
        response.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-1',
            object: 'chat.completion.chunk',
            created: 0,
            model: 'model',
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`,
        );
      response.end('data: [DONE]\n\n');
    });
  });
  return new Promise<{ asked: string[]; state: typeof state; url: string; close(): void }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        asked,
        state,
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
        close: () => {
          server.closeAllConnections();
          server.close();
        },
      }),
    ),
  );
}

const ADMIN = { name: 'Ahmad Admin', email: 'admin@example.com', password: 'correct horse 1' };
const SARA = { name: 'Sara', email: 'sara@example.com', password: 'sara password 1' };

let yana: Yana;
let ai: Awaited<ReturnType<typeof startFakeAi>>;
let admin: ReturnType<Yana['browser']>;
let sara: ReturnType<Yana['browser']>;
let assistantId: string;
let first: string;
let second: string;

beforeAll(async () => {
  yana = await startYana({}, { asksWindow: true });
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
    about: 'Plans',
  });
  assistantId = assistant.json.id;

  await admin.post('/api/people', SARA);
  sara = yana.browser();
  await sara.post('/api/auth/sign-in/email', { email: SARA.email, password: SARA.password });

  first = (await admin.post('/api/ai/connections', { provider: 'openai-compatible', baseUrl: ai.url, label: 'First' }))
    .json.id;
  second = (
    await admin.post('/api/ai/connections', { provider: 'openai-compatible', baseUrl: ai.url, label: 'Second' })
  ).json.id;
  const saved = await admin.put('/api/ai/defaults', {
    assistantModel: { connectionId: first, model: 'model-a' },
    backgroundModel: null,
    judgeModel: null,
    dictation: { kind: 'device' },
    readAloud: { kind: 'automatic' },
  });
  expect(saved.status).toBe(204);
});

afterAll(async () => {
  ai?.close();
  await yana?.close();
});

const detail = async (): Promise<AssistantDetail> => (await admin.get(`/api/assistants/${assistantId}`)).json;

// Sends a message and waits for the reply to end; the model that was asked.
async function modelThatAnswered(): Promise<string | undefined> {
  const chatId = (await admin.get(`/api/assistants/${assistantId}/chat`)).json.chatId;
  const sent = await admin.post(`/api/chats/${chatId}/messages`, { text: 'Hello' });
  expect(sent.status).toBe(201);
  for (let waited = 0; waited < 10_000; waited += 50) {
    const messages: ChatMessage[] = (await admin.get(`/api/assistants/${assistantId}/chat`)).json.messages;
    const reply = messages.find((message) => message.id === sent.json.reply.id);
    if (reply && reply.status !== 'streaming') {
      expect(reply.status).toBe('complete');
      return ai.asked.at(-1);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('The reply did not end');
}

describe('assistant settings', () => {
  it('changes only the settings that are sent, and shows them', async () => {
    expect(await detail()).toMatchObject({
      name: 'Kite',
      about: 'Plans',
      instructions: 'Help me plan my week.',
      model: null,
      backgroundModel: null,
      effortLevel: null,
    });
    const changed = await admin.patch(`/api/assistants/${assistantId}`, { instructions: 'Keep it short.' });
    expect(changed.status).toBe(200);
    expect(changed.json).toMatchObject({ name: 'Kite', about: 'Plans' });
    expect(changed.json).not.toHaveProperty('instructions');
    expect(await detail()).toMatchObject({ name: 'Kite', about: 'Plans', instructions: 'Keep it short.' });

    const model = { connectionId: second, model: 'model-b' };
    const backgroundModel = { connectionId: first, model: 'model-a' };
    expect(
      (await admin.patch(`/api/assistants/${assistantId}`, { model, backgroundModel, effortLevel: 'quick' })).status,
    ).toBe(200);
    expect(await detail()).toMatchObject({
      name: 'Kite',
      instructions: 'Keep it short.',
      model,
      backgroundModel,
      effortLevel: 'quick',
    });
    expect((await admin.patch(`/api/assistants/${assistantId}`, {})).status).toBe(200);
    expect((await admin.patch(`/api/assistants/${assistantId}`, { backgroundModel: null })).status).toBe(200);
    expect(await detail()).toMatchObject({ model, backgroundModel: null, effortLevel: 'quick' });
    // The list stays without the settings.
    const space = (await admin.get('/api/me')).json.spaces[0].id;
    const listed = (await admin.get(`/api/spaces/${space}/assistants`)).json;
    expect(listed[0]).not.toHaveProperty('instructions');
  });

  it('refuses a model no connection offers, an effort it does not offer, a level above the highest, and others’ assistants', async () => {
    const before = await detail();
    const unknown = await admin.patch(`/api/assistants/${assistantId}`, {
      model: { connectionId: first, model: 'model-z' },
    });
    expect(unknown.status).toBe(400);
    expect(unknown.json.message).toBe('Choose an available model');
    const effort = await admin.patch(`/api/assistants/${assistantId}`, {
      backgroundModel: { connectionId: first, model: 'model-a', effort: 'high' },
    });
    expect(effort.status).toBe(400);
    expect(effort.json.message).toBe('This model does not offer that reasoning effort');

    const settings = (await admin.get('/api/settings/effort')).json;
    expect(
      (await admin.put('/api/settings/effort', { ...settings, defaultLevel: 'quick', highestLevel: 'balanced' }))
        .status,
    ).toBe(204);
    const above = await admin.patch(`/api/assistants/${assistantId}`, { effortLevel: 'thorough' });
    expect(above.status).toBe(400);
    expect(above.json.message).toBe('Choose an effort level up to Balanced');
    expect((await admin.patch(`/api/assistants/${assistantId}`, { effortLevel: 'balanced' })).status).toBe(200);

    expect((await sara.patch(`/api/assistants/${assistantId}`, { instructions: 'Mine now' })).status).toBe(404);
    expect((await sara.get(`/api/assistants/${assistantId}`)).status).toBe(404);
    expect(await detail()).toMatchObject({ ...before, effortLevel: 'balanced' });
  });

  it('lists the models for anyone signed in, without the connections’ details', async () => {
    const choices = await sara.get('/api/models');
    expect(choices.status).toBe(200);
    const json = choices.json as ModelChoices;
    expect(json.connections.map((connection) => connection.label)).toEqual(['First', 'Second']);
    for (const connection of json.connections) {
      expect(Object.keys(connection).sort()).toEqual(['id', 'label', 'models']);
      expect(connection.models.map((model) => model.id)).toEqual(['model-a', 'model-b']);
    }
    expect(JSON.stringify(json)).not.toContain('127.0.0.1');
    expect(json.defaults).toEqual({
      model: { connectionId: first, model: 'model-a' },
      backgroundModel: null,
      effortLevel: 'quick',
      highestLevel: 'balanced',
    });
    expect((await yana.browser().get('/api/models')).status).toBe(401);
  });

  it('answers with the assistant’s model, and with the default once it is gone', async () => {
    expect((await detail()).model).toEqual({ connectionId: second, model: 'model-b' });
    expect(await modelThatAnswered()).toBe('model-b');

    // A model that its connection no longer lists, as after a refresh.
    await yana.db.pool.query('update assistants set model = $1 where id = $2', [
      JSON.stringify({ connectionId: second, model: 'model-gone' }),
      assistantId,
    ]);
    expect(await modelThatAnswered()).toBe('model-a');
  });

  it('gives background work the assistant’s background model, then the server’s, then its reply model', async () => {
    const ai = yana.app.get(AiService);
    const mine = { connectionId: second, model: 'model-b' };
    const own = { connectionId: second, model: 'model-a' };
    const defaults = (backgroundModel: unknown) => ({
      assistantModel: { connectionId: first, model: 'model-a' },
      backgroundModel,
      judgeModel: null,
      dictation: { kind: 'device' },
      readAloud: { kind: 'automatic' },
    });
    // No background model anywhere: its reply model, its own.
    expect((await admin.patch(`/api/assistants/${assistantId}`, { model: mine, backgroundModel: null })).status).toBe(
      200,
    );
    expect(await ai.assistantModels(assistantId)).toEqual({ reply: mine, background: mine });
    // The server's background model comes before its reply model.
    const serverBackground = { connectionId: first, model: 'model-b' };
    expect((await admin.put('/api/ai/defaults', defaults(serverBackground))).status).toBe(204);
    expect((await ai.assistantModels(assistantId)).background).toEqual(serverBackground);
    // Its own background model comes first, while a connection offers it.
    expect((await admin.patch(`/api/assistants/${assistantId}`, { backgroundModel: own })).status).toBe(200);
    expect((await ai.assistantModels(assistantId)).background).toEqual(own);
    await yana.db.pool.query('update assistants set background_model = $1 where id = $2', [
      JSON.stringify({ connectionId: second, model: 'model-gone' }),
      assistantId,
    ]);
    expect((await ai.assistantModels(assistantId)).background).toEqual(serverBackground);
    expect((await admin.put('/api/ai/defaults', defaults(null))).status).toBe(204);
  });

  it('replaces an API key once the new one works, and keeps the choices of its models', async () => {
    const keys: (string | null)[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      if (!request.url.startsWith('https://api.groq.com/')) return real(input, init);
      const key = request.headers.get('authorization');
      keys.push(key);
      return key === 'Bearer bad-key'
        ? Response.json({ error: { message: 'Invalid API Key' } }, { status: 401 })
        : Response.json({ data: [{ id: 'llama-test' }] });
    }) as typeof fetch;
    try {
      const groq = (await admin.post('/api/ai/connections', { provider: 'groq', apiKey: 'old-key' })).json.id;
      const model = { connectionId: groq, model: 'llama-test' };
      expect((await admin.patch(`/api/assistants/${assistantId}`, { model })).status).toBe(200);
      const path = `/api/ai/connections/${groq}/key`;
      const lastKeyUsed = async () => {
        expect((await admin.post(`/api/ai/connections/${groq}/refresh`)).status).toBeLessThan(300);
        return keys.at(-1);
      };

      expect((await admin.put(path, { apiKey: ' ' })).status).toBe(400);
      expect((await admin.put(path, { apiKey: 'bad-key' })).status).toBe(400);
      expect(await lastKeyUsed()).toBe('Bearer old-key');
      expect((await sara.put(path, { apiKey: 'new-key' })).status).toBe(403);

      const replaced = await admin.put(path, { apiKey: 'new-key' });
      expect(replaced.status).toBe(200);
      expect(JSON.stringify(replaced.json)).not.toContain('new-key');
      expect(await lastKeyUsed()).toBe('Bearer new-key');
      expect(await detail()).toMatchObject({ model });
      // A person's own server is not a key connection.
      expect((await admin.put(`/api/ai/connections/${second}/key`, { apiKey: 'new-key' })).status).toBe(400);
      expect((await admin.request('DELETE', `/api/ai/connections/${groq}`)).status).toBe(204);
      expect(await detail()).toMatchObject({ model: null });
    } finally {
      globalThis.fetch = real;
    }
  });

  it('stops offering a model that the admin turns off, until it is on again', async () => {
    const turn = (model: string, enabled: boolean, id = second) =>
      admin.put(`/api/ai/connections/${id}/models`, { model, enabled });
    const model = { connectionId: second, model: 'model-b' };
    const ids = (list: { id: string }[]) => list.map((item) => item.id);
    const offered = async () =>
      ids((await sara.get('/api/models')).json.connections.find((item: { id: string }) => item.id === second).models);
    expect((await admin.patch(`/api/assistants/${assistantId}`, { model })).status).toBe(200);
    expect(await modelThatAnswered()).toBe('model-b');

    expect((await sara.put(`/api/ai/connections/${second}/models`, { model: 'model-b', enabled: false })).status).toBe(
      403,
    );
    const off = await turn('model-b', false);
    expect(off.status).toBe(200);
    expect(ids(off.json.models)).toEqual(['model-a']);
    expect(ids(off.json.disabledModels)).toEqual(['model-b']);
    expect(await offered()).toEqual(['model-a']);
    // The assistant keeps its choice, and answers with the default meanwhile. Nobody can choose the model.
    expect(await modelThatAnswered()).toBe('model-a');
    expect(await yana.app.get(AiService).offersModel(model)).toBe(false);
    expect((await admin.patch(`/api/assistants/${assistantId}`, { backgroundModel: model })).status).toBe(400);

    // A refresh keeps the switch, and forgets a model that the provider no longer lists.
    await yana.db.db
      .update(aiConnections)
      .set({ disabledModels: ['model-b', 'model-gone'] })
      .where(eq(aiConnections.id, second));
    expect(ids((await admin.post(`/api/ai/connections/${second}/refresh`)).json.disabledModels)).toEqual(['model-b']);
    const [row] = await yana.db.db.select().from(aiConnections).where(eq(aiConnections.id, second));
    expect(row?.disabledModels).toEqual(['model-b']);

    expect(ids((await turn('model-b', true)).json.models)).toEqual(['model-a', 'model-b']);
    expect(await modelThatAnswered()).toBe('model-b');
    expect((await turn('model-z', false)).status).toBe(400);
    await admin.patch(`/api/assistants/${assistantId}`, { model: null });
  });

  it('keeps on a model that the server’s own choices use', async () => {
    const defaults = (await admin.get('/api/ai/defaults')).json.defaults;
    const refused = async (id: string, model: string) => {
      const answer = await admin.put(`/api/ai/connections/${id}/models`, { model, enabled: false });
      expect(answer.status).toBe(400);
      expect(answer.json.message).toContain('own choices');
    };
    const other = { connectionId: second, model: 'model-b' };
    await refused(first, 'model-a');
    for (const place of ['backgroundModel', 'judgeModel']) {
      expect((await admin.put('/api/ai/defaults', { ...defaults, [place]: other })).status).toBe(204);
      await refused(second, 'model-b');
    }
    await admin.put('/api/ai/defaults', defaults);
    const settings = yana.app.get(SettingsStore);
    const { memory } = await settings.get();
    await settings.update({ memory: { mode: 'advanced', memoryModel: other, embeddingModel: other } });
    await refused(second, 'model-b');
    await settings.update({ memory });
  });

  it('uses nothing of a connection that the admin turns off, until it is on again', async () => {
    const turn = (enabled: boolean, id = second) => admin.put(`/api/ai/connections/${id}/enabled`, { enabled });
    const model = { connectionId: second, model: 'model-b' };
    const labels = async () =>
      (await sara.get('/api/models')).json.connections.map((item: { label: string }) => item.label);
    expect((await admin.patch(`/api/assistants/${assistantId}`, { model })).status).toBe(200);
    expect((await sara.put(`/api/ai/connections/${second}/enabled`, { enabled: false })).status).toBe(403);

    const off = await turn(false);
    expect(off.status).toBe(200);
    expect(off.json).toMatchObject({ enabled: false, label: 'Second' });
    expect(await labels()).toEqual(['First']);
    // The admin still sees it.
    expect((await admin.get('/api/ai/connections')).json).toHaveLength(2);
    // The assistant keeps its choice, and answers with the default meanwhile. Nobody can choose the model.
    expect(await modelThatAnswered()).toBe('model-a');
    expect(await yana.app.get(AiService).offersModel(model)).toBe(false);
    expect((await admin.patch(`/api/assistants/${assistantId}`, { backgroundModel: model })).status).toBe(400);
    const defaults = (await admin.get('/api/ai/defaults')).json.defaults;
    expect((await admin.put('/api/ai/defaults', { ...defaults, backgroundModel: model })).status).toBe(400);

    expect((await turn(true)).json.enabled).toBe(true);
    expect(await labels()).toEqual(['First', 'Second']);
    expect(await modelThatAnswered()).toBe('model-b');
    await admin.patch(`/api/assistants/${assistantId}`, { model: null });
  });

  it('keeps on a connection that the server’s own choices use, of any kind', async () => {
    const settings = yana.app.get(SettingsStore);
    const { aiDefaults, memory } = await settings.get();
    const model = { connectionId: second, model: 'any' };
    const other = { connectionId: first, model: 'any' };
    const refused = async (id: string) => {
      const answer = await admin.put(`/api/ai/connections/${id}/enabled`, { enabled: false });
      expect(answer.status).toBe(400);
      expect(answer.json.message).toContain('own choices');
    };
    await refused(first);
    for (const choice of [
      { backgroundModel: model },
      { judgeModel: model },
      { dictation: { kind: 'model', model } },
      { pictures: { kind: 'model', model } },
      { videos: { kind: 'model', model } },
      { readAloud: { kind: 'connection', connectionId: second } },
    ]) {
      await settings.update({ aiDefaults: { ...(aiDefaults as object), ...choice } });
      await refused(second);
    }
    await settings.update({ aiDefaults, memory: { mode: 'advanced', memoryModel: other, embeddingModel: model } });
    await refused(second);
    await settings.update({ memory });
  });

  it('skips a connection that is off for pictures, videos, voice and the companies', async () => {
    const service = yana.app.get(AiService);
    const settings = yana.app.get(SettingsStore);
    const { aiDefaults } = await settings.get();
    const add = async (provider: string) => {
      const [row] = await yana.db.db
        .insert(aiConnections)
        .values({
          provider,
          label: provider,
          credential: yana.app.get<SecretBox>(SECRET_BOX).sealJson({ provider, apiKey: 'k' }),
          imageModels: [{ id: 'an-image-model', name: 'Image', contextWindow: null }],
          videoModels: [{ id: VIDEO_MODELS[0], name: 'Video', contextWindow: null }],
        })
        .returning();
      return row?.id ?? '';
    };
    const google = await add('google');
    const router = await add('openrouter');
    const turn = (id: string, enabled: boolean) => admin.put(`/api/ai/connections/${id}/enabled`, { enabled });
    const used = async () => [
      (await service.pictureModel())?.connectionId,
      (await service.videoModel())?.connectionId,
      (await service.readAloudView()).provider,
    ];
    try {
      expect(await used()).toEqual([google, google, 'google']);
      expect(await service.outsideCompanies()).toEqual(['Google', 'OpenRouter']);
      expect((await turn(google, false)).status).toBe(200);
      expect(await used()).toEqual([router, router, 'openrouter']);
      expect(await service.outsideCompanies()).toEqual(['OpenRouter']);

      // A default voice keeps on the connection that reads with it, and goes once an earlier connection reads again.
      const voice = { provider: 'openrouter', id: 'v', name: 'V' };
      await settings.update({ aiDefaults: { ...(aiDefaults as object), readAloud: { kind: 'automatic', voice } } });
      expect((await turn(router, false)).status).toBe(400);
      expect((await turn(google, true)).status).toBe(200);
      expect((await admin.get('/api/ai/defaults')).json.defaults.readAloud).toEqual({ kind: 'automatic' });
      expect(await used()).toEqual([google, google, 'google']);
      expect((await turn(google, false)).status).toBe(200);
    } finally {
      await settings.update({ aiDefaults });
      for (const id of [google, router]) await admin.request('DELETE', `/api/ai/connections/${id}`);
    }
  });

  it('clears the assistants’ choices that used a removed connection', async () => {
    const model = { connectionId: second, model: 'model-b' };
    const backgroundModel = { connectionId: second, model: 'model-a' };
    expect((await admin.patch(`/api/assistants/${assistantId}`, { model, backgroundModel })).status).toBe(200);
    expect((await admin.request('DELETE', `/api/ai/connections/${first}`)).status).toBe(204);
    // Removing the other connection leaves them.
    expect(await detail()).toMatchObject({ model, backgroundModel });
    // The default went with the first connection: set it again on the second.
    await admin.put('/api/ai/defaults', {
      assistantModel: { connectionId: second, model: 'model-a' },
      backgroundModel: null,
      judgeModel: null,
      dictation: { kind: 'device' },
      readAloud: { kind: 'automatic' },
    });
    expect((await admin.request('DELETE', `/api/ai/connections/${second}`)).status).toBe(204);
    expect(await detail()).toMatchObject({ model: null, backgroundModel: null });
  });
});

describe('the size of a model on the person’s own server', () => {
  let own: string;
  beforeAll(async () => {
    const input = { provider: 'openai-compatible', baseUrl: ai.url, label: 'Own' };
    own = (await admin.post('/api/ai/connections', input)).json.id;
  });
  const size = async () => {
    const view = (await admin.get('/api/ai/connections')).json.find((item: { id: string }) => item.id === own);
    return view.models.find((model: { id: string }) => model.id === 'model-a').contextWindow;
  };
  const counted = () => yana.app.get(AiService).windowOf({ connectionId: own, model: 'model-a' });

  it('is asked once the model answered, gives way to what the admin enters, and is asked anew after a refresh', async () => {
    expect(await size()).toBeNull();
    expect((await counted()).window).toBe(32_000);
    ai.state.loaded = 65_536;
    try {
      const tested = await admin.post('/api/ai/test', { connectionId: own, model: 'model-a' });
      expect(tested.json.ok).toBe(true);
      expect(await size()).toBe(65_536);
      expect((await counted()).window).toBe(65_536);
      const enter = (tokens: number | null) =>
        admin.put(`/api/ai/connections/${own}/window`, { model: 'model-a', tokens });
      await enter(20_000);
      expect((await counted()).window).toBe(20_000);
      await enter(null);
      // A refusal named a smaller limit; the admin then gave the model more room and refreshed the list.
      await yana.app.get(AiService).learnLimit({ connectionId: own, model: 'model-a' }, 8_192);
      expect(await size()).toBe(8_192);
      await admin.post(`/api/ai/connections/${own}/refresh`);
      expect(await size()).toBeNull();
      expect((await counted()).window).toBe(32_000);
      ai.state.loaded = 131_072;
      await admin.post('/api/ai/test', { connectionId: own, model: 'model-a' });
      expect(await size()).toBe(131_072);
    } finally {
      ai.state.loaded = null;
    }
  });
});
