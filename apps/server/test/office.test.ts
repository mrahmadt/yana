import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import type { ChatMessage, FileView } from '@app/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DescribeService } from '../src/files/describe';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

// Word, Excel and PowerPoint files: read by the computer service (here a fake one; the reader itself is tested in
// apps/computers), kept with their text, and used by the assistants like any other file.

const SECRET = 'a-computers-secret-that-is-long-enough';
const INSTRUCTIONS = 'Help me with my papers.';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/office/${name}`, import.meta.url));

const started = async <T extends object>(server: Server, state: T) => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  return Object.assign(state, { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close });
};

type Call = { name: string; args: Record<string, unknown> };
type Asked = { messages: { role: string; content: string }[] };

// A model server that speaks the OpenAI chat API: a reply's request takes the next calls of `script`, then "Done.".
const startFakeAi = () => {
  const state = { script: [] as Call[], replies: [] as Asked[], descriptions: [] as Asked[] };
  const server = createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('content-type', 'application/json');
      return void response.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
    }
    const asked = JSON.parse((await buffer(request)).toString()) as Asked;
    const system = String(asked.messages[0]?.content);
    if (system.includes('says what this file is')) state.descriptions.push(asked);
    const reply = system.includes(INSTRUCTIONS);
    if (reply) state.replies.push(asked);
    const call = reply ? state.script.shift() : undefined;
    const send = (delta: Record<string, unknown>, finish: string | null) =>
      response.write(
        `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'test-model', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
      );
    response.setHeader('content-type', 'text/event-stream');
    if (call) {
      const made = { name: call.name, arguments: JSON.stringify(call.args) };
      const id = `call_${state.replies.length}`;
      send({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: made }] }, null);
      send({}, 'tool_calls');
    } else {
      send({ role: 'assistant', content: 'Done.' }, null);
      send({}, 'stop');
    }
    response.end('data: [DONE]\n\n');
  });
  return started(server, state);
};

// A computer service that reads each file as `answer` says.
const startFakeReader = () => {
  const state = { answer: { status: 200, body: {} as unknown }, got: [] as Buffer[] };
  const server = createServer(async (request: IncomingMessage, response) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (request.headers.authorization !== `Bearer ${SECRET}`) return send(401, null);
    if (request.url !== '/office') return send(200, request.url === '/computers' ? [] : { exists: false });
    expect(request.headers['content-type']).toBe('application/octet-stream');
    state.got.push(await buffer(request));
    expect(Number(request.headers['content-length'])).toBe(state.got.at(-1)?.length);
    send(state.answer.status, state.answer.body);
  });
  return started(server, state);
};

let yana: Yana;
let ai: Awaited<ReturnType<typeof startFakeAi>>;
let reader: Awaited<ReturnType<typeof startFakeReader>>;
let owner: ReturnType<Yana['browser']>;
let spaceId: string;
let assistant: string;
let chat: string;

const reads = (kind: string, text: string) => {
  reader.answer = { status: 200, body: { kind, text } };
};
const upload = (name: string, bytes: Buffer, from: 'files' | 'chat' = 'files') =>
  owner.upload(`/api/assistants/${assistant}/files?from=${from}`, name, bytes);
// A message, and its reply once it has ended.
async function say(
  chatId: string,
  body: Record<string, unknown>,
  chatUrl = `/api/assistants/${assistant}/chat`,
): Promise<ChatMessage> {
  const sent = await owner.post(`/api/chats/${chatId}/messages`, body);
  expect(sent.status, JSON.stringify(sent.json)).toBe(201);
  return vi.waitFor(
    async () => {
      const { messages } = (await owner.get(chatUrl)).json as { messages: ChatMessage[] };
      const last = messages.at(-1);
      expect(last?.role).toBe('assistant');
      expect(last?.status, JSON.stringify(last)).toBe('complete');
      return last as ChatMessage;
    },
    { timeout: 20_000, interval: 50 },
  );
}
const lastAsked = () => JSON.stringify(ai.replies.at(-1)?.messages);

beforeAll(async () => {
  ai = await startFakeAi();
  reader = await startFakeReader();
  yana = await startYana({ COMPUTERS_URL: reader.url, COMPUTERS_SECRET: SECRET });
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  owner = yana.browser();
  await owner.post(
    '/api/auth/sign-up/email',
    { name: 'Omar Haddad', email: 'omar@example.com', password: 'correct horse 1' },
    { 'x-setup-token': new URL(link ?? '').searchParams.get('token') ?? '' },
  );
  await owner.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  const space = (await owner.post('/api/spaces', { name: 'Home', assistantName: 'Nora' })).json;
  spaceId = space.id;
  assistant = space.mainAssistantId;
  await owner.patch(`/api/assistants/${assistant}`, { instructions: INSTRUCTIONS });
  chat = (await owner.get(`/api/assistants/${assistant}/chat`)).json.chatId;
  const connection = await owner.post('/api/ai/connections', {
    provider: 'openai-compatible',
    baseUrl: `${ai.url}/v1`,
  });
  const models = JSON.stringify([{ id: 'test-model', name: 'Test Model', contextWindow: 128_000 }]);
  await yana.db.pool.query('update ai_connections set models = $2::jsonb where id = $1', [connection.json.id, models]);
  await owner.put('/api/ai/defaults', {
    assistantModel: { connectionId: connection.json.id, model: 'test-model' },
    backgroundModel: null,
    judgeModel: null,
    dictation: { kind: 'device' },
    readAloud: { kind: 'automatic' },
  });
}, 180_000);

afterAll(async () => {
  await yana?.close();
  ai?.close();
  reader?.close();
});

beforeEach(() => {
  reader.got = [];
  ai.script = [];
});

describe('an Office file', () => {
  it('is kept with its kind, its text and the same bytes', async () => {
    reads('word', 'Rental contract\u0000\n\nThe late fee is capped at 40 KWD.');
    const bytes = fixture('contract.docx');
    const { status, json } = await upload('contract.docx', bytes);
    expect(status).toBe(201);
    expect(json).toMatchObject({ name: 'contract.docx', kind: 'word', size: bytes.length, pages: null });
    expect(reader.got).toEqual([bytes]);
    const original = await owner.raw('GET', `/api/files/${json.id}/content`);
    expect(original.body.equals(bytes)).toBe(true);
    expect(original.headers['content-type']).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect((await owner.get(`/api/files/${json.id}/text`)).json).toMatchObject({
      kind: 'word',
      text: 'Rental contract\n\nThe late fee is capped at 40 KWD.',
      truncated: false,
    });
    // The same file again: the one kept before, not read again.
    expect((await upload('contract.docx', bytes)).json.id).toBe(json.id);
    expect(reader.got).toHaveLength(1);
  });

  it('is known by its content: a Word file under a name without an ending is kept', async () => {
    reads('word', 'A note.');
    expect((await upload('contract', fixture('contract.docx'))).json).toMatchObject({ name: 'contract', kind: 'word' });
  });

  it('without any text is kept, with the line that says so', async () => {
    const line = '[This file has no text. It may hold only pictures.]';
    reads('powerpoint', line);
    const { json } = await upload('photos.pptx', fixture('trip.pptx'));
    expect((await owner.get(`/api/files/${json.id}/text`)).json.text).toBe(line);
  });

  it('is described from its text, which is not called the whole file', async () => {
    reads('excel', '[Sheet: Budget]\nGroceries\t194');
    const { json } = await upload('described.xlsx', fixture('budget.xlsx'));
    await yana.app.get(DescribeService).settled(assistant);
    const asked = JSON.stringify(ai.descriptions.at(-1)?.messages);
    expect(asked).toContain('You see text taken from the file.');
    expect(asked).toContain('Groceries\\t194');
    const files = (await owner.get(`/api/assistants/${assistant}/files`)).json as FileView[];
    expect(files.find(({ id }) => id === json.id)?.description).toBe('Done.');
  });

  it('is found by words inside it, Arabic too, with its length, and read in parts', async () => {
    reads('powerpoint', `[Slide 1]\nFlights\nNotes: Ask for aisle seats\n${'x'.repeat(9_000)}`);
    const trip = (await upload('trip.pptx', fixture('trip.pptx'))).json;
    reads('excel', '[Sheet: ميزانية]\nمدرسة\t1200');
    const budget = (await upload('budget.xlsx', fixture('budget.xlsx'))).json;

    ai.script = [{ name: 'files_find', args: { query: 'aisle' } }];
    await say(chat, { text: 'Which seats?' });
    expect(lastAsked()).toContain(trip.id);
    expect(lastAsked()).not.toContain(budget.id);
    expect(lastAsked()).toMatch(/\\"chars\\":90\d\d/);

    ai.script = [{ name: 'files_find', args: { query: 'مدرسة' } }];
    await say(chat, { text: 'كم المدرسة؟' });
    const found = JSON.stringify(ai.replies.at(-1)?.messages.at(-1));
    expect(found).toContain(budget.id);
    expect(found).not.toContain(trip.id);

    ai.script = [
      { name: 'file_read', args: { id: trip.id, maxChars: 100 } },
      { name: 'file_read', args: { id: trip.id, offset: 100, maxChars: 100 } },
    ];
    const reply = await say(chat, { text: 'Read it.' });
    expect(reply.tools).toMatchObject([
      { name: 'file_read', status: 'done' },
      { name: 'file_read', status: 'done' },
    ]);
    expect(JSON.stringify(ai.replies.at(-2)?.messages)).toContain('Ask for aisle seats');
  });

  it('goes with the message that it is attached to, and its card names its kind', async () => {
    reads('excel', '[Sheet: March]\nRent\t450');
    const { json } = await upload('march.xlsx', Buffer.concat([fixture('budget.xlsx'), Buffer.from('1')]), 'chat');
    await say(chat, { text: 'How much is the rent?', files: [json.id] });
    expect(lastAsked()).toContain('Rent\\t450');
    const { messages } = (await owner.get(`/api/assistants/${assistant}/chat`)).json as { messages: ChatMessage[] };
    expect(messages.at(-2)?.files).toEqual([{ id: json.id, name: 'march.xlsx', kind: 'excel', version: 1 }]);
  });

  it('is not changed by the assistant', async () => {
    reads('word', 'Rent is 450.');
    const bytes = Buffer.concat([fixture('contract.docx'), Buffer.from('2')]);
    const { json } = await upload('fixed.docx', bytes);
    ai.script = [
      { name: 'file_edit', args: { id: json.id, find: '450', replace: '500' } },
      { name: 'file_write', args: { id: json.id, content: 'Rent is 500.' } },
    ];
    const reply = await say(chat, { text: 'Change the rent.' });
    expect(reply.tools).toMatchObject([
      { name: 'file_edit', status: 'failed' },
      { name: 'file_write', status: 'failed' },
    ]);
    expect(lastAsked().split('Only a text file can be changed: not a picture, a PDF or an Office file.')).toHaveLength(
      3,
    );
    expect((await owner.raw('GET', `/api/files/${json.id}/content`)).body.equals(bytes)).toBe(true);
  });

  it('of a group is read by its members', async () => {
    const member = async (name: string) =>
      (
        await owner.post(`/api/spaces/${spaceId}/assistants`, {
          name,
          personality: null,
          kite: null,
          instructions: INSTRUCTIONS,
          about: '',
        })
      ).json.id;
    const made = await owner.post(`/api/spaces/${spaceId}/groups`, {
      name: 'Trip',
      assistantIds: [await member('Travel'), await member('Money')],
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    reads('excel', '[Sheet: Trip]\nHotel\t320');
    const { json } = await owner.upload(
      `/api/groups/${made.json.id}/files?from=files`,
      'trip.xlsx',
      fixture('budget.xlsx'),
    );
    expect(json.kind).toBe('excel');
    ai.script = [{ name: 'file_read', args: { id: json.id } }];
    await say(made.json.chatId, { text: '@Money What does the hotel cost?' }, `/api/groups/${made.json.id}/chat`);
    expect(lastAsked()).toMatch(/Hotel\\+t320/);
  });
});

describe('an Office file that cannot be read', () => {
  const refused = async (name: string, bytes: Buffer) => {
    const { status, json } = await upload(name, bytes);
    return { status, message: json.message, asked: reader.got.length };
  };

  it('is refused before it is sent when it has a password or is no Office file at all', async () => {
    expect(await refused('locked.docx', fixture('locked.docx'))).toEqual({
      status: 400,
      message: 'This file has a password. Save a copy without the password and add that.',
      asked: 0,
    });
    expect(await refused('broken.docx', Buffer.from([0, 1, 2, 3, 0, 5]))).toEqual({
      status: 400,
      message:
        'This file could not be read. It may be damaged, or have too much in it. Open it in its program, save a copy and add that.',
      asked: 0,
    });
  });

  it('is refused with a line that says why', async () => {
    const bytes = fixture('budget.xlsx');
    reader.answer = { status: 422, body: { error: 'office-broken', message: '' } };
    expect((await refused('a.xlsx', bytes)).message).toContain('It may be damaged');
    reads('excel', 'x');
    expect(await refused('a.docx', bytes)).toMatchObject({
      status: 400,
      message: 'This is an Excel file with the name of a Word file. Rename it to end in .xlsx and add it again.',
    });
    for (const [status, error] of [
      [503, 'image'],
      [502, 'docker'],
    ] as const) {
      reader.answer = { status, body: { error, message: 'x' } };
      expect(await refused('a.xlsx', bytes)).toMatchObject({
        status: 503,
        message: 'Yana can’t read Word, Excel and PowerPoint files right now. Try again in a moment.',
      });
    }
    const files = (await owner.get(`/api/assistants/${assistant}/files`)).json as FileView[];
    expect(files.map(({ name }) => name)).not.toEqual(expect.arrayContaining(['a.xlsx']));
  });

  it('is kept unread when it is of another kind, as one with macros, for the assistant’s computer', async () => {
    reader.answer = { status: 422, body: { error: 'office-kind', message: '' } };
    const { status, json } = await upload('a.xlsm', fixture('budget.xlsx'));
    expect(status, JSON.stringify(json)).toBe(201);
    expect(json).toMatchObject({ name: 'a.xlsm', kind: 'other' });
  });
});
