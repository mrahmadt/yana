import { readdirSync, readFileSync, utimesSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import {
  type ChatMessage,
  FILE_MAX_BYTES,
  type FileVersions,
  type FileView,
  type GroupView,
  SAVED_MAX_BYTES,
} from '@app/contracts';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config';
import { FilesService } from '../src/files/files.service';
import { createSetupLink } from '../src/setup/links';
import { CONFIG } from '../src/tokens';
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
  const state = {
    script: [] as Call[],
    replies: [] as Asked[],
    descriptions: [] as Asked[],
    // Who answers an unnamed message to a group, and the requests that asked for it.
    choice: 'Done.',
    choosing: [] as Asked[],
  };
  const server = createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('content-type', 'application/json');
      return void response.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
    }
    const asked = JSON.parse((await buffer(request)).toString()) as Asked;
    const system = String(asked.messages[0]?.content);
    if (system.includes('says what this file is')) state.descriptions.push(asked);
    const choosing = system.includes('You choose which assistants answer');
    if (choosing) state.choosing.push(asked);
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
      send({ role: 'assistant', content: choosing ? state.choice : 'Done.' }, null);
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
    // The copies in ~/Files, by name, and why the next one is refused.
    copies: new Map<string, Buffer>(),
    full: '',
    // The path of a file whose connection breaks in the middle.
    breaks: '',
  };
  const server = createServer(async (request: IncomingMessage, response) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (request.headers.authorization !== `Bearer ${SECRET}`) return send(401, null);
    const sent = await buffer(request);
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://x');
    if (pathname === '/office') return send(200, state.office);
    if (pathname === '/status') return send(200, { docker: true, image: true, machine: { cpus: 8, memoryGb: 16 } });
    if (pathname === '/computers') return send(200, state.running ? [{ assistantId: assistant, running: true }] : []);
    if (pathname.endsWith('/drop')) {
      for (const name of JSON.parse(sent.toString()).names) state.copies.delete(name);
      return send(204, undefined);
    }
    if (pathname.endsWith('/copy')) {
      if (!state.running) return send(409, { error: 'asleep', message: 'The computer is not running' });
      if (state.full) return send(422, { error: 'file', message: state.full });
      const name = searchParams.get('name') ?? '';
      if (/^\.|\//.test(name)) return send(400, undefined);
      state.copies.delete(searchParams.get('old') ?? '');
      expect(sent.length).toBe(Number(searchParams.get('size')));
      state.copies.set(name, sent);
      return send(200, { name });
    }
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
    if (path === state.breaks) return void response.write(bytes.subarray(0, 1000), () => response.destroy());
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

  it('takes an Office file, also as the new version of a file of another kind, which then has its ending', async () => {
    computer.office = { kind: 'excel', text: '[Sheet: Costs]\nRiad\t240' };
    computer.files.set('/home/yana/costs.xlsx', fixture('budget.xlsx'));
    const id = (await list()).find((file) => file.name === 'Our trip.csv')?.id;
    const call = await save({ path: 'costs.xlsx', replaces: id });
    expect(call).toMatchObject({ status: 'done', file: { id, name: 'Our trip.xlsx', kind: 'excel' } });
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

  it('keeps a file that Yana does not read as it is: only for a download', async () => {
    const zip = Buffer.from('PK\u0005\u0006'.padEnd(22, '\0'), 'latin1');
    computer.files.set('/home/yana/صور.zip', zip);
    const { file } = await save({ path: 'صور.zip', description: 'The photos of the trip' });
    expect(file).toMatchObject({ kind: 'other', name: 'صور.zip' });
    expect(lastAsked()).toContain('Yana cannot show it there');
    const id = file?.id ?? '';
    const sent = await owner.raw('GET', `/api/files/${id}/content`);
    expect(sent.body.equals(zip)).toBe(true);
    expect(sent.headers['content-type']).toBe('application/octet-stream');
    expect(Number(sent.headers['content-length'])).toBe(22);
    expect(sent.headers['content-disposition']).toMatch(/^attachment;/);
    expect((await owner.get(`/api/files/${id}/text`)).status).toBe(400);
    expect((await owner.get(`/api/files/${id}/view`)).status).toBe(404);
    ai.script = [
      { name: 'files_find', args: { query: 'photos' } },
      { name: 'file_read', args: { id } },
      { name: 'file_edit', args: { id, find: 'a', replace: 'b' } },
      { name: 'file_share', args: { id } },
    ];
    const calls = (await say(chat, { text: 'Open it.' })).tools;
    expect(calls.map((call) => call.status)).toEqual(['done', 'failed', 'failed', 'done']);
    expect(lastAsked()).toContain('Yana cannot read this file from Files');
    expect((await owner.patch(`/api/files/${id}`, { name: 'photos.zip', folder: 'Trip' })).status).toBe(200);
  });

  it('keeps what is locked, broken or too large to read, and plays a large video', async () => {
    const large = (head: string | Buffer) => Buffer.concat([Buffer.from(head), Buffer.alloc(FILE_MAX_BYTES, 'a')]);
    const kinds: Record<string, [Buffer, string]> = {
      'locked.pdf': [readFileSync(new URL('./fixtures/locked.pdf', import.meta.url)), 'other'],
      'broken.docx': [Buffer.from('PK\u0003\u0004 broken'), 'other'],
      'broken.png': [Buffer.from('\x89PNG\r\n\x1a\nbroken', 'latin1'), 'other'],
      'large.csv': [large('a,b\n'), 'other'],
      'exact.txt': [Buffer.alloc(FILE_MAX_BYTES, 'a'), 'text'],
      'large.mp4': [large(Buffer.from('\0\0\0\x18ftypisom')), 'video'],
    };
    for (const [name, [bytes, kind]] of Object.entries(kinds)) {
      computer.files.set(`/home/yana/${name}`, bytes);
      const { file, status } = await save({ path: name });
      expect([name, status, file?.kind]).toEqual([name, 'done', kind]);
      const sent = await owner.raw('GET', `/api/files/${file?.id}/content`);
      expect([name, sent.body.equals(bytes)]).toEqual([name, true]);
    }
    // One that can be read, with the ending of another: the assistant puts its name right.
    computer.office = { kind: 'excel', text: 'Riad' };
    computer.files.set('/home/yana/wrong.docx', fixture('budget.xlsx'));
    expect(await save({ path: 'wrong.docx' })).toMatchObject({ status: 'failed' });
    expect(lastAsked()).toContain('Rename it to end in .xlsx');
  });

  it('takes 100 MB and not a byte more, and leaves nothing of what broke off', async () => {
    const service = yana.app.get(FilesService);
    const folders = () => readdirSync(yana.app.get<Config>(CONFIG).FILES_DIR).length;
    const before = folders();
    const part = Buffer.alloc(1024 * 1024);
    async function* parts(count: number, more = 0) {
      for (let at = 0; at < count; at += 1) yield part;
      if (more) yield Buffer.alloc(more);
    }
    const received = await service.receive(parts(100));
    expect(received.size).toBe(SAVED_MAX_BYTES);
    await rm(received.folder, { recursive: true });
    await expect(service.receive(parts(100, 1))).rejects.toThrow('larger than 100 MB');
    async function* full() {
      yield part;
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    }
    await expect(service.receive(full())).rejects.toThrow('no room left on the disk');
    computer.files.set('/home/yana/breaks.zip', part);
    computer.breaks = '/home/yana/breaks.zip';
    expect(await save({ path: 'breaks.zip' })).toMatchObject({ status: 'failed' });
    expect(lastAsked()).toContain('Try once more');
    // A name that is taken: what came is not kept either.
    computer.files.set('/home/yana/other/trip2.csv', Buffer.from('x'));
    computer.files.set('/home/yana/other/second.csv', Buffer.from('not the same'));
    expect(await save({ path: 'other/second.csv' })).toMatchObject({ status: 'failed' });
    expect(folders()).toBe(before);
  });

  it('saves a file in the Files of the group where the assistant answers', async () => {
    const [other] = (await owner.get(`/api/spaces/${spaceId}/assistants`)).json.filter(
      (each: { id: string }) => each.id !== assistant,
    );
    const group = await owner.post(`/api/spaces/${spaceId}/groups`, {
      name: 'Trip',
      assistantIds: [assistant, other.id],
    });
    const own = await list();
    computer.files.set('/home/yana/plan.csv', Buffer.from('day,place\n1,Oslo\n'));
    ai.script = [{ name: 'file_from_computer', args: { path: 'plan.csv', description: 'The plan of the trip' } }];
    const reply = await say(group.json.chatId, { text: '@Nora Send the plan' }, `/api/groups/${group.json.id}/chat`);
    expect(offered()).toContain('file_from_computer');
    expect(reply.tools[0]).toMatchObject({ status: 'done', file: { name: 'plan.csv' } });
    const files = (await owner.get(`/api/groups/${group.json.id}/files`)).json as FileView[];
    expect(files.map((file) => file.name)).toEqual(['plan.csv']);
    expect(await list()).toEqual(own);
  });

  it('takes from the person what Yana cannot read, for the assistant to open on its computer', async () => {
    const zip = Buffer.from('PK\u0005\u0006'.padEnd(23, '\0'), 'latin1');
    const upload = (name: string, bytes: Buffer, to = `assistants/${assistant}`) =>
      owner.upload(`/api/${to}/files`, name, bytes);
    const folders = () => readdirSync(yana.app.get<Config>(CONFIG).FILES_DIR).length;
    const use = async () => (await owner.get(`/api/assistants/${assistant}/computer-use`)).json.use;
    const film = Buffer.concat([Buffer.from('\0\0\0\x18ftypisom'), Buffer.alloc(100, 1)]);
    const large = Buffer.alloc(FILE_MAX_BYTES + 1, 'a');

    expect(await use()).toBe('yes');
    const kept = await upload('صور.zip', zip);
    expect([kept.status, kept.json.kind]).toEqual([201, 'other']);
    expect((await upload('film.mp4', film)).json.kind).toBe('video');
    expect((await upload('log.txt', large)).json).toMatchObject({ kind: 'other', size: large.length });
    expect((await upload('all.bin', Buffer.alloc(SAVED_MAX_BYTES))).json.size).toBe(SAVED_MAX_BYTES);
    const before = folders();
    const over = await upload('over.bin', Buffer.alloc(SAVED_MAX_BYTES + 1));
    expect([over.status, over.json.message]).toEqual([400, 'This file is larger than 100 MB.']);
    // One that is damaged or locked is refused with what to do, also here.
    expect((await upload('damaged.docx', Buffer.from('PK\u0003\u0004 broken'))).status).toBe(400);
    const locked = readFileSync(new URL('./fixtures/locked.pdf', import.meta.url));
    expect((await upload('secret.pdf', locked)).status).toBe(400);
    expect(folders()).toBe(before);

    // The model gets its name and the way to open it, never as something it has read; also in a later reply.
    await say(chat, { text: 'What is inside?', files: [kept.json.id] });
    expect(lastAsked()).toContain(`صور.zip (id ${kept.json.id}), 1 KB`);
    expect(lastAsked()).toContain('take it to your computer with file_to_computer');
    await say(chat, { text: 'And now?' });
    expect(lastAsked()).toContain(`صور.zip (id ${kept.json.id}), 1 KB`);

    // Refused with the computer off, when the page is told that turning it on would help.
    await owner.patch(`/api/assistants/${assistant}`, { computer: false });
    expect(await use()).toBe('off');
    // `صور.zip`: kept before.
    for (const [name, bytes] of [
      ['صور.zip', zip],
      ['new.zip', Buffer.concat([zip, zip])],
      ['new.txt', Buffer.alloc(FILE_MAX_BYTES + 1, 'b')],
    ] as const)
      expect((await upload(name, bytes)).json).toMatchObject({ statusCode: 400, error: 'computer-off' });
    await say(chat, { text: 'Look again.' });
    expect(lastAsked()).toContain('cannot use now. Say that it needs your computer');
    // Once it was opened there, what was said of it stands.
    await owner.patch(`/api/assistants/${assistant}`, { computer: true });
    ai.script = [{ name: 'file_to_computer', args: { id: kept.json.id } }];
    await say(chat, { text: 'Open it.' });
    await owner.patch(`/api/assistants/${assistant}`, { computer: false });
    await say(chat, { text: 'Are you sure?' });
    expect(lastAsked()).toContain('You took it there earlier in this chat');
    computer.copies.clear();
    await owner.patch(`/api/assistants/${assistant}`, { computer: true });
    expect(folders()).toBe(before);

    // Not to another person's assistant.
    const stranger = yana.browser();
    const mira = { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' };
    expect((await stranger.upload(`/api/assistants/${assistant}/files`, 'a.zip', zip)).status).toBe(401);
    await owner.post('/api/people', mira);
    await stranger.post('/api/auth/sign-in/email', { email: mira.email, password: mira.password });
    expect((await stranger.upload(`/api/assistants/${assistant}/files`, 'a.zip', zip)).status).toBe(404);
  });

  it('takes such a file in a group for the member that has a computer', async () => {
    const zip = (size: number) => Buffer.from('PK\u0005\u0006'.padEnd(size, '\0'), 'latin1');
    const about = { personality: null, kite: null, instructions: INSTRUCTIONS, about: '' };
    const made = await owner.post(`/api/spaces/${spaceId}/assistants`, { name: 'Budget', ...about });
    const budget = made.json.id as string;
    // A new assistant may have its computer on.
    await owner.patch(`/api/assistants/${budget}`, { computer: false });
    const group = (
      await owner.post(`/api/spaces/${spaceId}/groups`, { name: 'Zip', assistantIds: [budget, assistant] })
    ).json as GroupView;
    const base = `/api/groups/${group.id}`;
    const use = async () => (await owner.get(`${base}/computer-use`)).json.use;
    const upload = (name: string, bytes: Buffer) => owner.upload(`${base}/files`, name, bytes);
    const ask = (text: string, files?: string[]) => say(group.chatId, { text, files }, `${base}/chat`);
    computer.copies.clear();

    expect(await use()).toBe('yes');
    const kept = await upload('photos.zip', zip(30));
    expect([kept.status, kept.json.kind]).toEqual([201, 'other']);
    expect((await upload('long.txt', Buffer.alloc(FILE_MAX_BYTES + 1, 'c'))).json.kind).toBe('other');

    // Names no one: the member that can open it answers, though the other one comes first in the group.
    ai.script = [{ name: 'file_to_computer', args: { id: kept.json.id } }];
    const opened = await ask('What is inside?', [kept.json.id]);
    expect(opened.assistantId).toBe(assistant);
    expect(opened.tools).toMatchObject([{ name: 'file_to_computer', status: 'done' }]);
    expect([...computer.copies.keys()]).toEqual(['photos.zip']);

    // A member without a computer knows that the other one opened it, and says of a new one that it cannot.
    expect((await ask('@Budget is that right?')).assistantId).toBe(budget);
    expect(lastAsked()).toContain('Another assistant of this group opened it on its own computer');
    const second = await upload('second.zip', zip(31));
    expect((await ask('@Budget open this', [second.json.id])).assistantId).toBe(budget);
    expect(lastAsked()).toContain('cannot use now. Say that it needs your computer');

    // Two members can: Yana chooses among them only, and reads the others' replies by their names.
    const third = await owner.post(`/api/spaces/${spaceId}/assistants`, { name: 'Archive', ...about });
    const archive = third.json.id as string;
    await owner.patch(`/api/assistants/${archive}`, { computer: true });
    await owner.patch(base, { assistantIds: [budget, assistant, archive] });
    ai.choice = 'Archive';
    ai.choosing.length = 0;
    expect((await ask('And in this one?', [second.json.id])).assistantId).toBe(archive);
    ai.choice = 'Done.';
    const asked = JSON.stringify(ai.choosing.at(-1)?.messages);
    expect(asked).toContain('Archive');
    expect(asked).toContain('Budget');
    expect(asked).not.toContain('- Budget');
    await owner.patch(base, { assistantIds: [budget, assistant] });
    expect((await ask('@Budget thanks')).assistantId).toBe(budget);

    // Without any computer on: refused, and one kept before goes to the member that answered last.
    await owner.patch(`/api/assistants/${assistant}`, { computer: false });
    expect(await use()).toBe('no');
    const refused = await upload('third.zip', zip(32));
    expect([refused.status, refused.json.error]).toEqual([400, 'Bad Request']);
    expect((await ask('And this?', [second.json.id])).assistantId).toBe(budget);
    await owner.patch(`/api/assistants/${assistant}`, { computer: true });
    computer.copies.clear();
    expect((await yana.browser().get(`${base}/computer-use`)).status).toBe(401);
  });

  it.each(['a group', 'an assistant'])('deletes a space in which %s has replied; its usage stays', async (who) => {
    // A restore from a backup makes the keys in another order, in which PostgreSQL follows this one late.
    if (who === 'an assistant')
      await yana.db.pool.query(`alter table chats drop constraint chats_assistant_id_assistants_id_fk,
        add constraint chats_assistant_id_assistants_id_fk foreign key (assistant_id) references assistants on delete cascade`);
    const space = (await owner.post('/api/spaces', { name: 'Trip', assistantName: 'Guide' })).json;
    let path = `/api/assistants/${space.mainAssistantId}/chat`;
    if (who === 'a group') {
      const cook = await owner.post(`/api/spaces/${space.id}/assistants`, {
        name: 'Cook',
        personality: null,
        kite: null,
        instructions: '',
        about: '',
      });
      const assistantIds = [space.mainAssistantId, cook.json.id];
      path = `/api/groups/${(await owner.post(`/api/spaces/${space.id}/groups`, { name: 'Trip', assistantIds })).json.id}/chat`;
    }
    await say((await owner.get(path)).json.chatId, { text: '@Guide Hello' }, path);
    const used = await vi.waitFor(async () => {
      const found = await yana.db.pool.query('select id from ai_usage where space_id = $1', [space.id]);
      expect(found.rowCount).toBeGreaterThan(0);
      return found.rows.map((row) => row.id);
    });
    expect((await owner.request('DELETE', `/api/spaces/${space.id}`)).status).toBe(204);
    const left = await yana.db.pool.query('select space_id, assistant_id, chat_id from ai_usage where id = any($1)', [
      used,
    ]);
    expect(left.rows).toEqual(used.map(() => ({ space_id: null, assistant_id: null, chat_id: null })));
  });

  it('lists the files of a space with whose they are, for its own person only', async () => {
    const home = (await owner.post('/api/spaces', { name: 'Home', assistantName: 'Guide' })).json;
    const cook = await owner.post(`/api/spaces/${home.id}/assistants`, {
      name: 'Cook',
      personality: null,
      kite: null,
      instructions: '',
      about: '',
    });
    const assistantIds = [home.mainAssistantId, cook.json.id];
    const group = await owner.post(`/api/spaces/${home.id}/groups`, { name: 'Dinner', assistantIds });
    const add = async (to: string, name: string) =>
      expect((await owner.upload(`/api/${to}/files?from=files`, name, Buffer.from(name))).status).toBe(201);
    await add(`assistants/${home.mainAssistantId}`, 'route.txt');
    await add(`assistants/${cook.json.id}`, 'soup.txt');
    await add(`groups/${group.json.id}`, 'menu.txt');
    const path = `/api/spaces/${home.id}/files`;
    const listed = (await owner.get(path)).json as {
      name: string;
      assistantId: string | null;
      groupId: string | null;
    }[];
    expect(listed.map(({ name, assistantId, groupId }) => [name, assistantId, groupId])).toEqual([
      ['menu.txt', null, group.json.id],
      ['soup.txt', cook.json.id, null],
      ['route.txt', home.mainAssistantId, null],
    ]);
    const elsewhere = (await owner.get(`/api/spaces/${spaceId}/files`)).json as { name: string }[];
    expect(elsewhere.map(({ name }) => name)).not.toContain('soup.txt');

    const zaid = { name: 'Zaid', email: 'zaid@example.com', password: 'correct horse 3' };
    await owner.post('/api/people', zaid);
    const other = yana.browser();
    expect((await other.get(path)).status).toBe(401);
    await other.post('/api/auth/sign-in/email', { email: zaid.email, password: zaid.password });
    expect((await other.get(path)).status).toBe(404);
  });

  it('leaves nothing of an upload that breaks off', async () => {
    const folders = () => readdirSync(yana.app.get<Config>(CONFIG).FILES_DIR).length;
    const before = folders();
    const url = new URL(`${yana.url}/api/assistants/${assistant}/files`);
    const request = httpRequest(url, {
      method: 'POST',
      headers: {
        cookie: owner.cookie(),
        'content-type': 'application/octet-stream',
        'x-file-name': 'half.zip',
        'content-length': 50_000_000,
      },
    });
    request.on('error', () => {});
    request.write(Buffer.alloc(1_000_000));
    await vi.waitFor(() => expect(folders()).toBe(before + 1), { timeout: 5000 });
    request.destroy();
    await vi.waitFor(() => expect(folders()).toBe(before), { timeout: 5000 });
  });

  it('is not offered without a computer, and the guide is as before', async () => {
    await owner.patch(`/api/assistants/${assistant}`, { computer: false });
    await say(chat, { text: 'Hello' });
    expect(offered()).not.toContain('file_from_computer');
    expect(lastAsked()).toContain('files cannot be made');
    await owner.patch(`/api/assistants/${assistant}`, { computer: true });
  });
});

// A changed file: the version before it is kept, and the person can go back to it.
describe('the versions of a file', () => {
  const versions = async (id: string) => (await owner.get(`/api/files/${id}/versions`)).json as FileVersions;
  const text = async (id: string, version?: number) =>
    (await owner.get(`/api/files/${id}/text${version ? `?version=${version}` : ''}`)).json.text as string;
  const upload = async (name: string, content: string | Buffer) =>
    (await owner.upload(`/api/assistants/${assistant}/files?from=files`, name, Buffer.from(content))).json as FileView;
  // One reply that makes these calls, in order.
  const reply = async (...calls: Call[]) => {
    ai.script = calls;
    return say(chat, { text: 'Change it.' });
  };
  const write = (id: string, content: string): Call => ({ name: 'file_write', args: { id, content } });
  const restore = (id: string, version: number) => owner.post(`/api/files/${id}/restore`, { version });
  const cards = async (id: string) =>
    ((await owner.get(`/api/assistants/${assistant}/chat`)).json.messages as ChatMessage[])
      .flatMap((message) => [...(message.files ?? []), ...message.tools.flatMap((call) => call.file ?? [])])
      .filter((file) => file.id === id)
      .map((file) => [file.version, file.was]);
  const filesDir = () => yana.app.get<Config>(CONFIG).FILES_DIR;
  const onDisk = (id: string) =>
    readdirSync(`${filesDir()}/${id}`, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);

  it('keeps the original that the person added, however often it is changed', async () => {
    const { id } = await upload('cv.md', 'one');
    expect(await versions(id)).toMatchObject({ now: { version: 1, original: true }, kept: null });
    expect((await reply(write(id, 'two'))).tools[0]).toMatchObject({ status: 'done', file: { id, version: 2 } });
    await reply(write(id, 'three'));
    expect(lastAsked()).toContain('An earlier version is kept');
    await reply({ name: 'file_edit', args: { id, find: 'three', replace: 'four' } });
    expect(await versions(id)).toMatchObject({
      now: { version: 4, changedBy: 'Nora', original: false, restoredAt: null },
      kept: { version: 1, original: true, changedAt: null },
    });
    expect([await text(id), await text(id, 4), await text(id, 1)]).toEqual(['four', 'four', 'one']);
    expect((await owner.raw('GET', `/api/files/${id}/content?version=1`)).body.toString()).toBe('one');
    expect((await owner.get(`/api/files/${id}/text?version=3`)).status).toBe(410);
    expect(await cards(id)).toEqual([
      [4, 'gone'],
      [4, 'gone'],
      [4, undefined],
    ]);
    expect((await list()).find((file) => file.id === id)).toMatchObject({ version: 4, changed: true });
    expect(onDisk(id)).toHaveLength(2);
    // The model finds and reads the present content only.
    await reply({ name: 'files_find', args: { query: 'four' } });
    expect(lastAsked()).toContain(id);
  });

  it('goes back and forth with Restore, and tells the assistant once before it writes over it', async () => {
    const { id } = await upload('plan.md', 'mine');
    await reply(write(id, 'hers'));
    expect((await restore(id, 1)).json).toMatchObject({
      now: { version: 1, original: true, restoredAt: expect.any(String) },
      kept: { version: 2, changedBy: 'Nora' },
    });
    expect([await text(id), await text(id, 2)]).toEqual(['mine', 'hers']);
    expect(await cards(id)).toEqual([[2, 'undone']]);
    // A second press of the same button changes nothing.
    expect((await restore(id, 1)).status).toBe(409);
    await restore(id, 2);
    expect(await text(id)).toBe('hers');
    await restore(id, 1);
    expect((await reply(write(id, 'hers again'))).tools[0]).toMatchObject({ status: 'failed' });
    expect(lastAsked()).toContain('The person restored another version');
    expect(await text(id)).toBe('mine');
    await reply(write(id, 'hers again'));
    expect(await versions(id)).toMatchObject({ now: { version: 3, restoredAt: null }, kept: { version: 1 } });
    // A part changed in place works on the text as it is now, and is not stopped; the next whole text still is.
    await restore(id, 1);
    await reply({ name: 'file_edit', args: { id, find: 'mine', replace: 'ours' } });
    expect([await text(id), await text(id, 1)]).toEqual(['ours', 'mine']);
    expect((await reply(write(id, 'from memory'))).tools[0]).toMatchObject({ status: 'failed' });
    expect(onDisk(id)).toHaveLength(2);
  });

  it('counts what one reply writes as one change, and the same words as none', async () => {
    const made = await reply({ name: 'file_write', args: { name: 'note.md', description: 'A note', content: 'a' } });
    const id = made.tools[0]?.file?.id ?? '';
    await reply(write(id, 'a'));
    expect(await versions(id)).toMatchObject({ now: { version: 1, original: false }, kept: null });
    await reply(write(id, 'b'), write(id, 'c'), { name: 'file_edit', args: { id, find: 'c', replace: 'd' } });
    expect(await versions(id)).toMatchObject({ now: { version: 2 }, kept: { version: 1, original: false } });
    expect([await text(id), await text(id, 1)]).toEqual(['d', 'a']);
    // A file of the assistant's own: the one before the newest, not the first.
    await reply(write(id, 'e'));
    expect([await text(id), await text(id, 2)]).toEqual(['e', 'd']);
  });

  it('keeps a file of another kind with its name, copies and description, and gives them back', async () => {
    const { id } = await upload('sheet.csv', 'Item,SAR\nHotel,900\n');
    await owner.patch(`/api/files/${id}`, { name: 'Trip costs.csv', description: 'Mine' });
    computer.office = { kind: 'excel', text: '[Sheet: Costs]\nRiad\t240' };
    computer.files.set('/home/yana/sheet2.xlsx', fixture('budget.xlsx'));
    const call = await save({ path: 'sheet2.xlsx', replaces: id, description: 'As a sheet' });
    expect(call.file).toMatchObject({ id, kind: 'excel', name: 'Trip costs.xlsx', version: 2 });
    expect((await versions(id)).kept).toMatchObject({ name: 'Trip costs.csv', kind: 'csv' });
    await restore(id, 1);
    expect((await list()).find((file) => file.id === id)).toMatchObject({
      name: 'Trip costs.csv',
      kind: 'csv',
      description: 'Mine',
      descriptionBy: 'person',
    });
    expect(await text(id)).toBe('Item,SAR\nHotel,900\n');
    const kept = (await owner.raw('GET', `/api/files/${id}/content?version=2`)).body;
    expect(kept.equals(fixture('budget.xlsx'))).toBe(true);
    expect(await text(id, 2)).toContain('Riad');
    await restore(id, 2);
    expect((await list()).find((file) => file.id === id)).toMatchObject({ name: 'Trip costs.xlsx', kind: 'excel' });
  });

  it('puts a file that Yana does not read in the place of a text, and back', async () => {
    const { id } = await upload('bundle.md', 'mine');
    const zip = Buffer.from('PK\u0005\u0006'.padEnd(22, '\0'), 'latin1');
    computer.files.set('/home/yana/bundle.zip', zip);
    expect((await save({ path: 'bundle.zip', replaces: id })).file).toMatchObject({
      kind: 'other',
      name: 'bundle.zip',
    });
    expect((await owner.raw('GET', `/api/files/${id}/content`)).body.equals(zip)).toBe(true);
    expect([(await owner.get(`/api/files/${id}/text`)).status, await text(id, 1)]).toEqual([400, 'mine']);
    await restore(id, 1);
    expect(await text(id)).toBe('mine');
    expect((await owner.raw('GET', `/api/files/${id}/content?version=2`)).body.equals(zip)).toBe(true);
    expect(onDisk(id)).toHaveLength(2);
  });

  it('keeps the pages and the pictures of each version', async () => {
    const pdf = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
    const { id } = await upload('paper.pdf', pdf('three.pdf'));
    const before = await text(id);
    const picture = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#2050c0' } })
      .png()
      .toBuffer();
    computer.files.set('/home/yana/paper.png', picture);
    expect((await save({ path: 'paper.png', replaces: id })).file).toMatchObject({ kind: 'image', name: 'paper.png' });
    expect((await owner.get(`/api/files/${id}/text`)).status).toBe(400);
    expect(await text(id, 1)).toBe(before);
    expect((await owner.raw('GET', `/api/files/${id}/view?version=1`)).body.equals(pdf('three.pdf'))).toBe(true);
    expect((await owner.get(`/api/files/${id}/view`)).status).toBe(404);
    const thumbnail = async (query: string) => (await owner.raw('GET', `/api/files/${id}/thumbnail${query}`)).body;
    expect((await thumbnail('?version=1')).equals(await thumbnail(''))).toBe(false);
    await restore(id, 1);
    expect(await text(id)).toBe(before);
    expect((await owner.raw('GET', `/api/files/${id}/sized?version=2`)).status).toBe(200);
  });

  it('plays each version of a video', async () => {
    const video = (words: string) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftypisom\0\0\0${words}`)]);
    computer.files.set('/home/yana/kite.mp4', video('one'));
    computer.files.set('/home/yana/kite2.mp4', video('two'));
    const id = (await save({ path: 'kite.mp4' })).file?.id ?? '';
    expect((await save({ path: 'kite2.mp4', replaces: id })).file).toMatchObject({ kind: 'video', name: 'kite.mp4' });
    const played = async (query = '') => (await owner.raw('GET', `/api/files/${id}/play${query}`)).body.toString();
    expect([await played(), await played('?version=1')]).toEqual([
      expect.stringContaining('two'),
      expect.stringContaining('one'),
    ]);
  });

  it('refuses a Restore onto a file with the same name and content, and one of another person', async () => {
    const { id } = await upload('same.md', 'first');
    await reply(write(id, 'second'));
    await upload('same.md', 'first');
    const refused = await restore(id, 1);
    expect([refused.status, refused.json.message]).toEqual([409, expect.stringContaining('the same name and content')]);
    expect(await text(id)).toBe('second');
    const stranger = yana.browser();
    expect((await stranger.get(`/api/files/${id}/versions`)).status).toBe(401);
    expect((await stranger.post(`/api/files/${id}/restore`, { version: 1 })).status).toBe(401);
  });

  it('keeps both versions through the sweep, one whole change of two at once, and deletes both with the file', async () => {
    const { id } = await upload('sweep.md', 'first');
    const files = yana.app.get(FilesService);
    const { rows } = await yana.db.pool.query('select user_id from files where id = $1', [id]);
    const by = (replyId: string) => ({ assistantId: assistant, replyId });
    const [a, b] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
    await Promise.all([
      files.rewrite(rows[0].user_id, id, { assistantId: assistant }, 'by a', by(a)),
      files.rewrite(rows[0].user_id, id, { assistantId: assistant }, 'by b', by(b)),
    ]);
    const now = await text(id);
    expect(['by a', 'by b']).toContain(now);
    expect(await versions(id)).toMatchObject({ now: { version: 3 }, kept: { version: 1 } });
    // Written and corrected in the same reply: there was nothing before it.
    const owned = { assistantId: assistant };
    const fresh = await files.write(rows[0].user_id, owned, 'fresh.md', 'draft', 'Fresh', by(a));
    await files.rewrite(rows[0].user_id, fresh.id, owned, 'better', by(a));
    expect(await versions(fresh.id)).toMatchObject({ now: { version: 1, original: false }, kept: null });
    utimesSync(`${filesDir()}/${id}`, new Date(0), new Date(0));
    await files.sweep();
    const body = async (version: number) =>
      (await owner.raw('GET', `/api/files/${id}/content?version=${version}`)).body.toString();
    expect([await body(3), await body(1)]).toEqual([now, 'first']);
    // A change that fails leaves the file and its folder as they were.
    const before = onDisk(id);
    await yana.db.pool.query('alter table file_versions add constraint no_change check (version < 0) not valid');
    const own = await reply({ name: 'file_write', args: { name: 'own.md', description: 'Own', content: 'x' } });
    const ownId = own.tools[0]?.file?.id ?? '';
    expect((await reply(write(ownId, 'y'))).tools[0]).toMatchObject({ status: 'failed' });
    await yana.db.pool.query('alter table file_versions drop constraint no_change');
    expect([await text(ownId), onDisk(ownId).length, onDisk(id)]).toEqual(['x', 1, before]);
    await owner.raw('DELETE', `/api/files/${id}`);
    expect(readdirSync(filesDir())).not.toContain(id);
    expect((await yana.db.pool.query('select 1 from file_versions where file_id = $1', [id])).rowCount).toBe(0);
  });

  it('works for the files of a group, and says which assistant changed it', async () => {
    const [group] = (await owner.get(`/api/spaces/${spaceId}/groups`)).json;
    const url = `/api/groups/${group.id}`;
    const { id } = (await owner.upload(`${url}/files?from=files`, 'group.md', Buffer.from('ours'))).json;
    ai.script = [write(id, 'changed')];
    await say(group.chatId, { text: '@Nora Change it' }, `${url}/chat`);
    expect(await versions(id)).toMatchObject({ now: { version: 2, changedBy: 'Nora' }, kept: { original: true } });
    expect((await restore(id, 1)).status).toBe(200);
    expect(await text(id)).toBe('ours');
  });
});

// A file added in the message box is in Files only once its message is sent.
describe('a file that waits in the message box', () => {
  const upload = async (name: string, from: 'chat' | 'files' = 'chat', base = `/api/assistants/${assistant}`) =>
    (await owner.upload(`${base}/files?from=${from}`, name, Buffer.from(`About ${name}`))).json as FileView;
  const names = async (base: string) =>
    ((await owner.get(`${base}/files`)).json as FileView[]).map((file) => file.name);
  const takeOff = async (id: string) => (await owner.raw('DELETE', `/api/files/${id}/unsent`)).status;
  const there = async (id: string) => (await owner.raw('GET', `/api/files/${id}/content`)).status === 200;
  const filesDir = () => yana.app.get<Config>(CONFIG).FILES_DIR;

  it('is in no list and no search until it is sent, and × deletes it', async () => {
    const own = `/api/assistants/${assistant}`;
    const waits = await upload('unsent-plan.txt');
    // The box shows it.
    expect(await there(waits.id)).toBe(true);
    expect(await names(own)).not.toContain('unsent-plan.txt');
    expect(await names(`/api/spaces/${spaceId}`)).not.toContain('unsent-plan.txt');
    await upload('unsent-plan-of-files.txt', 'files');
    ai.script = [{ name: 'files_find', args: { query: 'unsent-plan' } }];
    await say(chat, { text: 'Find my plan.' });
    expect(lastAsked()).toContain('unsent-plan-of-files.txt');
    expect(lastAsked()).not.toContain('unsent-plan.txt');

    expect(await takeOff(waits.id)).toBe(204);
    expect(await there(waits.id)).toBe(false);
    expect(readdirSync(filesDir())).not.toContain(waits.id);

    const sent = await upload('sent-plan.txt');
    await say(chat, { text: 'Read it.', files: [sent.id] });
    expect(await names(own)).toContain('sent-plan.txt');
    expect(await names(`/api/spaces/${spaceId}`)).toContain('sent-plan.txt');
    // Attached again and taken off: it is in Files, and stays.
    expect((await upload('sent-plan.txt')).id).toBe(sent.id);
    expect(await takeOff(sent.id)).toBe(204);
    expect(await there(sent.id)).toBe(true);
  });

  it('comes into Files when it is added there too', async () => {
    const waits = await upload('both.txt');
    expect((await upload('both.txt', 'files')).id).toBe(waits.id);
    expect(await names(`/api/assistants/${assistant}`)).toContain('both.txt');
    await takeOff(waits.id);
    expect(await there(waits.id)).toBe(true);
  });

  it('is the same in a group', async () => {
    const about = { personality: null, kite: null, instructions: INSTRUCTIONS, about: '' };
    const other = (await owner.post(`/api/spaces/${spaceId}/assistants`, { name: 'Omar', ...about })).json.id;
    const made = await owner.post(`/api/spaces/${spaceId}/groups`, { name: 'Box', assistantIds: [assistant, other] });
    const group = made.json as GroupView;
    const base = `/api/groups/${group.id}`;
    const gone = await upload('group-gone.txt', 'chat', base);
    const sent = await upload('group-sent.txt', 'chat', base);
    expect(await names(base)).not.toContain('group-sent.txt');
    await takeOff(gone.id);
    expect(await there(gone.id)).toBe(false);
    await say(group.chatId, { text: '@Nora Read it', files: [sent.id] }, `${base}/chat`);
    expect(await names(base)).toContain('group-sent.txt');
  });

  it('goes by itself after a week; one that was sent stays', async () => {
    const old = await upload('old.txt');
    const recent = await upload('recent.txt');
    const sent = await upload('sent-long-ago.txt');
    await say(chat, { text: 'Read it.', files: [sent.id] });
    await yana.db.pool.query(`update files set created_at = now() - interval '8 days' where id = any($1)`, [
      [old.id, sent.id],
    ]);
    utimesSync(`${filesDir()}/${old.id}`, new Date(0), new Date(0));
    await yana.app.get(FilesService).sweep();
    expect([await there(old.id), await there(recent.id), await there(sent.id)]).toEqual([false, true, true]);
    expect(readdirSync(filesDir())).not.toContain(old.id);
  });

  it('is not taken off by another person', async () => {
    const waits = await upload('mine.txt');
    expect((await yana.browser().raw('DELETE', `/api/files/${waits.id}/unsent`)).status).toBe(401);
    const stranger = yana.browser();
    const sara = { name: 'Sara', email: 'sara@example.com', password: 'correct horse 3' };
    await owner.post('/api/people', sara);
    const signedIn = await stranger.post('/api/auth/sign-in/email', { email: sara.email, password: sara.password });
    expect(signedIn.status).toBe(200);
    expect((await stranger.raw('DELETE', `/api/files/${waits.id}/unsent`)).status).toBe(204);
    expect(await there(waits.id)).toBe(true);
  });
});

describe('file_to_computer', () => {
  const upload = async (name: string, bytes: Buffer) =>
    (await owner.upload(`/api/assistants/${assistant}/files?from=files`, name, bytes)).json.id as string;
  const bring = async (id: string) => {
    ai.script = [{ name: 'file_to_computer', args: { id } }];
    return (await say(chat, { text: 'Make it a PDF.' })).tools[0];
  };

  it('copies a file of Files to a woken computer, its newest version when taken again', async () => {
    const id = await upload('contract.txt', Buffer.from('Version one'));
    await yana.db.pool.query('update files set last_used_at = null where id = $1', [id]);
    computer.running = false;
    expect(await bring(id)).toMatchObject({ status: 'done', summary: 'Took contract.txt to the computer' });
    expect(computer.running).toBe(true);
    expect(computer.copies.get('contract.txt')?.toString()).toBe('Version one');
    expect(lastAsked()).toContain('/home/yana/Files/contract.txt');
    expect(lastAsked()).toContain('take it to your computer with file_to_computer');
    const file = (await list()).find((each) => each.id === id);
    expect(file?.lastUsedAt).not.toBeNull();
    ai.script = [{ name: 'file_write', args: { id, content: 'Version two' } }];
    await say(chat, { text: 'Change it.' });
    await owner.patch(`/api/files/${id}`, { name: 'deal.txt' });
    await bring(id);
    const other = await upload('x.txt', Buffer.from('x'));
    await owner.patch(`/api/files/${other}`, { name: 'Invoice 12/2026.txt' });
    expect((await bring(other))?.status).toBe('done');
    expect(computer.copies.delete('Invoice 12_2026.txt')).toBe(true);
    expect([...computer.copies].map(([name, bytes]) => [name, bytes.toString()])).toEqual([
      ['deal.txt', 'Version two'],
    ]);
  });

  it('says why a file did not get there', async () => {
    const id = await upload('plan.txt', Buffer.from('Plan'));
    computer.full = 'The file could not be put on the computer: No space left on device.';
    expect(await bring(id)).toMatchObject({ status: 'failed', summary: 'Couldn’t take plan.txt to the computer' });
    expect(lastAsked()).toContain('No space left on device');
    computer.full = '';
    expect(await bring(spaceId)).toMatchObject({ status: 'failed', summary: 'Couldn’t take a file to the computer' });
  });

  it('removes a copy when its file is deleted, after 7 days, and as a sleeping computer starts', async () => {
    const [gone, old, kept] = [
      await upload('gone.txt', Buffer.from('1')),
      await upload('old.txt', Buffer.from('2')),
      await upload('kept.txt', Buffer.from('3')),
    ];
    for (const id of [gone, old, kept]) await bring(id);
    await owner.raw('DELETE', `/api/files/${gone}`);
    await vi.waitFor(() => expect(computer.copies.has('gone.txt')).toBe(false));
    expect(computer.copies.has('old.txt')).toBe(true);
    // Asleep: removed at its next start.
    computer.running = false;
    await yana.db.pool.query("update computer_copies set taken_at = now() - interval '8 days' where file_id = $1", [
      old,
    ]);
    const again = await upload('again.txt', Buffer.from('4'));
    await bring(again);
    expect(computer.copies.has('old.txt')).toBe(false);
    expect(computer.copies.has('kept.txt')).toBe(true);
    const rows = await yana.db.pool.query('select file_id from computer_copies where file_id = any($1)', [
      [gone, old, kept],
    ]);
    expect(rows.rows).toEqual([{ file_id: kept }]);
  });
});

describe('in a routine', () => {
  const run = async (script: Call[], extra: Record<string, unknown> = {}) => {
    const path = `/api/assistants/${assistant}/routines`;
    const made = await owner.post(path, { kind: 'work', name: 'Weekly', message: 'Make my report.', ...extra });
    expect(made.status).toBe(201);
    ai.script = script;
    expect((await owner.post(`${path}/${made.json.id}/runs`)).status).toBe(201);
    return vi.waitFor(
      async () => {
        const [last] = (await owner.get(`${path}/${made.json.id}/runs`)).json;
        expect(last?.status).not.toBe('running');
        expect(last).toBeDefined();
        return last;
      },
      { timeout: 20_000, interval: 50 },
    );
  };
  const report = async () =>
    ((await owner.get(`/api/assistants/${assistant}/chat`)).json.messages as ChatMessage[]).at(-1);

  it('the files it made go with the report, a changed one as the same file', async () => {
    computer.files.set('/home/yana/weekly.csv', Buffer.from('week,total\n51,12\n'));
    const give = { name: 'file_from_computer', args: { path: '~/weekly.csv', description: 'The week' } };
    const note = { name: 'file_write', args: { name: 'notes.md', description: 'Notes', content: '# Notes' } };
    expect(await run([give, note])).toMatchObject({ status: 'complete' });
    const first = await report();
    expect(first?.tools.map((call) => [call.name, call.file?.name])).toEqual([
      ['file_from_computer', 'weekly.csv'],
      ['file_write', 'notes.md'],
    ]);
    expect(lastAsked()).toContain('goes with your report');
    const id = first?.tools[0]?.file?.id;
    // The name is taken: the second try says which file it replaces.
    computer.files.set('/home/yana/weekly.csv', Buffer.from('week,total\n52,15\n'));
    expect(await run([give, { ...give, args: { ...give.args, replaces: id } }])).toMatchObject({ status: 'complete' });
    expect((await report())?.tools.map((call) => call.file)).toEqual([expect.objectContaining({ id, version: 2 })]);
    expect(await textOf(id ?? '')).toContain('52,15');
    // One that Yana does not read goes with it too.
    computer.files.set('/home/yana/week.zip', Buffer.from('PK\u0005\u0006'.padEnd(22, '\0'), 'latin1'));
    await run([{ ...give, args: { path: '~/week.zip', description: 'All of the week' } }]);
    expect((await report())?.tools[0]?.file).toMatchObject({ name: 'week.zip', kind: 'other' });
  });
});
