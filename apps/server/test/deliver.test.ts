import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import type { ChatMessage, FileView } from '@app/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

// A file of the assistant's computer, saved in Files with file_from_computer. The computer service is a fake one here
// (the route itself is tested in apps/computers).

const SECRET = 'a-computers-secret-that-is-long-enough';
const INSTRUCTIONS = 'Help me with my trip.';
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
type Asked = { messages: { role: string; content: string }[]; tools?: { function: { name: string } }[] };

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

// A computer service whose computers hold `files`, by path. One of `wrong` is answered with its line.
const startFakeComputer = () => {
  const state = {
    files: new Map<string, Buffer>(),
    wrong: new Map<string, string>(),
    running: false,
    office: { kind: 'excel', text: '' },
    started: 0,
  };
  const server = createServer(async (request: IncomingMessage, response) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (request.headers.authorization !== `Bearer ${SECRET}`) return send(401, null);
    await buffer(request);
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://x');
    if (pathname === '/office') return send(200, state.office);
    if (pathname === '/status') return send(200, { docker: true, image: true, machine: { cpus: 8, memoryGb: 16 } });
    if (pathname === '/computers') return send(200, []);
    if (pathname.endsWith('/ensure')) {
      state.running = true;
      state.started += 1;
      return send(200, { result: 'made' });
    }
    if (!pathname.endsWith('/content')) return send(200, { exists: true, running: state.running });
    if (!state.running) return send(409, { error: 'asleep', message: 'The computer is not running' });
    const path = searchParams.get('path') ?? '';
    const bytes = state.files.get(path);
    if (!bytes) return send(422, { error: 'file', message: state.wrong.get(path) ?? `${path} does not exist.` });
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length });
    response.end(bytes);
  });
  return started(server, state);
};

let yana: Yana;
let ai: Awaited<ReturnType<typeof startFakeAi>>;
let computer: Awaited<ReturnType<typeof startFakeComputer>>;
let owner: ReturnType<Yana['browser']>;
let spaceId: string;
let assistant: string;
let chat: string;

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
const offered = () => (ai.replies.at(-1)?.tools ?? []).map((tool) => tool.function.name);
const list = async () => (await owner.get(`/api/assistants/${assistant}/files`)).json as FileView[];
const textOf = async (id: string) => (await owner.get(`/api/files/${id}/text`)).json.text as string;
// A reply that saves this file; the call as the page has it.
const save = async (args: Record<string, unknown>) => {
  ai.script = [{ name: 'file_from_computer', args: { description: 'What it is', ...args } }];
  const call = (await say(chat, { text: 'Send it to me.' })).tools[0];
  if (!call) throw new Error('No call');
  return call;
};

beforeAll(async () => {
  ai = await startFakeAi();
  computer = await startFakeComputer();
  yana = await startYana({ COMPUTERS_URL: computer.url, COMPUTERS_SECRET: SECRET });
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
  await owner.patch(`/api/assistants/${assistant}`, { instructions: INSTRUCTIONS, computer: true });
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
  computer?.close();
});

beforeEach(() => {
  ai.script = [];
});

describe('file_from_computer', () => {
  it('saves a file with its description and its card, and wakes the computer for it', async () => {
    computer.files.set('/home/yana/trip.csv', Buffer.from('Item,SAR\nHotel,900\n'));
    const call = await save({ path: '~/trip.csv', description: 'Costs of the  trip' });
    expect(call).toMatchObject({ status: 'done', summary: 'Saved trip.csv', file: { name: 'trip.csv', kind: 'csv' } });
    expect(computer.started).toBe(1);
    const [file] = await list();
    expect(file).toMatchObject({ id: call.file?.id, description: 'Costs of the trip', descriptionBy: 'assistant' });
    expect(await textOf(file?.id ?? '')).toBe('Item,SAR\nHotel,900\n');
    expect(offered()).toContain('file_from_computer');
    expect(lastAsked()).toContain('Giving the person files:');
    expect(lastAsked()).not.toContain('files cannot be made');
  });

  it('asks which file it is when the name is taken, and gives the same file back for the same bytes', async () => {
    const [before] = await list();
    expect(await save({ path: '/home/yana/trip.csv' })).toMatchObject({ status: 'done', file: { id: before?.id } });
    computer.files.set('/home/yana/new/Trip.csv', Buffer.from('Item,SAR\nHotel,950\n'));
    expect(await save({ path: 'new/Trip.csv' })).toMatchObject({ status: 'failed' });
    expect(lastAsked()).toContain(`(id ${before?.id})`);
    expect(await list()).toHaveLength(1);
    expect(await save({ path: 'new/Trip.csv', name: 'second.csv' })).toMatchObject({ status: 'done' });
    expect((await list()).map((file) => file.name).sort()).toEqual(['second.csv', 'trip.csv']);
  });

  it('puts a changed version in the place of its file: the same id, new text and bytes', async () => {
    const before = (await list()).find((file) => file.name === 'trip.csv');
    const id = before?.id ?? '';
    await owner.patch(`/api/files/${id}`, { folder: 'Travel', name: 'Our trip.csv' });
    computer.files.set('/home/yana/trip2.csv', Buffer.from('Item,USD\nRiad,240\n'));
    const call = await save({ path: 'trip2.csv', replaces: id, description: 'Costs in dollars' });
    expect(call).toMatchObject({ status: 'done', file: { id, name: 'Our trip.csv' } });
    expect((await list()).find((file) => file.id === id)).toMatchObject({
      folder: 'Travel',
      description: 'Costs in dollars',
      size: 18,
    });
    expect(await textOf(id)).toBe('Item,USD\nRiad,240\n');
    expect((await owner.raw('GET', `/api/files/${id}/content`)).body.toString()).toBe('Item,USD\nRiad,240\n');
    ai.script = [{ name: 'files_find', args: { query: 'Riad' } }];
    await say(chat, { text: 'Find it.' });
    expect(lastAsked()).toContain(id);
    const matches = async (word: string) =>
      (await yana.db.pool.query('select 1 from file_texts where text like $1', [`%${word}%`])).rowCount;
    expect([await matches('Hotel,900'), await matches('Riad')]).toEqual([0, 1]);
    expect(await list()).toHaveLength(2);
  });

  it('takes an Office file, also as the new version of a file of another kind, which then has its name', async () => {
    computer.office = { kind: 'excel', text: '[Sheet: Costs]\nRiad\t240' };
    computer.files.set('/home/yana/costs.xlsx', fixture('budget.xlsx'));
    const id = (await list()).find((file) => file.name === 'Our trip.csv')?.id;
    const call = await save({ path: 'costs.xlsx', replaces: id });
    expect(call).toMatchObject({ status: 'done', file: { id, name: 'costs.xlsx', kind: 'excel' } });
    const bytes = (await owner.raw('GET', `/api/files/${id}/content`)).body;
    expect(bytes.equals(fixture('budget.xlsx'))).toBe(true);
    // The same bytes again change nothing.
    expect(await save({ path: 'costs.xlsx', replaces: id })).toMatchObject({ status: 'done', file: { id } });
  });

  it('saves nothing that it cannot keep, and tells the model why', async () => {
    const before = await list();
    const refused = async (args: Record<string, unknown>, line: string) => {
      expect(await save(args)).toMatchObject({ status: 'failed' });
      expect(lastAsked()).toContain(line);
    };
    await refused({ path: 'nothing.pdf' }, '/home/yana/nothing.pdf does not exist.');
    computer.files.set('/home/yana/photos.zip', Buffer.from('PK\u0005\u0006'.padEnd(22, '\0'), 'latin1'));
    await refused({ path: 'photos.zip' }, 'Files does not take this kind of file yet');
    await refused({ path: 'second.csv', description: 'Password: lavender' }, 'must not hold a password');
    const other = await owner.post(`/api/spaces/${spaceId}/assistants`, {
      name: 'Money',
      personality: null,
      kite: null,
      instructions: '',
      about: '',
    });
    const theirs = await owner.upload(
      `/api/assistants/${other.json.id}/files?from=files`,
      'theirs.csv',
      Buffer.from('a,b\n'),
    );
    await refused({ path: 'trip2.csv', replaces: theirs.json.id }, 'No file in Files has the id in replaces');
    await refused({ path: 'trip2.csv', name: 'trip.xlsx' }, 'the same ending');
    expect(await textOf(theirs.json.id)).toBe('a,b\n');
    expect(await list()).toEqual(before);
  });

  it('is not offered in a group', async () => {
    const [other] = (await owner.get(`/api/spaces/${spaceId}/assistants`)).json.filter(
      (each: { id: string }) => each.id !== assistant,
    );
    const group = await owner.post(`/api/spaces/${spaceId}/groups`, {
      name: 'Trip',
      assistantIds: [assistant, other.id],
    });
    await say(group.json.chatId, { text: '@Nora Hello' }, `/api/groups/${group.json.id}/chat`);
    expect(offered()).toContain('file_write');
    expect(offered()).not.toContain('file_from_computer');
    expect(lastAsked()).toContain('files cannot be made');
  });

  it('is not offered without a computer, and the guide is as before', async () => {
    await owner.patch(`/api/assistants/${assistant}`, { computer: false });
    await say(chat, { text: 'Hello' });
    expect(offered()).not.toContain('file_from_computer');
    expect(lastAsked()).toContain('files cannot be made');
    await owner.patch(`/api/assistants/${assistant}`, { computer: true });
  });
});
