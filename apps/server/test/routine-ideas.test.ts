import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

// A model server that speaks the OpenAI chat API and answers every request for routine ideas with a new set.
const ai = { asked: [] as string[], broken: false, url: '', server: null as Server | null };
const setOf = (n: number) =>
  [1, 2, 3].map((each) => ({ name: `Task ${n}.${each}`, message: `Do ${n}.${each}.`, time: '08:00' }));
const written = (n: number) => setOf(n).map((idea) => ({ ...idea, kind: 'task', repeat: 'daily' }));
const read = (n: number) => setOf(n).map((idea) => ({ ...idea, work: true, repeat: { kind: 'daily' } }));

let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let spaceId: string;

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
      if (body.includes('ideas for routines')) {
        ai.asked.push(body);
        content = ai.broken ? 'I cannot.' : JSON.stringify({ ideas: written(ai.asked.length) });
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
const ideas = async (id: string) => (await admin.get(`/api/assistants/${id}/routine-ideas`)).json;

describe('ideas for a routine', () => {
  it('are none without AI or instructions, and only for the assistant’s own person', async () => {
    expect(await ideas(await newAssistant('Plan trips.'))).toEqual([]);
    const connection = await admin.post('/api/ai/connections', { provider: 'openai-compatible', baseUrl: ai.url });
    await admin.put('/api/ai/defaults', {
      assistantModel: { connectionId: connection.json.id, model: 'test-model' },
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
    expect((await sara.get(`/api/assistants/${id}/routine-ideas`)).status).toBe(404);
  });

  it('are made at the first opening, kept, and made again when the instructions change', async () => {
    const id = await newAssistant('Plan trips.');
    expect(ai.asked).toHaveLength(0);
    expect(await Promise.all([ideas(id), ideas(id)])).toEqual([read(1), read(1)]);
    await admin.patch(`/api/assistants/${id}`, { name: 'Lina' });
    expect(await ideas(id)).toEqual(read(1));
    expect(ai.asked).toHaveLength(1);

    await admin.patch(`/api/assistants/${id}`, { instructions: 'Help me study.' });
    expect(ai.asked).toHaveLength(1);
    expect(await ideas(id)).toEqual(read(2));
    expect(ai.asked[1]).toContain('Help me study.');
  });

  it('are asked for again after the AI failed', async () => {
    const id = await newAssistant('Water the plants.');
    ai.broken = true;
    expect(await ideas(id)).toEqual([]);
    ai.broken = false;
    expect(await ideas(id)).toEqual(read(ai.asked.length));
  });
});
