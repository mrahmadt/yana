import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ChatMessage } from '@app/contracts';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { AiService } from '../src/ai/ai.service';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

type Request = {
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string; parameters?: { properties?: object } } }[];
};

const kite = (count = 1) =>
  Array.from({ length: count }, () => ({
    prompt: 'A red kite',
    name: 'red-kite',
    description: 'A red kite in the sky.',
    shape: 'landscape',
  }));

// A model server with a chat model and an image model.
async function startFake() {
  const picture = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#c00' } })
    .png()
    .toBuffer();
  const state = {
    // The calls of generate_image that the next reply makes.
    calls: [] as Record<string, unknown>[],
    requests: [] as Request[],
    pictures: [] as Record<string, unknown>[],
    edits: [] as string[],
    // What refuses the next pictures, and whether they wait.
    refuse: null as string | null,
    hold: false,
    left: false,
    // The answer after a picture fails.
    failAfter: false,
  };
  const chunk = (response: ServerResponse, delta: unknown, finish: string | null = null) =>
    response.write(
      `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
    );
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/v1/models')
      return void response.end(JSON.stringify({ data: [{ id: 'test-model' }, { id: 'test-image' }] }));
    const parts: Buffer[] = [];
    request.on('data', (part) => parts.push(part));
    request.on('end', () => {
      // A form that holds the pictures to change.
      if (request.url === '/v1/images/edits') {
        state.edits.push(Buffer.concat(parts).toString('latin1'));
        return void response.end(JSON.stringify({ data: [{ b64_json: picture.toString('base64') }] }));
      }
      const body = Buffer.concat(parts).toString();
      const parsed = JSON.parse(body);
      if (request.url === '/v1/images/generations') {
        state.pictures.push(parsed);
        if (state.hold) {
          response.on('close', () => {
            state.left = true;
          });
          return;
        }
        if (state.refuse) {
          response.statusCode = 400;
          return void response.end(JSON.stringify({ error: { message: state.refuse } }));
        }
        return void response.end(JSON.stringify({ data: [{ b64_json: picture.toString('base64') }] }));
      }
      state.requests.push(parsed);
      if (state.failAfter && parsed.messages.some((message: { role: string }) => message.role === 'tool')) {
        response.statusCode = 400;
        return void response.end(JSON.stringify({ error: { message: 'It broke.' } }));
      }
      response.setHeader('content-type', 'text/event-stream');
      const calls = state.calls.splice(0);
      if (calls.length)
        chunk(response, {
          role: 'assistant',
          tool_calls: calls.map((args, index) => ({
            index,
            id: `call_${state.requests.length}_${index}`,
            type: 'function',
            function: { name: 'generate_image', arguments: JSON.stringify(args) },
          })),
        });
      else chunk(response, { role: 'assistant', content: 'Here it is.' });
      chunk(response, {}, calls.length ? 'tool_calls' : 'stop');
      response.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return Object.assign(state, {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  });
}

let yana: Yana;
let ai: Awaited<ReturnType<typeof startFake>>;
let admin: ReturnType<Yana['browser']>;
let space: string;
let assistant: string;
let chat: string;
let connection: string;
let defaults: Record<string, unknown>;

const query = async (text: string, values: unknown[] = []) => (await yana.db.pool.query(text, values)).rows;
const messages = async (): Promise<ChatMessage[]> =>
  (await admin.get(`/api/assistants/${assistant}/chat`)).json.messages;
const offered = () => ai.requests.at(-1)?.tools?.map((tool) => tool.function.name) ?? [];
const pictures = (choice: unknown) => admin.put('/api/ai/defaults', { ...defaults, pictures: choice });

async function say(text: string, to = chat) {
  const sent = await admin.post(`/api/chats/${to}/messages`, { text });
  expect(sent.status).toBe(201);
  return vi.waitFor(
    async () => {
      const [row] = await query(
        `select id, status, text, tools from messages where chat_id = $1 and role = 'assistant' order by seq desc limit 1`,
        [to],
      );
      expect(['complete', 'failed', 'stopped']).toContain(row?.status);
      expect(ai.requests.length).toBeGreaterThan(0);
      return row as Pick<ChatMessage, 'id' | 'status' | 'text' | 'tools'>;
    },
    { timeout: 15_000, interval: 50 },
  );
}

beforeAll(async () => {
  yana = await startYana();
  ai = await startFake();
  const token = new URL((await createSetupLink(yana.db.db, PUBLIC_URL)) ?? '').searchParams.get('token') ?? '';
  admin = yana.browser();
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Robin Admin', email: 'admin@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token },
  );
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  space = (await admin.post('/api/spaces', { name: 'Work', assistantName: 'Main' })).json.id;
  assistant = (
    await admin.post(`/api/spaces/${space}/assistants`, {
      name: 'Kite',
      personality: null,
      kite: null,
      instructions: '',
      about: '',
    })
  ).json.id;
  chat = (await admin.get(`/api/assistants/${assistant}/chat`)).json.chatId;
  const added = await admin.post('/api/ai/connections', { provider: 'openai-compatible', baseUrl: ai.url });
  expect(added.json.imageModels).toMatchObject([{ id: 'test-image' }]);
  expect(added.json.models).toMatchObject([{ id: 'test-model' }]);
  connection = added.json.id;
  await admin.patch(`/api/ai/connections/${connection}/window`, { model: 'test-model', tokens: 128_000 });
  defaults = {
    assistantModel: { connectionId: connection, model: 'test-model' },
    backgroundModel: null,
    judgeModel: null,
    dictation: { kind: 'device' },
    readAloud: { kind: 'automatic' },
  };
  // As a page from before pictures saves them.
  expect((await admin.put('/api/ai/defaults', defaults)).status).toBe(204);
});

afterAll(async () => {
  ai?.close();
  await yana?.close();
});

it('makes a picture, keeps it in Files with its description, and counts it', async () => {
  expect((await admin.get('/api/ai/defaults')).json.defaults.pictures).toEqual({ kind: 'automatic' });
  ai.calls = kite();
  const reply = await say('Draw me a red kite');
  expect(reply).toMatchObject({ status: 'complete', text: 'Here it is.' });
  expect(reply.tools).toMatchObject([
    {
      name: 'generate_image',
      status: 'done',
      summary: 'Made red-kite.png',
      file: { name: 'red-kite.png', kind: 'image' },
    },
  ]);
  expect(ai.pictures.at(-1)).toMatchObject({ model: 'test-image', prompt: 'A red kite', size: '1536x1024' });
  const system = String(ai.requests.at(-1)?.messages[0]?.content);
  expect(system).toContain('Making pictures:');
  expect(system).not.toContain('picture files cannot be made');
  const files = (await admin.get(`/api/assistants/${assistant}/files`)).json;
  expect(files).toMatchObject([
    { name: 'red-kite.png', kind: 'image', description: 'A red kite in the sky.', descriptionBy: 'assistant' },
  ]);
  expect((await admin.raw('GET', `/api/files/${files[0].id}/sized`)).status).toBe(200);
  expect(await query(`select model, assistant_id, chat_id, message_id from ai_usage where kind = 'image'`)).toEqual([
    { model: 'test-image', assistant_id: assistant, chat_id: chat, message_id: reply.id },
  ]);
  expect((await admin.get('/api/settings/usage')).status).toBe(200);
});

it('makes at most four in one reply', async () => {
  const before = ai.pictures.length;
  ai.calls = [...kite(4), { ...kite()[0], transparent: true }].reverse();
  const reply = await say('Five more');
  // This model gives a solid background, which the reply is told where a see-through one was wanted.
  expect(JSON.stringify(ai.requests.at(-1)?.messages).split('Its background is solid').length - 1).toBe(1);
  expect(reply.tools.map((call) => call.status).sort()).toEqual(['done', 'done', 'done', 'done', 'failed']);
  expect(ai.pictures.length - before).toBe(4);
});

it('tells the model of a refusal in words, and keeps nothing', async () => {
  const [{ count }] = await query('select count(*) from files');
  ai.refuse = 'Your request was rejected by the safety system.';
  ai.calls = kite();
  const reply = await say('Something not allowed');
  ai.refuse = null;
  expect(reply.tools).toMatchObject([{ status: 'failed', summary: 'Couldn’t make a picture' }]);
  expect(JSON.stringify(ai.requests.at(-1)?.messages.at(-1))).toContain('its rules on what pictures may show');
  expect(await query('select count(*) from files')).toEqual([{ count }]);
});

it('keeps a picture when a reply that failed after it is tried again, and tells the model', async () => {
  const before = ai.pictures.length;
  ai.failAfter = true;
  ai.calls = kite();
  const failed = await say('A kite, then it breaks');
  ai.failAfter = false;
  expect(failed).toMatchObject({ status: 'failed', tools: [{ status: 'done' }] });
  // The row says failed a moment before the server is done with the reply.
  await vi.waitFor(async () => {
    const again = await admin.post(`/api/chats/${chat}/messages/${failed.id}/retry`, { attempt: 1 });
    expect(again.json.reply).toMatchObject({ id: failed.id, attempt: 2 });
  });
  await vi.waitFor(async () => expect((await messages()).at(-1)?.status).toBe('complete'), { timeout: 10_000 });
  const reply = (await messages()).at(-1);
  expect(reply).toMatchObject({ id: failed.id, text: 'Here it is.' });
  expect(reply?.tools.map((call) => call.file?.id)).toEqual([failed.tools[0]?.file?.id]);
  expect(JSON.stringify(ai.requests.at(-1)?.messages)).toContain('Pictures from the earlier attempt');
  expect(ai.pictures.length - before).toBe(1);
});

it('ends the request when the person stops the reply', async () => {
  ai.hold = true;
  const before = ai.pictures.length;
  ai.calls = kite();
  const sent = await admin.post(`/api/chats/${chat}/messages`, { text: 'Draw slowly' });
  await vi.waitFor(() => expect(ai.pictures.length).toBe(before + 1), { timeout: 10_000 });
  expect(
    (await admin.post(`/api/chats/${chat}/messages/${sent.json.reply.id}/stop`, { attempt: 1 })).status,
  ).toBeLessThan(300);
  await vi.waitFor(() => expect(ai.left).toBe(true), { timeout: 5000 });
  ai.hold = false;
  await vi.waitFor(async () => expect((await messages()).at(-1)?.status).toBe('stopped'), { timeout: 5000 });
});

const photo = (background: string) =>
  sharp({ create: { width: 90, height: 60, channels: 3, background } })
    .withExif({ IFD0: { Copyright: 'hidden-in-the-photo' } })
    .jpeg()
    .toBuffer();
const upload = async (name: string, bytes: Buffer, to = assistant): Promise<string> =>
  (await admin.upload(`/api/assistants/${to}/files`, name, bytes)).json.id;
const change = (...from: string[]) => [
  { prompt: 'Make it night', name: 'night', description: 'The same at night.', from },
];
const imagesIn = (form: string) => form.split('filename=').length - 1;

it('changes a photo of the person into a new file, and leaves the photo as it was', async () => {
  const bytes = await photo('#0a0');
  expect(bytes.toString('latin1')).toContain('hidden-in-the-photo');
  const id = await upload('طائرة.jpg', bytes);
  const before = ai.pictures.length;
  ai.calls = change(id);
  const reply = await say('Make it night');
  expect(reply.tools).toMatchObject([
    {
      name: 'generate_image',
      status: 'done',
      summary: 'Changed night.png',
      file: { name: 'night.png', kind: 'image' },
    },
  ]);
  expect(reply.tools[0]?.file?.id).not.toBe(id);
  const form = ai.edits.at(-1) ?? '';
  expect(imagesIn(form)).toBe(1);
  expect(form).toContain('Make it night');
  expect(form).not.toContain('name="size"');
  // Yana's smaller copy goes, without what a camera hides in a photo.
  expect(form).not.toContain('hidden-in-the-photo');
  expect(ai.pictures.length).toBe(before);
  expect((await admin.raw('GET', `/api/files/${id}/content`)).body.equals(bytes)).toBe(true);
});

it('knows the id of a picture that it made earlier, and combines two', async () => {
  const [last] = (await messages()).slice(-1);
  const id = last?.tools[0]?.file?.id ?? '';
  const other = await upload('cat.jpg', await photo('#fa0'));
  ai.calls = change(id, other);
  const reply = await say('Put the cat in it');
  expect(JSON.stringify(ai.requests.at(-2)?.messages)).toContain(`Changed night.png (id ${id})`);
  expect(reply.tools).toMatchObject([{ status: 'done', summary: 'Changed night (2).png' }]);
  expect(imagesIn(ai.edits.at(-1) ?? '')).toBe(2);
});

it('starts only from pictures of its own Files, and pays for nothing else', async () => {
  const other = (await admin.get(`/api/spaces/${space}/assistants`)).json.find(
    (each: { id: string }) => each.id !== assistant,
  ).id;
  const before = ai.edits.length;
  const ids = [
    await upload('theirs.jpg', await photo('#00f'), other),
    await upload('notes.txt', Buffer.from('Some notes')),
    '00000000-0000-4000-8000-000000000000',
  ];
  ai.calls = ids.flatMap((id) => change(id));
  const reply = await say('Change these');
  expect(reply.tools.map(({ status, summary }) => [status, summary])).toEqual(
    ids.map(() => ['failed', 'Couldn’t change a picture']),
  );
  expect(JSON.stringify(ai.requests.at(-1)?.messages.at(-1))).toContain('not a picture in Files here');
  expect(ai.edits.length).toBe(before);
});

it('counts made and changed pictures together', async () => {
  const id = await upload('house.jpg', await photo('#fff'));
  const paid = () => ai.pictures.length + ai.edits.length;
  const before = paid();
  ai.calls = [...kite(2), ...change(id), ...change(id), ...change(id)];
  const reply = await say('Two kites and three changes');
  expect(reply.tools.filter((call) => call.status === 'done')).toHaveLength(4);
  expect(paid() - before).toBe(4);
  expect(JSON.stringify(ai.requests.at(-1)?.messages)).toContain('One reply makes at most 4 pictures');
});

it('keeps one made in a group with the group’s files', async () => {
  const group = await admin.post(`/api/spaces/${space}/groups`, {
    name: 'Studio',
    assistantIds: [assistant, (await admin.get(`/api/spaces/${space}/assistants`)).json[0].id],
  });
  expect(group.status).toBe(201);
  ai.calls = kite();
  const reply = await say('@Kite draw a kite', group.json.chatId);
  expect(reply.tools).toMatchObject([{ name: 'generate_image', status: 'done' }]);
  const id = reply.tools[0]?.file?.id;
  expect(await query('select group_id, assistant_id from files where id = $1', [id])).toEqual([
    { group_id: group.json.id, assistant_id: null },
  ]);
  // Changed there too; the assistant's own files are not the group's.
  ai.calls = [...change(id ?? ''), ...change(await upload('own.jpg', await photo('#123')))];
  const changed = await say('@Kite make it night', group.json.chatId);
  expect(changed.tools.map((call) => call.status)).toEqual(['done', 'failed']);
});

it('shows one that a routine made with its report', async () => {
  const path = `/api/assistants/${assistant}/routines`;
  const made = await admin.post(path, {
    kind: 'work',
    message: 'Draw a kite for the week.',
    name: 'Weekly kite',
  });
  expect(made.status).toBe(201);
  ai.calls = kite();
  expect((await admin.post(`${path}/${made.json.id}/runs`)).status).toBe(201);
  const report = await vi.waitFor(
    async () => {
      const found = (await messages()).find((message) => message.routine?.kind === 'work');
      expect(found).toBeDefined();
      return found as ChatMessage;
    },
    { timeout: 15_000, interval: 100 },
  );
  expect(report).toMatchObject({
    text: 'Here it is.',
    tools: [{ name: 'generate_image', status: 'done', file: { kind: 'image' } }],
  });
  // It has no files to open there, so it is not told of changing pictures.
  expect(String(ai.requests.at(-1)?.messages[0]?.content)).toContain('It makes new pictures only');
  const fields = (request?: Request) =>
    Object.keys(
      request?.tools?.find((tool) => tool.function.name === 'generate_image')?.function.parameters?.properties ?? {},
    );
  expect(fields(ai.requests.at(-1))).toEqual(['prompt', 'name', 'description', 'shape', 'transparent']);
});

it('follows the admin’s choice, and goes back to Automatic when its connection is gone', async () => {
  expect((await pictures({ kind: 'off' })).status).toBe(204);
  await say('Draw again');
  expect(offered()).not.toContain('generate_image');
  expect(String(ai.requests.at(-1)?.messages[0]?.content)).toContain('PDF and picture files cannot be made');
  expect((await pictures({ kind: 'model', model: { connectionId: connection, model: 'nope' } })).status).toBe(400);

  const second = (await admin.post('/api/ai/connections', { provider: 'openai-compatible', baseUrl: ai.url })).json.id;
  const model = { connectionId: second, model: 'test-image' };
  expect((await pictures({ kind: 'model', model })).status).toBe(204);
  const service = yana.app.get(AiService);
  expect(await service.pictureModel()).toMatchObject(model);
  await admin.request('DELETE', `/api/ai/connections/${second}`);
  expect((await admin.get('/api/ai/defaults')).json.defaults.pictures).toEqual({ kind: 'automatic' });
  expect(await service.pictureModel()).toMatchObject({ connectionId: connection });
});

it('reads the image models of a connection from before pictures when the server starts', async () => {
  await query('update ai_connections set image_models = null');
  await yana.restart();
  await vi.waitFor(
    async () =>
      expect((await admin.get('/api/ai/connections')).json[0].imageModels).toMatchObject([{ id: 'test-image' }]),
    { timeout: 5000 },
  );
});
