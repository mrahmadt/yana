import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ChatMessage } from '@app/contracts';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { AiService } from '../src/ai/ai.service';
import { createSetupLink } from '../src/setup/links';
import { VideoJobs } from '../src/videos/jobs';
import { PUBLIC_URL, startYana, type Yana } from './harness';

type Request = {
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
};

const kite = (more = {}) => ({
  prompt: 'A red kite flies',
  name: 'red-kite',
  description: 'طائرة حمراء تطير.',
  ...more,
});
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(1000, 7)]);
const LITE = 'x-ai/grok-imagine-video-1.5-lite';

// A server of one's own with a chat model.
async function startFake() {
  const state = {
    // The calls of generate_video that the next reply makes.
    calls: [] as Record<string, unknown>[],
    requests: [] as Request[],
    failAfter: false,
  };
  const chunk = (response: ServerResponse, delta: unknown, finish: string | null = null) =>
    response.write(
      `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
    );
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/v1/models') return void response.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
    const parts: Buffer[] = [];
    request.on('data', (part) => parts.push(part));
    request.on('end', () => {
      const parsed = JSON.parse(Buffer.concat(parts).toString());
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
            function: { name: 'generate_video', arguments: JSON.stringify(args) },
          })),
        });
      else chunk(response, { role: 'assistant', content: 'I started it.' });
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

// OpenRouter, in place of the network.
const router = {
  started: [] as Record<string, unknown>[],
  status: 'in_progress',
  refuse: null as string | null,
  down: false,
};
const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200) => Response.json(body, { status });
const openRouter = (path: string, init?: RequestInit): Response => {
  if (path === 'models') return json({ data: [{ id: 'lab/chat' }] });
  if (path === 'videos/models')
    return json({
      data: ['lab/dear-video', LITE].map((id) => ({
        id,
        supported_durations: [1, 5, 10],
        supported_resolutions: ['720p'],
        supported_aspect_ratios: ['16:9', '9:16'],
        supported_frame_images: ['first_frame'],
      })),
    });
  if (path === 'videos') {
    if (router.refuse) return json({ error: { message: router.refuse } }, 400);
    router.started.push(JSON.parse(String(init?.body)));
    return json({ id: `job-${router.started.length}`, status: 'pending' }, 202);
  }
  if (path.endsWith('/content')) return new Response(MP4);
  if (router.down) return json({}, 503);
  if (path.startsWith('videos/'))
    return json({
      status: router.status,
      ...(router.status === 'completed' && {
        unsigned_urls: [`https://openrouter.ai/api/v1/${path}/content`],
        usage: { cost: 0.15 },
      }),
    });
  return json({ data: [] });
};

let yana: Yana;
let ai: Awaited<ReturnType<typeof startFake>>;
let admin: ReturnType<Yana['browser']>;
let space: string;
let assistant: string;
let chat: string;
let videos: string;
let defaults: Record<string, unknown>;

const query = async (text: string, values: unknown[] = []) => (await yana.db.pool.query(text, values)).rows;
const messages = async (): Promise<ChatMessage[]> =>
  (await admin.get(`/api/assistants/${assistant}/chat`)).json.messages;
const offered = () => ai.requests.at(-1)?.tools?.map((tool) => tool.function.name) ?? [];
const check = () => yana.app.get(VideoJobs).check();
const videoCalls = async () => (await messages()).flatMap((each) => each.tools.filter((call) => call.video));
const setting = (choice: unknown) => admin.put('/api/ai/defaults', { ...defaults, videos: choice });

async function say(text: string, to = chat) {
  const sent = await admin.post(`/api/chats/${to}/messages`, { text });
  expect(sent.status).toBe(201);
  return vi.waitFor(
    async () => {
      const [row] = await query(
        `select id, status, text, tools from messages where chat_id = $1 and role = 'assistant' and routine is null order by seq desc limit 1`,
        [to],
      );
      expect(['complete', 'failed', 'stopped']).toContain(row?.status);
      return row as Pick<ChatMessage, 'id' | 'status' | 'text' | 'tools'>;
    },
    { timeout: 15_000, interval: 50 },
  );
}
// The next look finds every video that runs finished.
async function finish(status = 'completed') {
  router.status = status;
  await vi.waitFor(async () => {
    await check();
    expect(await query(`select id from video_jobs where status = 'running'`)).toEqual([]);
  });
  router.status = 'in_progress';
}

beforeAll(async () => {
  vi.stubGlobal('fetch', async (input: string | URL | globalThis.Request, init?: RequestInit) => {
    const url = String(input instanceof globalThis.Request ? input.url : input);
    return url.startsWith('https://openrouter.ai/api/v1/')
      ? openRouter(url.slice('https://openrouter.ai/api/v1/'.length), init)
      : realFetch(input, init);
  });
  yana = await startYana();
  ai = await startFake();
  const token = new URL((await createSetupLink(yana.db.db, PUBLIC_URL)) ?? '').searchParams.get('token') ?? '';
  admin = yana.browser();
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Ahmad Admin', email: 'admin@example.com', password: 'correct horse 1' },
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
  const own = (await admin.post('/api/ai/connections', { provider: 'openai-compatible', baseUrl: ai.url })).json;
  expect(own.videoModels).toEqual([]);
  await admin.patch(`/api/ai/connections/${own.id}/window`, { model: 'test-model', tokens: 128_000 });
  const added = await admin.post('/api/ai/connections', { provider: 'openrouter', apiKey: 'k' });
  expect(added.json.videoModels.map((model: { id: string }) => model.id)).toEqual(['lab/dear-video', LITE]);
  videos = added.json.id;
  defaults = {
    assistantModel: { connectionId: own.id, model: 'test-model' },
    backgroundModel: null,
    judgeModel: null,
    dictation: { kind: 'device' },
    readAloud: { kind: 'automatic' },
  };
  // As a page from before videos saves them.
  expect((await admin.put('/api/ai/defaults', defaults)).status).toBe(204);
});

beforeEach(() => {
  router.started = [];
  router.status = 'in_progress';
});

afterAll(async () => {
  ai?.close();
  await yana?.close();
  vi.unstubAllGlobals();
});

it('makes a video in the background, which comes as a message, plays in parts and is counted', async () => {
  expect((await admin.get('/api/ai/defaults')).json.defaults.videos).toEqual({ kind: 'automatic' });
  ai.calls = [kite()];
  const reply = await say('Make a video of a red kite');
  expect(reply).toMatchObject({
    status: 'complete',
    text: 'I started it.',
    tools: [{ name: 'generate_video', status: 'done', video: { state: 'running' } }],
  });
  expect(router.started).toEqual([
    { model: LITE, prompt: 'A red kite flies', duration: 5, resolution: '720p', aspect_ratio: '16:9' },
  ]);
  expect(String(ai.requests.at(-1)?.messages[0]?.content)).toContain('Making videos:');
  await check();
  expect((await messages()).at(-1)?.id).toBe(reply.id);

  const asked = ai.requests.length;
  await finish();
  const [line, video] = (await messages()).slice(-2);
  expect(line?.tools).toMatchObject([{ video: { state: 'done' } }]);
  expect(video).toMatchObject({
    role: 'assistant',
    text: 'طائرة حمراء تطير.',
    routine: { kind: 'video', name: 'red-kite' },
    tools: [{ status: 'done', file: { name: 'red-kite.mp4', kind: 'video' } }],
  });
  // Unread also for a page that opens later.
  expect(await query('select routine_seq from chats where id = $1', [chat])).toMatchObject([
    { routine_seq: String(video?.seq) },
  ]);
  // It costs no reply of the chat model, and comes once.
  await check();
  expect(ai.requests.length).toBe(asked);
  expect((await messages()).filter((each) => each.routine?.kind === 'video')).toHaveLength(1);

  const [file] = (await admin.get(`/api/assistants/${assistant}/files`)).json;
  expect(file).toMatchObject({ name: 'red-kite.mp4', kind: 'video', size: MP4.length, descriptionBy: 'assistant' });
  const play = (range?: string) => admin.raw('GET', `/api/files/${file.id}/play`, undefined, range ? { range } : {});
  const whole = await play();
  expect(whole.status).toBe(200);
  expect(whole.body.equals(MP4)).toBe(true);
  const part = await play('bytes=0-1');
  expect(part.status).toBe(206);
  expect(part.headers['content-range']).toBe(`bytes 0-1/${MP4.length}`);
  expect(part.body.equals(MP4.subarray(0, 2))).toBe(true);
  expect((await play('bytes=-4')).body.length).toBe(4);
  expect((await play(`bytes=${MP4.length}-`)).status).toBe(416);
  expect((await admin.get(`/api/files/${file.id}/text`)).status).toBe(400);
  expect(
    await query(
      `select model, assistant_id, chat_id, message_id, cost->>'usd' as usd from ai_usage where kind = 'video'`,
    ),
  ).toEqual([{ model: LITE, assistant_id: assistant, chat_id: chat, message_id: reply.id, usd: '0.15' }]);

  // The next message's reply knows that it came.
  await say('Thanks');
  expect(JSON.stringify(ai.requests.at(-1)?.messages)).toContain('is ready, and the person has it in this chat');
});

it('makes one in a reply, and one at a time', async () => {
  ai.calls = [kite(), kite()];
  const reply = await say('Two videos');
  expect(reply.tools.map((call) => call.status).sort()).toEqual(['done', 'failed']);
  ai.calls = [kite()];
  expect((await say('And another')).tools).toMatchObject([{ status: 'failed', summary: 'Couldn’t start a video' }]);
  expect(router.started).toHaveLength(1);
  await finish();
  ai.calls = [kite({ seconds: 10, shape: 'portrait' })];
  expect((await say('Now?')).tools).toMatchObject([{ status: 'done' }]);
  expect(router.started.at(-1)).toMatchObject({ duration: 10, aspect_ratio: '9:16' });
  await finish();
});

it('starts from a picture of its own Files, as Yana’s smaller copy, and from nothing else', async () => {
  const photo = await sharp({ create: { width: 60, height: 90, channels: 3, background: '#0a0' } })
    .withExif({ IFD0: { Copyright: 'hidden-in-the-photo' } })
    .jpeg()
    .toBuffer();
  const id = (await admin.upload(`/api/assistants/${assistant}/files`, 'photo.jpg', photo)).json.id;
  const notes = (await admin.upload(`/api/assistants/${assistant}/files`, 'notes.txt', Buffer.from('Notes'))).json.id;
  ai.calls = [kite({ from: notes })];
  expect((await say('Move the notes')).tools).toMatchObject([{ status: 'failed' }]);
  expect(router.started).toEqual([]);
  ai.calls = [kite({ from: id })];
  await say('Make it move');
  const [body] = router.started as { aspect_ratio: string; frame_images: { image_url: { url: string } }[] }[];
  expect(body?.aspect_ratio).toBe('9:16');
  const sent = Buffer.from(body?.frame_images[0]?.image_url.url.split(',')[1] ?? '', 'base64');
  expect((await sharp(sent).metadata()).width).toBe(60);
  expect(sent.toString('latin1')).not.toContain('hidden-in-the-photo');
  await finish();
});

it('says why there is no video: refused at once, or failed later', async () => {
  router.refuse = 'Rejected by the safety system';
  ai.calls = [kite()];
  expect((await say('Not allowed')).tools).toMatchObject([{ status: 'failed' }]);
  router.refuse = null;
  expect(JSON.stringify(ai.requests.at(-1)?.messages.at(-1))).toContain('its rules on what videos may show');
  expect(await query(`select id from video_jobs where status = 'running'`)).toEqual([]);

  const files = await query('select id from files');
  ai.calls = [kite()];
  await say('Try something else');
  await finish('failed');
  const [line, message] = (await messages()).slice(-2);
  expect(line?.tools).toMatchObject([{ video: { state: 'failed' } }]);
  expect(message).toMatchObject({
    text: '',
    routine: { kind: 'video', failed: expect.stringContaining('could not make this video') },
    tools: [],
  });
  expect(await query('select id from files')).toHaveLength(files.length);
});

it('stops one, which then never comes', async () => {
  ai.calls = [kite()];
  await say('A video, please');
  const id = (await videoCalls()).at(-1)?.video?.id ?? '';
  const stop = () => admin.post(`/api/videos/${encodeURIComponent(id)}/stop`);
  expect((await stop()).status).toBe(204);
  expect((await stop()).status).toBe(409);
  router.status = 'completed';
  await check();
  expect((await videoCalls()).at(-1)?.video?.state).toBe('stopped');
  expect((await messages()).at(-1)?.routine).toBeUndefined();
});

it('goes on after a restart and a provider that is away, and does not pay twice for one cut off', async () => {
  ai.calls = [kite()];
  await say('Before the restart');
  await yana.restart();
  router.down = true;
  await check();
  expect(await query(`select id from video_jobs where status = 'running'`)).toHaveLength(1);
  router.down = false;
  await finish();
  expect((await messages()).at(-1)).toMatchObject({ routine: { kind: 'video' }, tools: [{ status: 'done' }] });
  expect(router.started).toHaveLength(1);

  // Yana stopped after it asked the provider, before it knew the answer.
  ai.calls = [kite()];
  await say('Cut off');
  await query(`update video_jobs set provider_job = null where status = 'running'`);
  await check();
  expect((await messages()).at(-1)).toMatchObject({
    routine: { kind: 'video', failed: expect.stringContaining('restarted') },
  });
  expect(router.started).toHaveLength(2);
});

it('leaves a video alone when the reply that started it is tried again', async () => {
  ai.failAfter = true;
  ai.calls = [kite()];
  const failed = await say('A video, then it breaks');
  ai.failAfter = false;
  expect(failed.status).toBe('failed');
  ai.calls = [kite()];
  await vi.waitFor(async () => {
    const again = await admin.post(`/api/chats/${chat}/messages/${failed.id}/retry`, { attempt: 1 });
    expect(again.json.reply).toMatchObject({ id: failed.id, attempt: 2 });
  });
  await vi.waitFor(async () => expect((await messages()).at(-1)?.status).toBe('complete'), { timeout: 10_000 });
  expect((await messages()).at(-1)?.tools.map((call) => call.status)).toEqual(['done', 'failed']);
  expect(JSON.stringify(ai.requests.at(-1)?.messages)).toContain('Videos from the earlier attempt');
  expect(router.started).toHaveLength(1);
  await finish();
});

it('comes in the group where it was asked for, from the member that made it', async () => {
  const main = (await admin.get(`/api/spaces/${space}/assistants`)).json[0].id as string;
  const third = (
    await admin.post(`/api/spaces/${space}/assistants`, {
      name: 'Pilot',
      personality: null,
      kite: null,
      instructions: '',
      about: '',
    })
  ).json.id as string;
  const made = await admin.post(`/api/spaces/${space}/groups`, {
    name: 'Studio',
    assistantIds: [assistant, main, third],
  });
  const { id: group, chatId } = made.json;
  const inGroup = async (): Promise<ChatMessage[]> => (await admin.get(`/api/groups/${group}/chat`)).json.messages;
  const listed = async () => (await admin.get(`/api/spaces/${space}/groups`)).json[0];
  const own = (await messages()).length;
  const ownFiles = (await admin.get(`/api/assistants/${assistant}/files`)).json.length;

  ai.calls = [kite({ name: 'group-kite' })];
  await say('@Kite make a video', chatId);
  expect(offered()).toContain('generate_video');
  await finish();
  const video = (await inGroup()).at(-1);
  expect(video).toMatchObject({
    assistantId: assistant,
    routine: { kind: 'video', name: 'group-kite' },
    tools: [{ status: 'done', file: { name: 'group-kite.mp4' } }],
  });
  expect((await inGroup()).at(-2)?.tools).toMatchObject([{ video: { state: 'done' } }]);
  expect(await messages()).toHaveLength(own);
  expect((await admin.get(`/api/groups/${group}/files`)).json).toMatchObject([{ name: 'group-kite.mp4' }]);
  expect((await admin.get(`/api/assistants/${assistant}/files`)).json).toHaveLength(ownFiles);

  // New for the person until it is seen.
  expect((await listed()).routineSeq).toBe(video?.seq);
  await admin.post(`/api/chats/${chatId}/read`, { messageId: video?.id, attempt: 1 });
  expect((await listed()).read.routineSeq).toBe(video?.seq);

  // Another member reads that it came, as what its maker said.
  await say('@Pilot what do you think?', chatId);
  const read = JSON.stringify(ai.requests.at(-1)?.messages);
  expect(read).toContain('<reply from=\\"Kite');
  expect(read).toContain('group-kite');

  // Stopped, it does not come; and once its maker has left the group, it comes in its own chat.
  ai.calls = [kite()];
  await say('@Kite another', chatId);
  const stop = (await inGroup()).at(-1)?.tools[0]?.video?.id ?? '';
  expect((await admin.post(`/api/videos/${encodeURIComponent(stop)}/stop`)).status).toBe(204);
  expect((await inGroup()).at(-1)?.tools).toMatchObject([{ video: { state: 'stopped' } }]);
  ai.calls = [kite({ name: 'late-kite' })];
  await say('@Kite one more', chatId);
  // Also when its own chat was never opened.
  await query('delete from chats where assistant_id = $1', [assistant]);
  const before = (await inGroup()).length;
  expect((await admin.patch(`/api/groups/${group}`, { assistantIds: [main, third] })).status).toBeLessThan(300);
  await finish();
  expect(await inGroup()).toHaveLength(before);
  expect((await messages()).at(-1)).toMatchObject({ routine: { kind: 'video', name: 'late-kite' } });
  chat = (await admin.get(`/api/assistants/${assistant}/chat`)).json.chatId;
  expect((await admin.get(`/api/assistants/${assistant}/files`)).json).toHaveLength(ownFiles + 1);
});

it('follows the admin’s choice', async () => {
  await say('Hello');
  expect(offered()).toContain('generate_video');
  expect((await setting({ kind: 'off' })).status).toBe(204);
  await say('Hello again');
  expect(offered()).not.toContain('generate_video');

  const service = yana.app.get(AiService);
  expect((await setting({ kind: 'model', model: { connectionId: videos, model: 'nope' } })).status).toBe(400);
  const model = { connectionId: videos, model: 'lab/dear-video' };
  expect((await setting({ kind: 'model', model })).status).toBe(204);
  expect(await service.videoModel()).toMatchObject(model);

  // A connection from before videos gets its models when the server starts.
  await query('update ai_connections set video_models = null');
  await yana.restart();
  await vi.waitFor(async () => expect(await yana.app.get(AiService).videoModel()).toMatchObject(model));
  // Automatic never takes a model that Yana does not know, and is what is left without the connection.
  await admin.request('DELETE', `/api/ai/connections/${videos}`);
  expect((await admin.get('/api/ai/defaults')).json.defaults.videos).toEqual({ kind: 'automatic' });
  expect(await yana.app.get(AiService).videoModel()).toBeNull();
});
