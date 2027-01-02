import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FirstIdeas } from '../src/assistants/first-ideas';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

// A model server that speaks the OpenAI chat API and answers every request for ideas with a new set.
const ai = { asked: [] as string[], broken: false, url: '', server: null as Server | null };
const setOf = (n: number) =>
  [1, 2, 3].map((each) => ({ title: `Task ${n}.${each}`, hint: 'What you get', text: `Do ${n}.${each}.` }));

let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let spaceId: string;
let connectionId: string;

beforeAll(async () => {
  ai.server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/v1/models')
      return void response.end(JSON.stringify({ data: [{ id: 'test-model' }, { id: 'own-model' }] }));
    let body = '';
    request.on('data', (part) => {
      body += part;
    });
    request.on('end', () => {
      let content = 'ok';
      if (body.includes('ideas for a person’s first message')) {
        ai.asked.push(body);
        content = ai.broken ? 'I cannot.' : JSON.stringify({ ideas: setOf(ai.asked.length) });
      }
      const said = { id: 'chatcmpl-1', created: 0, model: 'test-model' };
      if (!body.includes('"stream":true'))
        return void response.end(
          JSON.stringify({
            ...said,
            object: 'chat.completion',
            choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          }),
        );
      response.setHeader('content-type', 'text/event-stream');
      const part = { ...said, object: 'chat.completion.chunk' };
      const delta = { role: 'assistant', content };
      response.write(`data: ${JSON.stringify({ ...part, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
      const end = { index: 0, delta: {}, finish_reason: 'stop' };
      response.end(`data: ${JSON.stringify({ ...part, choices: [end] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((resolve) => ai.server?.listen(0, '127.0.0.1', resolve));
  ai.url = `http://127.0.0.1:${(ai.server.address() as AddressInfo).port}/v1`;
  yana = await startYana();
  const token = new URL((await createSetupLink(yana.db.db, PUBLIC_URL)) ?? '').searchParams.get('token') ?? '';
  admin = yana.browser();
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Omar', email: 'admin@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token },
  );
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  spaceId = (await admin.post('/api/spaces', { name: 'Work', assistantName: 'Main' })).json.id;
}, 180_000);

afterAll(async () => {
  ai.server?.closeAllConnections();
  ai.server?.close();
  await yana?.close();
});

const newAssistant = async (instructions: string): Promise<string> =>
  (
    await admin.post(`/api/spaces/${spaceId}/assistants`, {
      name: 'Nora',
      personality: 'calm',
      kite: null,
      instructions,
      about: '',
    })
  ).json.id;
const ideas = async (id: string) => (await admin.get(`/api/assistants/${id}/first-ideas`)).json;

describe('ideas for a first message', () => {
  it('are none without AI or instructions, and only for the assistant’s own person', async () => {
    expect(await ideas(await newAssistant('Plan trips.'))).toEqual([]);
    const connection = await admin.post('/api/ai/connections', { provider: 'openai-compatible', baseUrl: ai.url });
    connectionId = connection.json.id;
    await admin.put('/api/ai/defaults', {
      assistantModel: { connectionId, model: 'test-model' },
      backgroundModel: null,
      judgeModel: null,
      dictation: { kind: 'device' },
      readAloud: { kind: 'automatic' },
    });
    const id = await newAssistant('');
    expect(await ideas(id)).toEqual([]);
    expect(ai.asked).toHaveLength(0);

    await admin.post('/api/people', { name: 'Sara', email: 'sara@example.com', password: 'sara password 1' });
    const sara = yana.browser();
    await sara.post('/api/auth/sign-in/email', { email: 'sara@example.com', password: 'sara password 1' });
    expect((await sara.get(`/api/assistants/${id}/first-ideas`)).status).toBe(404);
  });

  it('are made once when the assistant is made, and again when its instructions change', async () => {
    const id = await newAssistant('Plan trips.');
    await vi.waitFor(() => expect(ai.asked).toHaveLength(1));
    expect(await Promise.all([ideas(id), ideas(id)])).toEqual([setOf(1), setOf(1)]);
    await admin.patch(`/api/assistants/${id}`, { name: 'Lina' });
    expect(await ideas(id)).toEqual(setOf(1));
    expect(ai.asked).toHaveLength(1);

    await admin.patch(`/api/assistants/${id}`, { instructions: 'Help me study.' });
    expect(await ideas(id)).toEqual(setOf(2));
    expect(ai.asked).toHaveLength(2);
    expect(ai.asked[1]).toContain('Help me study.');
    expect(ai.asked[1]).not.toContain('Task 1.1');
    expect(ai.asked[1]).toContain('"model":"test-model"');

    // With a background model of its own, that one makes them.
    await admin.patch(`/api/assistants/${id}`, { backgroundModel: { connectionId, model: 'own-model' } });
    await admin.patch(`/api/assistants/${id}`, { instructions: 'Help me cook.' });
    expect(await ideas(id)).toEqual(setOf(3));
    expect(ai.asked[2]).toContain('"model":"own-model"');
  });

  it('are not made again for a request that read the assistant just before they were saved', async () => {
    const service = yana.app.get(FirstIdeas);
    // None are made in the background here.
    const prepare = vi.spyOn(service, 'prepare').mockResolvedValue();
    const id = await newAssistant('Walk the dog.');
    prepare.mockRestore();
    const before = ai.asked.length;
    const db = (service as unknown as { db: { select(fields: object): unknown } }).db;
    const select = db.select.bind(db) as (fields: object) => { from(t: unknown): { where(w: unknown): unknown } };
    const userId = (await yana.db.pool.query('select user_id from assistants where id = $1', [id])).rows[0].user_id;
    // The first request's read ends; before it goes on, another request makes the ideas and saves them.
    const spy = vi.spyOn(db, 'select').mockImplementationOnce((fields) => ({
      from: (table: unknown) => ({
        where: async (which: unknown) => {
          const rows = await select(fields).from(table).where(which);
          await service.of(userId, id);
          return rows;
        },
      }),
    }));
    expect(await service.of(userId, id)).toEqual(setOf(before + 1));
    spy.mockRestore();
    expect(ai.asked).toHaveLength(before + 1);
  });

  it('are new ones after the chat is cleared, and the earlier ones when the AI fails', async () => {
    const id = await newAssistant('Water the plants.');
    const first = await ideas(id);
    const { chatId } = (await admin.get(`/api/assistants/${id}/chat`)).json;
    const before = ai.asked.length;
    const clear = async () => {
      await yana.db.pool.query(
        "insert into messages (chat_id, role, text, status, created_at) values ($1, 'user', 'Hi', 'complete', now() - interval '2 days')",
        [chatId],
      );
      const path = `/api/chats/${chatId}/reset-messages`;
      const preview = (await admin.get(path)).json;
      expect((await admin.post(path, { ...preview, confirm: true })).status).toBe(200);
    };
    await clear();
    ai.broken = true;
    expect(await ideas(id)).toEqual(first);
    ai.broken = false;
    expect(await ideas(id)).toEqual(setOf(before + 2));
    expect(ai.asked.at(-1)).toContain(first[0].title);
    expect(await ideas(id)).toEqual(setOf(before + 2));
    expect(ai.asked).toHaveLength(before + 2);

    // With messages in the chat, a change of the instructions makes none.
    await yana.db.pool.query(
      "insert into messages (chat_id, role, text, status) values ($1, 'user', 'Hi', 'complete')",
      [chatId],
    );
    await admin.patch(`/api/assistants/${id}`, { instructions: 'Water the garden.' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(ai.asked).toHaveLength(before + 2);
  });
});
