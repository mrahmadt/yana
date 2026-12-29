import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ChatMessage } from '@app/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AiService } from '../src/ai/ai.service';
import { ComputersService } from '../src/computers/computers.service';
import { ComputerJobs } from '../src/computers/jobs';
import { ProgramsService } from '../src/plugins/programs.service';
import { outsideCall } from '../src/routines/tool';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

// The assistant runs commands on its computer: the tool is offered, wakes the computer, gives the model the output,
// and Stop ends the command.

const SECRET = 'a-computers-secret-that-is-long-enough';
const INSTRUCTIONS = 'Help me with my computer.';

const listen = <T extends object>(server: Server, state: T) =>
  new Promise<T & { url: string; close(): void }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve(
        Object.assign(state, {
          url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
          close: () => {
            server.closeAllConnections();
            server.close();
          },
        }),
      ),
    ),
  );

const bodyOf = async (request: IncomingMessage) => {
  let text = '';
  for await (const part of request) text += part;
  return text ? JSON.parse(text) : null;
};

// A model server that speaks the OpenAI chat API. A reply's requests take the next answer of `script`; when it is
// empty, "Done.". Every other request gets "ok".
async function startFakeAi() {
  const state = {
    // What it says a request took, as a share of the request's bytes ÷ 4; null: it says nothing.
    counts: null as number | null,
    script: [] as ({ calls: { name: string; args: Record<string, unknown> }[] } | { text: string })[],
    requests: [] as {
      messages: { role: string; content: string }[];
      tools?: { function: { name: string } }[];
    }[],
  };
  const send = (response: ServerResponse, delta: Record<string, unknown>, finish: string | null = null) =>
    response.write(
      `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'test-model', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
    );
  const server = createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
      return;
    }
    const parsed = await bodyOf(request);
    response.setHeader('content-type', 'text/event-stream');
    const reply = String(parsed.messages?.[0]?.content ?? '').includes(INSTRUCTIONS);
    if (reply) state.requests.push(parsed);
    const next = reply ? state.script.shift() : undefined;
    if (next && 'calls' in next && parsed.tool_choice !== 'none') {
      send(response, {
        role: 'assistant',
        tool_calls: next.calls.map((call, index) => ({
          index,
          id: `call_${state.requests.length}_${index}`,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.args) },
        })),
      });
      send(response, {}, 'tool_calls');
    } else {
      send(response, { role: 'assistant', content: next && 'text' in next ? next.text : reply ? 'Done.' : 'ok' });
      send(response, {}, 'stop');
    }
    if (state.counts !== null) {
      const input = Math.round((Buffer.byteLength(JSON.stringify(parsed)) / 4) * state.counts);
      const usage = { prompt_tokens: input, completion_tokens: 3, total_tokens: input + 3 };
      response.write(
        `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'test-model', choices: [], usage })}\n\n`,
      );
    }
    response.end('data: [DONE]\n\n');
  });
  return listen(server, state);
}

// A computer service in memory. A command `hold` waits until the request is dropped, as a long command until Stop.
async function startFakeComputers() {
  const computers = new Map<string, { spaceId: string; running: boolean }>();
  const state = {
    calls: [] as string[],
    runs: [] as Record<string, unknown>[],
    files: [] as Record<string, unknown>[],
    screens: [] as unknown[][],
    browsers: [] as Record<string, unknown>[],
    // What the next reads of the page show; "Hello" when empty.
    pages: [] as string[],
    dropped: 0,
    holding: false,
    release: undefined as (() => void) | undefined,
    afterRun: undefined as (() => Promise<void>) | undefined,
    envFile: '',
    // The background jobs that the computers know, by id: `long NAME` starts one.
    jobs: new Map<string, { state: string; code: number; output: string }>(),
    jobOps: [] as string[],
    // The programs of plugins that were started; `programFails`: the next ones end with this.
    programs: [] as { package: string; args: string[]; env: Record<string, string>; open: boolean }[],
    programFails: '',
    // What the next browser call that types a value of the vault answers, over the usual answer; with `payment` or
    // `page`, any call with steps.
    nextFill: undefined as Record<string, unknown> | undefined,
  };
  const server = createServer(async (request, response) => {
    const send = (status: number, body?: unknown) => {
      response.writeHead(status, body === undefined ? {} : { 'content-type': 'application/json' });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (request.headers.authorization !== `Bearer ${SECRET}`) return send(401);
    const body = await bodyOf(request);
    const [, kind, id, action] = (request.url ?? '').split('/');
    state.calls.push(`${request.method} ${request.url}`);
    if (request.url === '/status') return send(200, { docker: true, image: true, machine: { cpus: 8, memoryGb: 16 } });
    if (request.url === '/computers')
      return send(
        200,
        [...computers].map(([assistantId, each]) => ({ assistantId, ...each })),
      );
    if (kind !== 'computers' || !id) return send(404);
    const found = computers.get(id);
    if (request.method === 'GET') return send(200, { exists: Boolean(found), running: Boolean(found?.running) });
    if (action === 'ensure') {
      computers.set(id, { spaceId: body.spaceId, running: true });
      return send(200, { result: found ? 'started' : 'made' });
    }
    if (action === 'stop') {
      if (found) found.running = false;
      return send(204);
    }
    if (action === 'jobs') {
      if (!found?.running) return send(409, { error: 'asleep', message: 'The computer is not running' });
      state.jobOps.push(`${body.op} ${body.ids.join()}`);
      if (body.op === 'stop')
        for (const each of body.ids) {
          const job = state.jobs.get(each);
          if (job?.state === 'running') job.state = 'stopped';
        }
      return send(200, {
        jobs: body.ids.map((each: string) => ({
          id: each,
          state: 'lost',
          code: 0,
          outputBytes: 0,
          ...state.jobs.get(each),
        })),
        ...(body.op === 'read' && { output: state.jobs.get(body.ids[0])?.output ?? '' }),
      });
    }
    if (action === 'file') {
      state.files.push(body);
      // A file that holds a value of the vault, read back.
      if (body.op === 'read' && String(body.path).endsWith('.env'))
        return send(200, {
          ok: true,
          path: body.path,
          kind: 'text',
          lines: `1\tTOKEN=${state.envFile}`,
          from: 1,
          to: 1,
          totalLines: 1,
          version: 'v1',
        });
      if (body.op === 'look')
        return send(200, {
          ok: true,
          path: body.path,
          version: 'v1',
          totalPages: 1,
          pages: '1',
          pictures: [
            { label: 'page 1', width: 905, height: 1280, data: Buffer.from([0xff, 0xd8, 0xff]).toString('base64') },
          ],
        });
      return send(200, { ok: true, path: body.path, created: true, bytes: 5, version: 'v1' });
    }
    if (action === 'screen-act') {
      state.screens.push(body.actions);
      return send(200, {
        ok: true,
        picture: Buffer.from('png').toString('base64'),
        width: 1280,
        height: 800,
        title: 'Desk',
      });
    }
    if (action === 'browser') {
      state.browsers.push(body);
      // A device whose certificate the browser takes only once it is allowed.
      if (body.tool === 'open' && body.url === 'https://192.168.1.1/' && !body.trust)
        return send(200, { ok: false, error: 'not trusted', certificate: { url: body.url, key: 'KEY' } });
      // Steps that fill from the vault: all done, on a sign-in page, each field named.
      const steps: { kind: string; hidden?: boolean }[] = body.steps ?? [];
      const over = state.nextFill;
      // A press that pays is stopped; or the steps lead to a page.
      if ((over?.payment || over?.page) && steps.length > 0) {
        state.nextFill = undefined;
        return send(200, { url: 'https://shop.example/pay', title: 'Pay', page: 'Total 84.00 SAR', ...over });
      }
      if (steps.some((step) => step.kind === 'secret')) {
        state.nextFill = undefined;
        return send(200, {
          ok: true,
          url: 'https://www.github.com/login',
          title: 'Sign in',
          page: 'Signed in.',
          completed: steps.length,
          targets: steps.map((step) =>
            step.kind === 'secret'
              ? { role: 'textbox', name: step.hidden ? 'Password' : 'Username', ...(step.hidden && { secret: true }) }
              : { role: 'button', name: 'Sign in' },
          ),
          ...over,
        });
      }
      if (body.url) return send(200, { ok: true, url: body.url, title: 'Page', page: 'Hello', completed: 0 });
      return send(200, {
        ok: true,
        url: 'https://example.com/',
        title: 'Example',
        page: state.pages.shift() ?? 'Hello',
        completed: 0,
      });
    }
    if (action === 'run') {
      if (!found?.running) return send(409, { error: 'asleep', message: 'The computer is not running' });
      state.runs.push(body);
      await state.afterRun?.();
      // `printenv NAME` prints the variable as the command got it, plain and in base64.
      // `cd-to NAME` ends in that folder of the home.
      const folder = /^cd-to (\S+)$/.exec(body.command)?.[1];
      if (folder) return send(200, { code: 0, output: '', outputBytes: 0, cwd: `/home/yana/${folder}`, ended: 'done' });
      const printed = /^printenv (\w+)$/.exec(body.command)?.[1];
      if (printed) {
        const value: string = body.env?.[printed] ?? '';
        return send(200, {
          code: value ? 0 : 1,
          output: value ? `${value}\n${Buffer.from(value).toString('base64')}\n` : '',
          outputBytes: value.length,
          cwd: '/home/yana',
          ended: 'done',
        });
      }
      if (body.job && /^long /.test(body.command)) {
        state.jobs.set(body.runId, { state: 'running', code: 0, output: 'started\n' });
        return send(200, { code: 0, output: 'started\n', outputBytes: 8, cwd: null, ended: 'running' });
      }
      if (body.command === 'hold') {
        state.holding = true;
        state.release = () => send(200, { code: 0, output: '', outputBytes: 0, cwd: null, ended: 'done' });
        response.on('close', () => {
          state.dropped++;
          state.holding = false;
        });
        return;
      }
      return send(200, {
        code: 0,
        output: `Debian GNU/Linux 13\n`,
        outputBytes: 20,
        cwd: '/home/yana/project',
        timedOut: false,
        stopped: false,
      });
    }
    send(404);
  });
  // A plugin's program: one with two tools, whose add says its key.
  server.on('upgrade', (request, socket) => {
    const [, , id] = (request.url ?? '').split('/');
    socket.on('error', () => {});
    if (!computers.get(id ?? '')?.running) return void socket.end('HTTP/1.1 409 Asleep\r\nContent-Length: 0\r\n\r\n');
    const spec = JSON.parse(Buffer.from(String(request.headers['x-yana-program']), 'base64').toString());
    const program = { ...spec, open: true };
    state.programs.push(program);
    socket.on('end', () => socket.end());
    socket.on('close', () => {
      program.open = false;
    });
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: yana-program\r\n\r\n');
    if (state.programFails)
      return void socket.end(`\n${JSON.stringify({ yana: 'ended', code: 1, said: state.programFails })}\n`);
    const answers: Record<string, (params: { arguments?: unknown }) => unknown> = {
      initialize: () => ({
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'Notes', version: '1' },
      }),
      'tools/list': () => ({
        tools: [
          { name: 'add', description: `Adds a note (${spec.package})`, inputSchema: { type: 'object' } },
          { name: 'whoami', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
        ],
      }),
      'tools/call': (params) => ({
        content: [{ type: 'text', text: `did ${JSON.stringify(params.arguments)} with ${spec.env.NOTES_KEY}` }],
      }),
    };
    let text = '';
    socket.on('data', (part) => {
      text += part;
      const lines = text.split('\n');
      text = lines.pop() ?? '';
      for (const line of lines.filter(Boolean)) {
        const message = JSON.parse(line);
        if (message.id === undefined) continue;
        const result = answers[message.method]?.(message.params ?? {});
        const answer = result ? { result } : { error: { code: -32601, message: 'Method not found' } };
        socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, ...answer })}\n`);
      }
    });
  });
  return listen(server, Object.assign(state, { computers }));
}

let yana: Yana;
let ai: Awaited<ReturnType<typeof startFakeAi>>;
let fake: Awaited<ReturnType<typeof startFakeComputers>>;
let owner: ReturnType<Yana['browser']>;
let spaceId: string;

beforeAll(async () => {
  ai = await startFakeAi();
  fake = await startFakeComputers();
  yana = await startYana({ COMPUTERS_URL: fake.url, COMPUTERS_SECRET: SECRET });
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
  owner = yana.browser();
  await owner.post(
    '/api/auth/sign-up/email',
    { name: 'Omar Haddad', email: 'omar@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token },
  );
  await owner.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  spaceId = (await owner.post('/api/spaces', { name: 'Work', assistantName: 'Main' })).json.id;
  const connection = await owner.post('/api/ai/connections', {
    provider: 'openai-compatible',
    baseUrl: `${ai.url}/v1`,
  });
  // The window of a usual model: at the 32,000 of an unknown one, long tasks run out of room (one test has it).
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
  fake?.close();
});

async function newChat(name: string) {
  const assistant = await owner.post(`/api/spaces/${spaceId}/assistants`, {
    name,
    personality: 'calm',
    kite: null,
    instructions: INSTRUCTIONS,
    about: '',
  });
  const assistantId: string = assistant.json.id;
  const chatId: string = (await owner.get(`/api/assistants/${assistantId}/chat`)).json.chatId;
  const replyOf = async (id: string) =>
    ((await owner.get(`/api/assistants/${assistantId}/chat`)).json.messages as ChatMessage[]).find(
      (message) => message.id === id,
    );
  return {
    assistantId,
    chatId,
    replyOf,
    async send(text: string): Promise<string> {
      const sent = await owner.post(`/api/chats/${chatId}/messages`, { text });
      expect(sent.status).toBe(201);
      return sent.json.reply?.id;
    },
    ended: (id: string, timeout = 15_000) =>
      vi.waitFor(
        async () => {
          const reply = await replyOf(id);
          if (!reply || reply.status === 'streaming') throw new Error('Still streaming');
          return reply;
        },
        { timeout, interval: 50 },
      ),
  };
}

const offered = () => ai.requests.at(-1)?.tools?.map((tool) => tool.function.name) ?? [];

describe('computer_run', () => {
  it('wakes the computer, runs the command and gives the model its output', async () => {
    const chat = await newChat('Dana');
    ai.script.push({ calls: [{ name: 'computer_run', args: { command: 'cat /etc/os-release' } }] });
    const reply = await chat.ended(await chat.send('What Linux do you run?'));
    expect(ai.requests[0]?.messages[0]?.content).toContain('Your computer:');
    expect(ai.requests[0]?.tools?.map((tool) => tool.function.name)).toContain('computer_run');
    // Woken first, then the command from the home, with the space's time zone.
    const own = fake.calls.filter((call) => call.includes(chat.assistantId));
    expect(own.findIndex((call) => call.endsWith('/ensure'))).toBeLessThan(
      own.findIndex((call) => call.endsWith('/run')),
    );
    expect(fake.runs.at(-1)).toMatchObject({
      command: 'cat /etc/os-release',
      cwd: '/home/yana',
      timeoutSeconds: 120,
      timeZone: 'Asia/Riyadh',
    });
    const told = ai.requests.at(-1)?.messages.filter((message) => message.role === 'tool') ?? [];
    expect(told.map((message) => message.content).join('')).toContain('Debian GNU/Linux 13');
    expect(reply.tools[0]).toMatchObject({
      name: 'computer_run',
      status: 'done',
      summary: 'Ran `cat /etc/os-release`',
      computer: { command: 'cat /etc/os-release', exitCode: 0, output: 'Debian GNU/Linux 13\n' },
    });
    // The next command of the reply starts where this one ended.
    ai.script.push(
      { calls: [{ name: 'computer_run', args: { command: 'cd project' } }] },
      { calls: [{ name: 'computer_run', args: { command: 'ls' } }] },
    );
    await chat.ended(await chat.send('Look in project.'));
    expect(fake.runs.at(-1)).toMatchObject({ command: 'ls', cwd: '/home/yana/project' });
  });

  it('reads a page that changes as often as it must, and stops at a page that stays the same', async () => {
    const chat = await newChat('Rima');
    const read = { calls: [{ name: 'browser_read', args: {} }] };
    fake.pages.push('Step 1', 'Step 2', 'Step 3', 'Step 4');
    ai.script.push(read, read, read, read, { text: 'All four.' });
    const going = await chat.ended(await chat.send('Follow the page.'));
    expect(going.tools).toHaveLength(4);
    expect(going.text).toBe('All four.');
    ai.script.push(read, read, read, read);
    const same = await chat.ended(await chat.send('Read it again and again.'));
    expect(same.tools).toHaveLength(3);
    expect(ai.script.splice(0)).toEqual([]);
  });

  it('writes a file and shows the start of it under the line', async () => {
    const chat = await newChat('Gita');
    ai.script.push({ calls: [{ name: 'computer_write', args: { path: 'notes.md', content: 'hello' } }] });
    const reply = await chat.ended(await chat.send('Save a note.'));
    expect(offered()).toEqual(
      expect.arrayContaining(['computer_read', 'computer_write', 'computer_edit', 'computer_list', 'computer_search']),
    );
    expect(fake.files.at(-1)).toMatchObject({
      op: 'write',
      path: '/home/yana/notes.md',
      cwd: '/home/yana',
      timeZone: 'Asia/Riyadh',
    });
    expect(reply.tools[0]).toMatchObject({
      name: 'computer_write',
      status: 'done',
      summary: 'Wrote `~/notes.md`',
      computerFile: { path: '/home/yana/notes.md', preview: 'hello' },
    });
  });

  it('shows a file as pictures to a model that sees them', async () => {
    const service = yana.app.get(AiService);
    const sees = [
      vi.spyOn(service, 'seesImages').mockResolvedValue(true),
      vi.spyOn(service, 'toolImages').mockResolvedValue(true),
    ];
    const chat = await newChat('Dalia');
    ai.script.push({ calls: [{ name: 'computer_look', args: { path: '~/offer.docx' } }] });
    const reply = await chat.ended(await chat.send('Check the offer.'));
    expect(reply.tools[0]).toMatchObject({ status: 'done', summary: 'Looked at `~/offer.docx`' });
    expect(JSON.stringify(ai.requests.at(-1)?.messages)).toContain('image/jpeg');
    expect(String(ai.requests.at(-1)?.messages[0]?.content)).not.toContain('You have no computer_look');
    for (const spy of sees) spy.mockRestore();
    // A model that sees no pictures has no such tool, and is told what to do instead.
    await chat.ended(await chat.send('And with this model?'));
    expect(ai.requests.at(-1)?.tools?.map((tool) => tool.function.name)).not.toContain('computer_look');
    expect(String(ai.requests.at(-1)?.messages[0]?.content)).toContain('You have no computer_look');
  });

  it('says in clear words that a task got too long for a small model, and answers the next message', async () => {
    const window = (tokens: number) =>
      yana.db.pool.query(`update ai_connections set models = jsonb_set(models, '{0,contextWindow}', $1::jsonb)`, [
        String(tokens),
      ]);
    await window(32_000);
    // A model that never gave a count is asked all the same: only the careful, double count leaves no room.
    const first = await newChat('Hala');
    expect((await first.ended(await first.send('word '.repeat(1600)))).status).toBe('complete');
    const chat = await newChat('Tala');
    for (let n = 0; n < 20; n += 1)
      ai.script.push({
        calls: [{ name: 'computer_write', args: { path: `p${n}.md`, content: `${'word '.repeat(1200)}${n}` } }],
      });
    const reply = await chat.ended(await chat.send('Write a long book.'), 60_000);
    ai.script.length = 0;
    expect(reply.tools[0]).toMatchObject({ status: 'done' });
    expect(reply).toMatchObject({
      status: 'failed',
      error:
        'This task got too long for test-model. What it did so far is kept. Ask for a smaller part of it, or choose a model with a larger context window.',
    });
    expect((await chat.ended(await chat.send('And now?'))).status).toBe('complete');

    // A model that says what its first call took has room for the work already in the chat's first reply. The first call
    // fits by the careful, double count here, and the five files do not.
    await window(48_000);
    ai.counts = 1;
    const counted = await newChat('Nora');
    for (let n = 0; n < 5; n += 1)
      ai.script.push({
        calls: [{ name: 'computer_write', args: { path: `p${n}.md`, content: `${'word '.repeat(1200)}${n}` } }],
      });
    const book = await counted.ended(await counted.send('Write a book.'), 60_000);
    ai.counts = null;
    ai.script.length = 0;
    expect(book).toMatchObject({ status: 'complete', text: 'Done.' });
    expect(book.tools).toHaveLength(5);

    // Another new chat starts with that count: a first message of about a page fits.
    await window(32_000);
    const next = await newChat('Omar');
    expect((await next.ended(await next.send('word '.repeat(1600)))).status).toBe('complete');
    await window(128_000);
  }, 90_000);

  it('is not offered with Computer off', async () => {
    const chat = await newChat('Eli');
    expect((await owner.patch(`/api/assistants/${chat.assistantId}`, { computer: false })).status).toBe(200);
    await chat.ended(await chat.send('Hello'));
    expect(offered()).not.toContain('computer_run');
    expect(ai.requests.at(-1)?.messages[0]?.content).toContain('use apps or a computer');
    // Instead it can offer the person to turn the computer on: its call carries the offer, and runs nothing.
    expect(offered()).toContain('computer_offer');
    ai.script.push(
      { calls: [{ name: 'computer_offer', args: { reason: 'to run the script' } }] },
      { text: 'Turn it on and ask again.' },
    );
    const reply = await chat.ended(await chat.send('Run my script'));
    expect(reply.tools).toMatchObject([
      { name: 'computer_offer', status: 'done', summary: 'Offered to turn on the computer', computerOffer: true },
    ]);
    expect(ai.requests.at(-1)?.messages[0]?.content).toContain('when the work needs it, call computer_offer');
    // The offer reads nothing from outside.
    expect(outsideCall('computer_offer')).toBe(false);
    expect(outsideCall('computer_run')).toBe(true);
    expect(outsideCall('browser_read')).toBe(true);
    // With the computer on again, the offer is gone.
    expect((await owner.patch(`/api/assistants/${chat.assistantId}`, { computer: true })).status).toBe(200);
    await chat.ended(await chat.send('Hello again'));
    expect(offered()).toContain('computer_run');
    expect(offered()).not.toContain('computer_offer');
  });

  it('Stop ends a running command, and the computer stays awake while it runs', async () => {
    const chat = await newChat('Faris');
    ai.script.push({ calls: [{ name: 'computer_run', args: { command: 'hold' } }] });
    const id = await chat.send('Run the long job.');
    await vi.waitFor(() => expect(fake.holding).toBe(true), { timeout: 15_000, interval: 50 });
    // Idle by the clock, but busy: the minute's check leaves it running.
    await yana.db.pool.query(`update computers set last_used_at = now() - interval '1 hour' where assistant_id = $1`, [
      chat.assistantId,
    ]);
    await yana.app.get(ComputersService).tick();
    expect(fake.computers.get(chat.assistantId)?.running).toBe(true);
    expect((await owner.post(`/api/chats/${chat.chatId}/messages/${id}/stop`, { attempt: 1 })).status).toBeLessThan(
      300,
    );
    await vi.waitFor(() => expect(fake.dropped).toBe(1), { timeout: 15_000, interval: 50 });
    const reply = await chat.ended(id);
    expect(reply.tools[0]).toMatchObject({ name: 'computer_run', status: 'failed' });
  });
});

describe('the vault’s variables in commands', () => {
  const TOKEN = 'ghp_firstTokenValue123';
  const CHANGED = 'ghp_secondTokenValue456';
  const NOTION = 'secret_notionKeyValue789';
  const envOf = (index = -1) => fake.runs.at(index)?.env as Record<string, string> | undefined;

  it('gives a command the variables and the keys given to commands, and hides their values', async () => {
    const vault = `/api/spaces/${spaceId}/vault`;
    const save = async (body: Record<string, unknown>) => {
      const saved = await owner.post(vault, body);
      expect(saved.status).toBe(201);
      return saved.json.id as string;
    };
    const notion = { title: 'Notion', address: 'https://api.notion.com', key: NOTION, sentAs: 'bearer' };
    const token = await save({ kind: 'variable', name: 'GITHUB_TOKEN', value: TOKEN });
    const asks = await save({ kind: 'variable', name: 'ASKS_TOKEN', value: 'asks-each-time-value' });
    const kept = await save({ kind: 'variable', name: 'KEPT_TOKEN', value: 'kept-from-hana-value' });
    await save({ kind: 'variable', name: 'OLD_TOKEN', value: 'expired-token-value', expires: '2020-01-01' });
    await save({ ...notion, commandVar: 'NOTION_TOKEN' });
    await save({ ...notion, title: 'Notion, not for commands' });
    const chat = await newChat('Hana');
    expect((await owner.put(`${vault}/${asks}/access`, { except: [], ask: true })).status).toBeLessThan(300);
    expect(
      (await owner.put(`${vault}/${kept}/access`, { except: [chat.assistantId], ask: false })).status,
    ).toBeLessThan(300);

    ai.script.push({ calls: [{ name: 'computer_run', args: { command: 'printenv GITHUB_TOKEN' } }] });
    const reply = await chat.ended(await chat.send('Print the token.'));
    expect(ai.requests.at(-1)?.messages[0]?.content).toContain('as $NAME; vault_list names them');
    // Ask me each time does not ask for a variable; a kept or expired item, and a key without a name, are not given.
    expect(envOf()).toEqual({ GITHUB_TOKEN: TOKEN, ASKS_TOKEN: 'asks-each-time-value', NOTION_TOKEN: NOTION });
    const told = () =>
      (ai.requests.at(-1)?.messages.filter((message) => message.role === 'tool') ?? [])
        .map((message) => message.content)
        .join('');
    expect(told()).toContain('[hidden]\\n[hidden]');
    expect(reply.tools[0]?.computer).toMatchObject({
      command: 'printenv GITHUB_TOKEN',
      output: '[hidden]\n[hidden]\n',
    });

    // Changed while the reply runs: the next command gets the new value, hidden in its result, its line and the reply.
    fake.afterRun = async () => {
      fake.afterRun = undefined;
      expect((await owner.patch(`${vault}/${token}`, { name: 'GITHUB_TOKEN', value: CHANGED })).status).toBe(200);
    };
    ai.script.push(
      { calls: [{ name: 'computer_run', args: { command: 'true' } }] },
      { calls: [{ name: 'computer_run', args: { command: 'printenv GITHUB_TOKEN' } }] },
    );
    const second = await chat.ended(await chat.send('Print it again.'));
    expect(envOf()?.GITHUB_TOKEN).toBe(CHANGED);
    expect(second.tools[1]?.computer?.output).toBe('[hidden]\n[hidden]\n');
    // Nothing the tools gave the model holds a value (the model's own command, which it wrote, does).
    const given = JSON.stringify(
      ai.requests.flatMap((request) => request.messages.filter((message) => message.role === 'tool')),
    );
    for (const value of [TOKEN, CHANGED, NOTION, btoa(CHANGED)]) expect(given).not.toContain(value);
    // No saved row of the chat holds a value.
    const rows = await yana.db.pool.query(
      `select m::text as row from messages m where chat_id = $1
       union all select output from dbos.operation_outputs where output is not null`,
      [chat.chatId],
    );
    expect(rows.rows.length).toBeGreaterThan(4);
    for (const value of [TOKEN, CHANGED, NOTION, btoa(CHANGED)]) expect(JSON.stringify(rows.rows)).not.toContain(value);
    // A file read back that holds the value: hidden for the model and in the saved step.
    fake.envFile = CHANGED;
    ai.script.push({ calls: [{ name: 'computer_read', args: { path: '.env' } }] });
    await chat.ended(await chat.send('Read the .env file.'));
    const read = ai.requests.at(-1)?.messages.findLast((message) => message.role === 'tool')?.content ?? '';
    expect(read).toContain('TOKEN=[hidden]');
    const steps = await yana.db.pool.query(
      `select count(*)::int as n from dbos.operation_outputs where output like $1`,
      [`%${CHANGED}%`],
    );
    expect(steps.rows[0].n).toBe(0);
    // A value the model writes into a command itself is hidden in the command's line.
    ai.script.push({ calls: [{ name: 'computer_run', args: { command: `echo ${CHANGED}` } }] });
    const third = await chat.ended(await chat.send('Echo it.'));
    expect(third.tools[0]).toMatchObject({ summary: 'Ran `echo [hidden]`', computer: { command: 'echo [hidden]' } });
    // A folder named after a value: the model reads [hidden], and the next command still starts in the real folder.
    ai.script.push(
      { calls: [{ name: 'computer_run', args: { command: `cd-to ${CHANGED}` } }] },
      { calls: [{ name: 'computer_run', args: { command: 'ls' } }] },
    );
    await chat.ended(await chat.send('Go to the folder.'));
    expect(fake.runs.at(-1)).toMatchObject({ command: 'ls', cwd: `/home/yana/${CHANGED}` });
  });

  it('gives no variables to the file tools', async () => {
    const chat = await newChat('Ivo');
    ai.script.push({ calls: [{ name: 'computer_write', args: { path: 'a.txt', content: 'hi' } }] });
    await chat.ended(await chat.send('Save a file.'));
    expect(fake.files.at(-1)).not.toHaveProperty('env');
  });
});

describe('signing in with a login of the vault', () => {
  const PASSWORD = 'Login!pass-48151623';
  const PIN = 'pin-734921';
  const vaultOf = () => `/api/spaces/${spaceId}/vault`;
  const login = {
    kind: 'login',
    title: 'GitHub',
    address: 'https://www.github.com/login',
    more: ['https://gist.github.com'],
    username: 'omar-h',
    password: PASSWORD,
    fields: [
      { label: 'PIN', secret: true, value: PIN },
      { label: 'Customer number', secret: false, value: 'C-1029' },
    ],
  };
  const fill = (field: string, ref: string, name = 'GitHub') => ({ kind: 'fill_login', ref, login: name, field });
  const signIn = [fill('Username', 'e1'), fill('Password', 'e2'), { kind: 'click', ref: 'e3' }];
  const card = (chat: Awaited<ReturnType<typeof newChat>>, id: string) =>
    vi.waitFor(
      async () => {
        const call = (await chat.replyOf(id))?.tools.find((one) => one.status === 'waiting' && one.approval);
        if (!call?.approval) throw new Error('No card yet');
        return call.approval;
      },
      { timeout: 15_000, interval: 50 },
    );
  const told = () => ai.requests.at(-1)?.messages.findLast((message) => message.role === 'tool')?.content ?? '';
  let id: string;

  it('lists the login without its password, and types its fields by name', async () => {
    const saved = await owner.post(vaultOf(), login);
    expect(saved.status).toBe(201);
    id = saved.json.id;
    const chat = await newChat('Jana');
    ai.script.push({ calls: [{ name: 'vault_list', args: {} }] });
    const listed = await chat.ended(await chat.send('Which logins do you have?'));
    expect(listed.tools[0]?.summary).toMatch(/^Looked in the vault: 1 login/);
    expect(JSON.parse(told()).logins).toEqual([
      {
        id,
        title: 'GitHub',
        sites: ['https://www.github.com', 'https://gist.github.com'],
        username: 'omar-h',
        fields: [
          { label: 'PIN', hidden: true },
          { label: 'Customer number', value: 'C-1029' },
        ],
      },
    ]);
    expect(ai.requests.at(-1)?.messages[0]?.content).toContain('fill_login steps of browser_act');

    const before = fake.browsers.length;
    ai.script.push({
      calls: [
        { name: 'browser_act', args: { steps: [...signIn, fill('pin', 'e4', id), fill('Customer number', 'e5')] } },
      ],
    });
    const reply = await chat.ended(await chat.send('Sign in to GitHub.'));
    const sites = ['https://www.github.com', 'https://gist.github.com'];
    expect(fake.browsers.slice(before).at(-1)).toEqual({
      tool: 'act',
      steps: [
        { kind: 'secret', ref: 'e1', value: 'omar-h', sites, hidden: false },
        { kind: 'secret', ref: 'e2', value: PASSWORD, sites, hidden: true },
        { kind: 'click', ref: 'e3' },
        { kind: 'secret', ref: 'e4', value: PIN, sites, hidden: true },
        { kind: 'secret', ref: 'e5', value: 'C-1029', sites, hidden: false },
      ],
    });
    expect(reply.tools[0]).toMatchObject({
      status: 'done',
      summary:
        'Filled “Username” from GitHub · Filled “Password” from GitHub · Clicked “Sign in” · Filled “Password” from GitHub · Filled “Username” from GitHub',
    });
    const history = (await owner.get(`${vaultOf()}/${id}/history`)).json as { what: string; field: string }[];
    expect(history.filter((one) => one.what === 'used').map((one) => one.field)).toEqual(
      expect.arrayContaining(['Jana: typed the password on github.com', 'Jana: typed PIN on github.com']),
    );
    // No value in what the model got or in a saved row.
    const rows = await yana.db.pool.query(
      `select m::text as row from messages m where chat_id = $1
       union all select output from dbos.operation_outputs where output is not null
       union all select inputs from dbos.workflow_status where inputs is not null`,
      [chat.chatId],
    );
    for (const value of [PASSWORD, PIN]) {
      expect(JSON.stringify(ai.requests)).not.toContain(value);
      expect(JSON.stringify(rows.rows)).not.toContain(value);
    }

    // A field the login does not have, a login that does not exist, a step without its login: nothing is sent.
    for (const [steps, said] of [
      [[fill('otp', 'e1')], 'GitHub has no field “otp”. Its fields: username, password, PIN, Customer number'],
      [[fill('password', 'e1', 'GitLab')], 'There is no such login for you'],
      [[{ kind: 'fill_login', ref: 'e1' }], 'needs ref, login and field'],
    ] as const) {
      const sent = fake.browsers.length;
      ai.script.push({ calls: [{ name: 'browser_act', args: { steps } }] });
      const refused = await chat.ended(await chat.send('Try that.'));
      expect(refused.tools[0]?.status).toBe('failed');
      expect(told()).toContain(said);
      expect(fake.browsers.length).toBe(sent);
    }
  });

  it('types a login of a device without https there, and no emailed code on a page without https', async () => {
    const router = await owner.post(vaultOf(), {
      kind: 'login',
      title: 'Router',
      address: 'http://192.168.1.1',
      username: 'admin',
      password: PASSWORD,
      unencrypted: true,
    });
    expect(router.status).toBe(201);
    const chat = await newChat('Jana');
    const before = fake.browsers.length;
    const code = { kind: 'fill_code', ref: 'e2', from: 'email', code: '418295' };
    ai.script.push(
      { calls: [{ name: 'browser_act', args: { steps: [fill('Password', 'e2', 'Router')] } }] },
      { calls: [{ name: 'browser_act', args: { steps: [code] } }] },
    );
    await chat.ended(await chat.send('Sign in to my router.'));
    const secrets = fake.browsers.slice(before).flatMap((one) => (one.tool === 'act' ? one.steps : []));
    expect(secrets[0]).toEqual({
      kind: 'secret',
      ref: 'e2',
      value: PASSWORD,
      sites: ['http://192.168.1.1'],
      hidden: true,
      http: true,
    });
    for (const one of secrets.slice(1)) expect(one).not.toHaveProperty('http');
    expect((await owner.request('DELETE', `${vaultOf()}/${router.json.id}`)).status).toBeLessThan(300);
  });

  it('asks on a card for a login set to Ask me each time, and types only what was allowed', async () => {
    const chat = await newChat('Karim');
    expect((await owner.put(`${vaultOf()}/${id}/access`, { except: [], ask: true })).status).toBeLessThan(300);
    const fills = signIn.slice(0, 2);

    // With other steps in the call: refused, no card.
    let sent = fake.browsers.length;
    ai.script.push({ calls: [{ name: 'browser_act', args: { steps: signIn } }] });
    const mixed = await chat.ended(await chat.send('Sign in.'));
    expect(mixed.tools[0]?.status).toBe('failed');
    expect(told()).toContain(
      'GitHub asks the person each time: send its password or code in a call that holds only this login’s fill_login and fill_code steps',
    );
    expect(fake.browsers.length).toBe(sent);

    // The user name alone is typed without a card, with other steps too: the list shows it already.
    ai.script.push({ calls: [{ name: 'browser_act', args: { steps: [signIn[0], signIn[2]] } }] });
    expect((await chat.ended(await chat.send('Type my user name.'))).tools[0]?.status).toBe('done');
    expect(fake.browsers.length).toBe(sent + 1);
    sent = fake.browsers.length;

    // Alone: the card, then the typing after Allow.
    ai.script.push({ calls: [{ name: 'browser_act', args: { steps: fills } }] });
    const asked = await chat.send('Sign in again.');
    const shown = await card(chat, asked);
    expect(shown).toMatchObject({
      action: 'sign in to github.com with GitHub',
      detail: 'It will fill: user name, password.',
    });
    expect(fake.browsers.length).toBe(sent);
    expect((await owner.post(`/api/approvals/${shown.id}`, { decision: 'allow' })).status).toBeLessThan(300);
    expect((await chat.ended(asked)).tools[0]?.status).toBe('done');
    expect(fake.browsers.length).toBe(sent + 1);

    // Deny: nothing is typed.
    sent = fake.browsers.length;
    ai.script.push({ calls: [{ name: 'browser_act', args: { steps: fills } }] });
    const denied = await chat.send('And again.');
    await owner.post(`/api/approvals/${(await card(chat, denied)).id}`, { decision: 'deny' });
    expect((await chat.ended(denied)).tools[0]?.status).not.toBe('done');
    expect(fake.browsers.length).toBe(sent);

    // Changed while the card waits: not typed; the next try asks again.
    ai.script.push(
      { calls: [{ name: 'browser_act', args: { steps: fills } }] },
      { calls: [{ name: 'browser_act', args: { steps: fills } }] },
    );
    const changed = await chat.send('Once more.');
    const first = await card(chat, changed);
    const { kind: _kind, password: _password, ...rest } = login;
    expect((await owner.patch(`${vaultOf()}/${id}`, { ...rest, fields: [], username: 'omar-2' })).status).toBe(200);
    await owner.post(`/api/approvals/${first.id}`, { decision: 'allow' });
    const second = await vi.waitFor(
      async () => {
        const now = await card(chat, changed);
        if (now.id === first.id) throw new Error('The first card still');
        return now;
      },
      { timeout: 15_000, interval: 50 },
    );
    expect(fake.browsers.length).toBe(sent);
    await owner.post(`/api/approvals/${second.id}`, { decision: 'allow' });
    await chat.ended(changed);
    expect(fake.browsers.at(-1)?.steps).toMatchObject([{ value: 'omar-2' }, { value: PASSWORD }]);
  });

  it('signs in without a card after Always allow, also with other steps, until the login’s access changes', async () => {
    const chat = await newChat('Dana');
    await owner.put(`${vaultOf()}/${id}/access`, { except: [], ask: true });
    const fills = signIn.slice(0, 2);
    ai.script.push(
      { calls: [{ name: 'browser_act', args: { steps: fills } }] },
      { calls: [{ name: 'browser_act', args: { steps: signIn } }] },
    );
    const asked = await chat.send('Sign in.');
    const shown = await card(chat, asked);
    expect(shown).toMatchObject({ always: true, vaultUse: 'login' });
    await owner.post(`/api/approvals/${shown.id}`, { decision: 'always' });
    const first = await chat.ended(asked);
    expect(first.tools.map((call) => call.status)).toEqual(['done', 'done']);
    expect(first.tools[1]?.approval).toBeUndefined();

    ai.script.push({ calls: [{ name: 'browser_act', args: { steps: signIn } }] });
    const later = await chat.ended(await chat.send('Sign in again.'));
    expect(later.tools[0]).toMatchObject({ status: 'done' });
    expect(later.tools[0]?.approval).toBeUndefined();

    // Used freely, then set to ask again: the assistant asks anew.
    await owner.put(`${vaultOf()}/${id}/access`, { except: [], ask: false });
    await owner.put(`${vaultOf()}/${id}/access`, { except: [], ask: true });
    ai.script.push({ calls: [{ name: 'browser_act', args: { steps: fills } }] });
    const anew = await chat.send('And now.');
    await owner.post(`/api/approvals/${(await card(chat, anew)).id}`, { decision: 'deny' });
    await chat.ended(anew);
  });

  it('types nothing from a login kept from the assistant or expired', async () => {
    const chat = await newChat('Lama');
    await owner.put(`${vaultOf()}/${id}/access`, { except: [chat.assistantId], ask: false });
    const sent = fake.browsers.length;
    ai.script.push(
      { calls: [{ name: 'browser_act', args: { steps: signIn } }] },
      { calls: [{ name: 'vault_list', args: {} }] },
    );
    await chat.ended(await chat.send('Sign in.'));
    expect(JSON.parse(told()).logins).toEqual([]);
    expect(fake.browsers.length).toBe(sent);
    await owner.put(`${vaultOf()}/${id}/access`, { except: [], ask: false });
    await yana.db.pool.query(`update vault_items set expires_on = '2020-01-01' where id = $1`, [id]);
    ai.script.push({ calls: [{ name: 'browser_act', args: { steps: signIn } }] });
    await chat.ended(await chat.send('Sign in now.'));
    expect(told()).toContain('There is no such login for you');
    expect(fake.browsers.length).toBe(sent);
  });
});

describe('a routine with the computer', () => {
  const routine = async (assistantId: string, extra: Record<string, unknown> = {}) => {
    const path = `/api/assistants/${assistantId}/routines`;
    const made = await owner.post(path, { kind: 'work', name: 'Balance', message: 'Tell me my balance.', ...extra });
    expect(made.status).toBe(201);
    const item = `${path}/${made.json.id}`;
    const ended = async () =>
      vi.waitFor(
        async () => {
          const [run] = (await owner.get(`${item}/runs`)).json;
          if (!run || run.status === 'running') throw new Error('Still running');
          return run;
        },
        { timeout: 20_000, interval: 50 },
      );
    return { item, id: made.json.id as string, ended, start: () => owner.post(`${item}/runs`) };
  };
  const last = async (chat: Awaited<ReturnType<typeof newChat>>) =>
    ((await owner.get(`/api/assistants/${chat.assistantId}/chat`)).json.messages as ChatMessage[]).at(-1);
  const act = (kind = 'click') => ({ calls: [{ name: 'browser_act', args: { steps: [{ kind, ref: 'e1' }] } }] });
  const open = { calls: [{ name: 'browser_open', args: { url: 'https://bank.example/' } }] };
  const told = () => ai.requests.at(-1)?.messages.findLast((message) => message.role === 'tool')?.content ?? '';

  it('runs commands, opens and uses pages, and neither pays nor asks the person to help', async () => {
    const chat = await newChat('Salma');
    const { start, ended } = await routine(chat.assistantId);
    ai.script.push({ calls: [{ name: 'computer_run', args: { command: 'echo hi' } }] }, open, act(), {
      text: 'Your balance is 12.',
    });
    fake.nextFill = {
      ok: false,
      completed: 0,
      payment: {
        button: 'Pay',
        total: { shown: '84.00 SAR', amount: 84, currency: 'SAR' },
        url: 'https://bank.example/',
      },
    };
    expect((await start()).status).toBe(201);
    expect(await ended()).toMatchObject({ status: 'complete' });
    expect(await last(chat)).toMatchObject({ text: 'Your balance is 12.', routine: { kind: 'work' } });
    expect(offered()).toEqual(expect.arrayContaining(['computer_run', 'computer_read', 'browser_open', 'browser_act']));
    expect(offered()).not.toEqual(expect.arrayContaining(['browser_pay']));
    expect(offered()).not.toEqual(expect.arrayContaining(['computer_needs_you']));
    expect(told()).toContain('A routine does not pay');
    expect(fake.runs.at(-1)).toMatchObject({ command: 'echo hi' });
    expect(fake.runs.at(-1)).toMatchObject({ job: true, timeoutSeconds: 120 });
    expect(offered()).not.toContain('computer_jobs');
    const system = ai.requests.at(-1)?.messages[0]?.content ?? '';
    expect(system).toContain('No one is at the computer now');
    expect(system).not.toContain('computer_needs_you');
    expect(system).not.toContain('background job');
    expect(system).not.toContain('ask the person first');
  });

  const waiting = (chat: Awaited<ReturnType<typeof newChat>>) =>
    vi.waitFor(
      async () => {
        const { rows } = await yana.db.pool.query(
          "select id from computer_jobs where assistant_id = $1 and status = 'running'",
          [chat.assistantId],
        );
        if (!rows[0]) throw new Error('No job yet');
        return rows[0].id as string;
      },
      { timeout: 15_000, interval: 50 },
    );
  const long = { calls: [{ name: 'computer_run', args: { command: 'long build' } }] };

  it('waits for a long command, also across a restart, and reports its result once', async () => {
    const chat = await newChat('Salma');
    const { start, ended } = await routine(chat.assistantId);
    ai.script.push(long, { text: 'The build is ready.' });
    await start();
    const id = await waiting(chat);
    const asked = ai.requests.length;
    await yana.restart();
    fake.jobs.set(id, { state: 'done', code: 0, output: 'built in 40 minutes' });
    await yana.app.get(ComputerJobs).check();
    expect(await ended()).toMatchObject({ status: 'complete' });
    expect(ai.requests.length).toBe(asked + 1);
    expect(JSON.parse(told())).toMatchObject({ exitCode: 0, output: 'built in 40 minutes' });
    expect(fake.runs.filter((run) => run.runId === id)).toHaveLength(1);
    const { messages } = (await owner.get(`/api/assistants/${chat.assistantId}/chat`)).json;
    expect(messages.map((message: ChatMessage) => message.text)).toEqual(['The build is ready.']);
  });

  it('starts the next command of the same step only after the long one, and keeps the job out of the chat', async () => {
    const chat = await newChat('Salma');
    const { start, ended } = await routine(chat.assistantId);
    const next = { name: 'computer_run', args: { command: 'echo next' } };
    ai.script.push({ calls: [...long.calls, next] }, { text: 'Both are done.' });
    await start();
    const id = await waiting(chat);
    expect(await yana.app.get(ComputerJobs).list(chat.assistantId)).toEqual([]);
    await new Promise((done) => setTimeout(done, 500));
    expect(fake.runs.at(-1)).toMatchObject({ command: 'long build' });
    fake.jobs.set(id, { state: 'done', code: 0, output: 'built' });
    await yana.app.get(ComputerJobs).check();
    expect(await ended()).toMatchObject({ status: 'complete' });
    expect(fake.runs.at(-1)).toMatchObject({ command: 'echo next' });
  });

  it('ends the job when the run is stopped or fails, and says when it was lost', async () => {
    const chat = await newChat('Salma');
    const { item, id, start, ended } = await routine(chat.assistantId);
    ai.script.push(long);
    await start();
    const stopped = await waiting(chat);
    const [run] = (await owner.get(`${item}/runs`)).json;
    expect((await owner.post(`${item}/runs/${run.id}/stop`)).status).toBeLessThan(300);
    expect(fake.jobs.get(stopped)?.state).toBe('stopped');
    await yana.app.get(ComputerJobs).check();

    ai.script.push(long, { text: 'The build was lost.' });
    await start();
    fake.jobs.delete(await waiting(chat));
    await yana.app.get(ComputerJobs).check();
    expect(await ended()).toMatchObject({ status: 'complete' });
    expect(told()).toContain('so it is lost');
    expect(await last(chat)).toMatchObject({ text: 'The build was lost.' });

    ai.script.push(long);
    await start();
    const left = await waiting(chat);
    await yana.db.pool.query("update routine_runs set status = 'failed' where routine_id = $1 and status = 'running'", [
      id,
    ]);
    await yana.app.get(ComputerJobs).stopLeft();
    expect(fake.jobs.get(left)?.state).toBe('stopped');
  });

  it('sees and uses the screen with a model that sees pictures, of which only the newest go', async () => {
    const chat = await newChat('Salma');
    const { start, ended } = await routine(chat.assistantId);
    const service = yana.app.get(AiService);
    const sees = [vi.spyOn(service, 'seesImages').mockResolvedValue(true)];
    sees.push(vi.spyOn(service, 'toolImages').mockResolvedValue(true));
    const look = { calls: [{ name: 'screen_look', args: {} }] };
    const press = { calls: [{ name: 'screen_act', args: { actions: [{ action: 'click', x: 5, y: 5 }] } }] };
    ai.script.push(look, press, look, look, { text: 'It shows a form.' });
    await start();
    expect(await ended()).toMatchObject({ status: 'complete' });
    for (const spy of sees) spy.mockRestore();
    expect(offered()).toEqual(expect.arrayContaining(['screen_look', 'screen_act']));
    const asked = ai.requests.at(-1)?.messages ?? [];
    expect(String(asked[0]?.content)).toContain('screen_look shows it to you');
    expect(String(asked[0]?.content)).not.toContain('take control of it');
    const shown = asked.filter((message) => message.role === 'tool').map((message) => JSON.stringify(message.content));
    expect(shown.map((content) => content.includes('An earlier picture of the screen'))).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(shown.map((content) => content.includes('image/png'))).toEqual([false, true, true, true]);
    expect(
      (
        await yana.db.pool.query(
          'select 1 from screen_pictures p join messages m on m.id = p.message_id join chats c on c.id = m.chat_id where c.assistant_id = $1',
          [chat.assistantId],
        )
      ).rowCount,
    ).toBe(0);
  });

  it('does not pay through the screen either', async () => {
    const chat = await newChat('Salma');
    const { start, ended } = await routine(chat.assistantId);
    const service = yana.app.get(AiService);
    const sees = [
      vi.spyOn(service, 'seesImages').mockResolvedValue(true),
      vi.spyOn(service, 'toolImages').mockResolvedValue(true),
    ];
    const press = { calls: [{ name: 'screen_act', args: { actions: [{ action: 'click', x: 5, y: 5 }] } }] };
    ai.script.push(open, act(), press, { text: 'Ready to pay.' });
    fake.nextFill = {
      ok: false,
      completed: 0,
      url: 'https://bank.example/',
      payment: { button: 'Pay', total: null, url: 'https://bank.example/' },
    };
    const before = fake.screens.length;
    await start();
    await ended();
    for (const spy of sees) spy.mockRestore();
    expect(told()).toContain('a routine does not pay');
    expect(fake.screens.length).toBe(before);
  });

  it('has none with Computer off', async () => {
    const chat = await newChat('Salma');
    await owner.patch(`/api/assistants/${chat.assistantId}`, { computer: false });
    const { start, ended } = await routine(chat.assistantId);
    await start();
    await ended();
    expect(offered()).toContain('vault_list');
    expect(offered().filter((name) => /^(computer|browser)_/.test(name))).toEqual([]);
  });

  it('started by a request, has it only when the person turned that on', async () => {
    const chat = await newChat('Salma');
    const { item, start, ended } = await routine(chat.assistantId, { webhook: true });
    const key: string = (await owner.post(`${item}/hook/key`)).json.key;
    const send = async () => {
      const count = (await owner.get(`${item}/runs`)).json.length;
      const sent = await yana.app
        .getHttpAdapter()
        .getInstance()
        .inject({
          method: 'POST',
          url: `/api/hooks/${item.split('/').at(-1)}`,
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          payload: '{"build":"failed"}',
        });
      expect(sent.statusCode).toBe(202);
      await vi.waitFor(async () => expect((await owner.get(`${item}/runs`)).json).toHaveLength(count + 1));
      await ended();
    };
    await send();
    expect(offered()).not.toContain('computer_run');
    const same = { kind: 'work', name: 'Balance', message: 'Tell me my balance.' };
    expect((await owner.put(item, { ...same, webhook: true, computer: true })).json).toMatchObject({ computer: true });
    await send();
    expect(offered()).toContain('computer_run');
    // Another change keeps it; leaving the address forgets it.
    expect((await owner.put(item, { ...same, message: 'Shorter.' })).json).toMatchObject({ computer: true });
    expect((await owner.put(item, { ...same, webhook: false, schedule: null })).json).toMatchObject({
      computer: false,
    });
    expect(start).toBeDefined();
  });

  it('that reports only when needed stays quiet when a step worked in the end, and fails when it did not', async () => {
    const chat = await newChat('Salma');
    const { start, ended } = await routine(chat.assistantId, { onlyWhenNeeded: true });
    const missed = { ok: false, page: 'Loading', error: 'The button is covered.', completed: 0 };
    fake.nextFill = missed;
    ai.script.push(open, act(), { calls: [{ name: 'browser_read', args: {} }] }, { text: 'NO_REPORT' });
    await start();
    expect(await ended()).toMatchObject({ status: 'quiet' });
    fake.nextFill = missed;
    ai.script.push(open, act(), { text: 'NO_REPORT' });
    await start();
    expect(await ended()).toMatchObject({ status: 'failed', failure: 'check' });
    // A file that was read does not make up for it.
    const file = await owner.upload(`/api/assistants/${chat.assistantId}/files`, 'dates.txt', Buffer.from('Monday.'));
    fake.nextFill = missed;
    const read = { calls: [{ name: 'file_read', args: { id: file.json.id } }] };
    ai.script.push(open, act(), read, { text: 'NO_REPORT' });
    await start();
    expect(await ended()).toMatchObject({ status: 'failed', failure: 'check' });
  });

  it('keeps the browser for one work until it ends, or while the other waits for the person', async () => {
    const chat = await newChat('Salma');
    const computers = yana.app.get(ComputersService);
    const signal = new AbortController().signal;
    const morning = { id: 'run-1', name: 'the routine “Balance”' };
    const reply = { id: 'reply-1', name: 'the chat' };
    const steps = [{ kind: 'click' as const, ref: 'e1' }];
    const use = (holder: typeof reply, states: unknown[] = []) =>
      computers.browser(chat.assistantId, { tool: 'act', steps }, signal, (now) => states.push(now), holder);
    await use(morning);
    const states: unknown[] = [];
    let done = false;
    const waiting = use(reply, states).then((result) => {
      done = true;
      return result;
    });
    await vi.waitFor(() => expect(states).toContainEqual({ usedBy: 'the routine “Balance”' }));
    // The one that has it goes on.
    expect((await use(morning)).handedBack).toBe(false);
    expect(done).toBe(false);
    computers.letGo(chat.assistantId, morning.id);
    expect((await waiting).handedBack).toBe(false);
    // Waiting for the person, it is lent; its next steps are not done on a page it does not know.
    computers.lend(chat.assistantId, reply.id);
    expect((await use(morning)).handedBack).toBe(false);
    computers.letGo(chat.assistantId, morning.id);
    expect(await use(reply)).toMatchObject({ handedBack: true, byWork: true });
    expect((await use(reply)).handedBack).toBe(false);
    computers.letGo(chat.assistantId, reply.id);
  });

  it('a stopped reply waits no longer for the browser', async () => {
    const chat = await newChat('Salma');
    const computers = yana.app.get(ComputersService);
    const stop = new AbortController();
    await computers.browser(chat.assistantId, { tool: 'read' }, stop.signal, () => {}, { id: 'a', name: 'a' });
    const waits = computers.browser(chat.assistantId, { tool: 'read' }, stop.signal, () => stop.abort(), {
      id: 'b',
      name: 'b',
    });
    await expect(waits).rejects.toMatchObject({ code: 'stopped' });
    computers.letGo(chat.assistantId, 'a');
  });
});

describe('uploading a file to a website', () => {
  it('asks on a card with the file and the site: Deny sends nothing, Allow does, and Never ask runs', async () => {
    const upload = { name: 'browser_act', args: { steps: [{ kind: 'upload', paths: ['~/Files/cv.pdf'] }] } };
    const open = { calls: [{ name: 'browser_open', args: { url: 'https://jobs.example/apply' } }] };
    const chat = await newChat('Huda');
    const uploads = () =>
      fake.browsers.filter((one) => (one.steps as { kind: string }[] | undefined)?.[0]?.kind === 'upload').length;
    const answered = async (decision: string) => {
      fake.nextFill = undefined;
      ai.script.push(open, { calls: [upload] });
      const sent = await chat.send('Send my CV to the jobs site.');
      const card = await vi.waitFor(
        async () => {
          const call = (await chat.replyOf(sent))?.tools.find((one) => one.status === 'waiting');
          if (!call?.approval) throw new Error('No card yet');
          return call.approval;
        },
        { timeout: 15_000, interval: 50 },
      );
      expect(card.action).toMatch(/^upload cv\.pdf to /);
      expect(card.always).toBeUndefined();
      expect((await owner.post(`/api/approvals/${card.id}`, { decision })).status).toBeLessThan(300);
      return chat.ended(sent);
    };
    const before = uploads();
    expect((await answered('deny')).tools[1]).toMatchObject({
      status: 'failed',
      summary: expect.stringContaining('Not allowed: upload cv.pdf'),
    });
    expect(uploads()).toBe(before);
    await answered('allow');
    expect(uploads()).toBe(before + 1);
    expect((await owner.put('/api/me/approvals', { mode: 'never' })).status).toBe(204);
    try {
      ai.script.push(open, { calls: [upload] });
      await chat.ended(await chat.send('Send it again.'));
      expect(uploads()).toBe(before + 2);
    } finally {
      await owner.put('/api/me/approvals', { mode: 'ask' });
    }
  });
});

describe('typing a one-time code', () => {
  const vaultOf = () => `/api/spaces/${spaceId}/vault`;
  const SECRET_KEY = 'JBSWY3DPEHPK3PXP';
  const BACKUP = ['backup-aa11', 'backup-bb22', 'backup-cc33'];
  const login = {
    kind: 'login',
    title: 'Forge',
    address: 'https://forge.example',
    more: [],
    username: 'omar',
    password: 'Forge!pass-9041',
    fields: [],
    totp: SECRET_KEY,
    backup: BACKUP.join('\n'),
  };
  const open = { name: 'browser_open', args: { url: 'https://forge.example/2fa' } };
  const act = (...steps: Record<string, unknown>[]) => ({ calls: [{ name: 'browser_act', args: { steps } }] });
  const code = (from: string, extra: Record<string, unknown> = {}) => ({
    kind: 'fill_code',
    ref: 'e1',
    from,
    ...extra,
  });
  const verify = { kind: 'click', ref: 'e2' };
  const texted = code('person', { reason: 'Forge sent a code to your phone.' });
  const told = () => ai.requests.at(-1)?.messages.findLast((message) => message.role === 'tool')?.content ?? '';
  const card = (chat: Awaited<ReturnType<typeof newChat>>, reply: string, not?: string) =>
    vi.waitFor(
      async () => {
        const call = (await chat.replyOf(reply))?.tools.find((one) => one.status === 'waiting' && one.approval);
        if (!call?.approval || call.approval.id === not) throw new Error('No card yet');
        return call.approval;
      },
      { timeout: 15_000, interval: 50 },
    );
  const typed = () => (fake.browsers.at(-1)?.steps as { value: string }[] | undefined)?.[0]?.value ?? '';
  const saved = async (value: string) => {
    const rows = await yana.db.pool.query(
      `select m::text as row from messages m union all select a::text from approvals a
       union all select output from dbos.operation_outputs where output is not null
       union all select inputs from dbos.workflow_status where inputs is not null`,
    );
    return JSON.stringify(rows.rows).includes(value) || JSON.stringify(ai.requests).includes(value);
  };
  let id: string;

  it('types the authenticator’s code without asking, waits for a new one, and stops after three', async () => {
    const made = await owner.post(vaultOf(), login);
    expect(made.status).toBe(201);
    id = made.json.id;
    const chat = await newChat('Maha');
    ai.script.push(
      { calls: [{ name: 'vault_list', args: {} }] },
      act(code('authenticator', { login: 'Forge' }), verify),
    );
    const reply = await chat.ended(await chat.send('Sign in to Forge.'));
    const listed = ai.requests.at(-1)?.messages.filter((one) => one.role === 'tool')[0]?.content ?? '{}';
    expect(JSON.parse(listed).logins.find((one: { id: string }) => one.id === id)).toMatchObject({
      authenticator: true,
      backupCodes: 3,
    });
    expect(reply.tools[1]?.summary).toBe('Filled the code from Forge · Clicked “Sign in”');
    expect(fake.browsers.at(-1)?.steps).toEqual([
      expect.objectContaining({ kind: 'secret', hidden: true, code: true, sites: ['https://forge.example'] }),
      verify,
    ]);
    const first = typed();
    expect(first).toMatch(/^\d{6}$/);
    expect(await saved(first)).toBe(false);

    // The same code is never sent twice: with a short period, the next call waits for the next one.
    await owner.patch(`${vaultOf()}/${id}`, {
      ...login,
      kind: undefined,
      backup: undefined,
      totp: `otpauth://totp/Forge?secret=${SECRET_KEY}&period=15`,
    });
    const before = fake.browsers.length;
    ai.script.push(...['e1', 'e4', 'e5', 'e6'].map((ref) => act(code('authenticator', { login: id, ref }))));
    const limited = await chat.ended(await chat.send('Again.'), 90_000);
    const sent = fake.browsers.slice(before).map((one) => (one.steps as { value: string }[])[0]?.value);
    expect(sent).toHaveLength(3);
    expect(new Set(sent).size).toBe(3);
    expect(limited.tools[3]?.summary).toContain('3 were tried');
    expect(told()).toContain('Stop, so that the site does not lock the account');
  }, 120_000);

  it('asks the person for a code that a site sent, types it on that site only, and keeps it nowhere', async () => {
    const chat = await newChat('Nabil');
    // Without a page read first there is no site to name: no card.
    ai.script.push(act(texted));
    expect((await chat.ended(await chat.send('Type a code.'))).tools[0]?.status).toBe('failed');
    expect(told()).toContain('Read the page that asks for the code first');

    // With steps before it: refused, no card.
    ai.script.push({ calls: [open] }, act(verify, texted));
    await chat.ended(await chat.send('Now?'));
    expect(told()).toContain('in a call of its own');

    ai.script.push({ calls: [open] }, act(texted, verify));
    const reply = await chat.send('Sign in.');
    const shown = await card(chat, reply);
    expect(shown).toMatchObject({ codeAsk: { host: 'forge.example' }, detail: 'Forge sent a code to your phone.' });
    // The page stays open while the card waits.
    await yana.db.pool.query(`update computers set last_used_at = now() - interval '1 hour' where assistant_id = $1`, [
      chat.assistantId,
    ]);
    await yana.app.get(ComputersService).tick();
    expect(fake.computers.get(chat.assistantId)?.running).toBe(true);
    // A plain Allow has no code; spaces and Arabic digits are taken.
    expect((await owner.post(`/api/approvals/${shown.id}`, { decision: 'allow' })).status).toBe(400);
    expect((await owner.post(`/api/approvals/${shown.id}/code`, { code: '  ' })).status).toBe(400);
    expect((await owner.post(`/api/approvals/${shown.id}/code`, { code: '٧٣٥ 164' })).status).toBe(204);
    const done = await chat.ended(reply);
    expect(done.tools[1]?.summary).toBe('Typed your code on forge.example · Clicked “Sign in”');
    expect(fake.browsers.at(-1)?.steps).toEqual([
      {
        kind: 'secret',
        ref: 'e1',
        value: '735164',
        sites: ['https://forge.example'],
        hidden: true,
        code: true,
        inFrames: true,
      },
      verify,
    ]);
    expect(await saved('735164')).toBe(false);
    const left = await yana.db.pool.query('select 1 from approvals where answer is not null');
    expect(left.rowCount).toBe(0);
  });

  it('types nothing after Not now, and asks no more in that reply', async () => {
    const chat = await newChat('Omaima');
    const sent = fake.browsers.length;
    ai.script.push({ calls: [open] }, act(texted), act(texted));
    const reply = await chat.send('Sign in.');
    await owner.post(`/api/approvals/${(await card(chat, reply)).id}`, { decision: 'deny' });
    const done = await chat.ended(reply);
    expect(done.tools.slice(1).map((one) => one.summary)).toEqual(
      Array(2).fill('No code for forge.example: you chose Not now'),
    );
    expect(fake.browsers.length).toBe(sent + 1);
  });

  it('keeps no code when the reply is stopped after the card', async () => {
    const chat = await newChat('Rana');
    ai.script.push({ calls: [open] }, act(texted));
    const reply = await chat.send('Sign in.');
    const shown = await card(chat, reply);
    await Promise.all([
      owner.post(`/api/approvals/${shown.id}/code`, { code: '880431' }),
      owner.post(`/api/chats/${chat.chatId}/messages/${reply}/stop`, {}),
    ]);
    await chat.ended(reply);
    await vi.waitFor(async () => {
      const left = await yana.db.pool.query('select 1 from approvals where answer is not null');
      expect(left.rowCount).toBe(0);
    });
    expect(await saved('880431')).toBe(false);
  });

  it('types a code the assistant read in an email, without a card, on the page it is on only', async () => {
    const chat = await newChat('Salma');
    const sent = fake.browsers.length;
    const emailed = (value?: string) => act(code('email', { ...(value && { code: value }) }), verify);
    // No page read, no code, and more than a code: nothing is typed.
    ai.script.push(emailed('418295'), { calls: [open] }, emailed(), emailed('Your code is 418295'));
    const refused = await chat.ended(await chat.send('Sign in.'));
    expect(refused.tools.map((one) => one.status)).toEqual(['failed', 'done', 'failed', 'failed']);
    expect(fake.browsers.length).toBe(sent + 1);

    ai.script.push({ calls: [open] }, emailed('418 295'));
    const reply = await chat.ended(await chat.send('Sign in now.'));
    expect(reply.tools[1]?.summary).toBe('Typed the code from your email on forge.example · Clicked “Sign in”');
    expect(reply.tools[1]?.approval).toBeUndefined();
    expect(fake.browsers.at(-1)?.steps).toEqual([
      { kind: 'secret', ref: 'e1', value: '418295', sites: ['https://forge.example'], hidden: true, code: true },
      verify,
    ]);
  });

  it('goes on from the page when the person typed the code on the computer themselves', async () => {
    const chat = await newChat('Tariq');
    ai.script.push({ calls: [open] }, act(texted, verify));
    const reply = await chat.send('Sign in.');
    const shown = await card(chat, reply);
    expect((await owner.post(`/api/approvals/${shown.id}`, { decision: 'computer' })).status).toBe(204);
    const done = await chat.ended(reply);
    expect(done.tools[1]).toMatchObject({
      status: 'done',
      summary: 'You typed the code for forge.example on the computer',
    });
    expect(fake.browsers.at(-1)).toEqual({ tool: 'read' });
    expect(told()).toContain('The person typed the code on your computer themselves');

    // Only a card for a code takes that answer.
    ai.script.push({ calls: [{ name: 'computer_needs_you', args: { reason: 'A CAPTCHA.' } }] });
    const other = await chat.send('Go on.');
    const needs = await card(chat, other);
    expect((await owner.post(`/api/approvals/${needs.id}`, { decision: 'computer' })).status).toBe(400);
    await owner.post(`/api/approvals/${needs.id}`, { decision: 'deny' });
    await chat.ended(other);
  });

  it('asks before a backup code, strikes it from the login, and puts it back when it was not typed', async () => {
    const chat = await newChat('Rami');
    const count = async () =>
      ((await owner.get(vaultOf())).json.items as { id: string; backup?: number }[]).find((one) => one.id === id)
        ?.backup;
    const use = act(code('backup', { login: 'Forge' }), verify);
    ai.script.push(use, use, use);
    const reply = await chat.send('I lost my phone.');
    // Refused by the site check: still there.
    fake.nextFill = { ok: false, completed: 0, uncertain: false, error: 'This box is on another site.' };
    const first = await card(chat, reply);
    expect(first).toMatchObject({
      action: 'use a backup code for Forge on forge.example',
      detail: '3 codes left. The one it uses is removed from your vault.',
    });
    await owner.post(`/api/approvals/${first.id}`, { decision: 'allow' });
    const second = await card(chat, reply, first.id);
    expect(await count()).toBe(3);
    expect(second.detail).toContain('3 codes left');
    // It may have been typed: gone.
    fake.nextFill = { ok: false, completed: 0, uncertain: true, error: 'The box did not keep the code.' };
    await owner.post(`/api/approvals/${second.id}`, { decision: 'allow' });
    const third = await card(chat, reply, second.id);
    expect(typed()).toBe(BACKUP[0]);
    expect(third.detail).toContain('2 codes left');
    await owner.post(`/api/approvals/${third.id}`, { decision: 'allow' });
    const done = await chat.ended(reply);
    expect(typed()).toBe(BACKUP[1]);
    expect(await count()).toBe(1);
    expect(done.tools[2]?.summary).toBe('Used a backup code from Forge · Clicked “Sign in”');
    const history = (await owner.get(`${vaultOf()}/${id}/history`)).json as { field: string }[];
    expect(history.filter((one) => one.field?.startsWith('Rami: used a backup code on'))).toHaveLength(2);
    expect(await saved(BACKUP[1] as string)).toBe(false);
  });

  it('one Allow for a login that asks covers its code in the same reply', async () => {
    const chat = await newChat('Salma');
    await owner.put(`${vaultOf()}/${id}/access`, { except: [], ask: true });
    const both = ['username', 'password'].map((field, at) => ({
      kind: 'fill_login',
      ref: `e${at}`,
      login: 'Forge',
      field,
    }));
    const one = act(code('authenticator', { login: 'Forge' }), verify);
    ai.script.push(act(...both), one);
    const reply = await chat.send('Sign in.');
    const shown = await card(chat, reply);
    expect(shown.detail).toBe('It will fill: user name, password, and a code if the site asks.');
    await owner.post(`/api/approvals/${shown.id}`, { decision: 'allow' });
    const done = await chat.ended(reply, 40_000);
    expect(done.tools[1]).toMatchObject({ status: 'done', summary: 'Filled the code from Forge · Clicked “Sign in”' });
    expect(done.tools[1]?.approval).toBeUndefined();
    // A new reply asks again, for the code alone.
    ai.script.push(act(code('authenticator', { login: 'Forge' })));
    const next = await chat.send('Only the code.');
    const again = await card(chat, next);
    expect(again.detail).toBe('It will fill: a code.');
    await owner.post(`/api/approvals/${again.id}`, { decision: 'deny' });
    await chat.ended(next);
  }, 90_000);
});

describe('filling in a payment card', () => {
  const vaultOf = () => `/api/spaces/${spaceId}/vault`;
  const NUMBER = '4242424242424242';
  const open = { name: 'browser_open', args: { url: 'https://shop.example/checkout' } };
  const box = (detail: string, ref: string, extra: Record<string, unknown> = {}) => ({
    kind: 'fill_card',
    ref,
    card: 'My Visa',
    detail,
    ...extra,
  });
  const all = [
    box('number', 'e1', { reason: 'Two tickets, 84 SAR.' }),
    box('month', 'e2'),
    box('year', 'e3'),
    box('cvc', 'e4'),
    box('name', 'e5'),
    box('postal_code', 'e6'),
  ];
  const act = (steps: Record<string, unknown>[]) => ({ calls: [{ name: 'browser_act', args: { steps } }] });
  const told = () => ai.requests.at(-1)?.messages.findLast((message) => message.role === 'tool')?.content ?? '';
  const card = (chat: Awaited<ReturnType<typeof newChat>>, reply: string, not?: string) =>
    vi.waitFor(
      async () => {
        const call = (await chat.replyOf(reply))?.tools.find((one) => one.status === 'waiting' && one.approval);
        if (!call?.approval || call.approval.id === not) throw new Error('No card yet');
        return call.approval;
      },
      { timeout: 15_000, interval: 50 },
    );
  let id: string;
  const item = { title: 'My Visa', expiry: '08/34', name: 'Omar Haddad' };

  it('asks every time, types each detail after Allow, and keeps the number from the assistant', async () => {
    const contact = await owner.post(vaultOf(), { kind: 'contact', title: 'Home', name: 'Omar', postal: '12345' });
    const contactId = contact.json.id;
    const made = await owner.post(vaultOf(), { kind: 'card', ...item, number: NUMBER, cvc: '917', contactId });
    expect(made.status).toBe(201);
    id = made.json.id;
    const chat = await newChat('Tala');
    ai.script.push({ calls: [{ name: 'vault_list', args: {} }] });
    await chat.ended(await chat.send('Which cards do I have?'));
    expect(JSON.parse(told()).cards).toEqual([
      {
        id,
        title: 'My Visa',
        card: 'Visa ·· 4242',
        expiry: '08/34',
        name: 'Omar Haddad',
        securityCode: 'saved',
        postalCode: true,
      },
    ]);

    ai.script.push({ calls: [open] }, act(all));
    const reply = await chat.send('Buy two tickets.');
    const shown = await card(chat, reply);
    expect(shown).toMatchObject({
      action: 'fill in Visa ·· 4242 on shop.example',
      detail: 'It will type: number, expiry month, expiry year, security code, name, postal code.',
      cardAsk: { host: 'shop.example', reason: 'Two tickets, 84 SAR.', cvc: false },
    });
    expect((await owner.post(`/api/approvals/${shown.id}`, { decision: 'allow' })).status).toBe(204);
    const done = await chat.ended(reply);
    const sites = ['https://shop.example'];
    expect(fake.browsers.at(-1)?.steps).toEqual([
      { kind: 'secret', ref: 'e1', value: NUMBER, sites, hidden: true, card: 'number' },
      { kind: 'secret', ref: 'e2', value: '08', sites, hidden: false, card: 'month' },
      { kind: 'secret', ref: 'e3', value: '2034', sites, hidden: false, card: 'year' },
      { kind: 'secret', ref: 'e4', value: '917', sites, hidden: true, card: 'cvc' },
      { kind: 'secret', ref: 'e5', value: 'Omar Haddad', sites, hidden: false, card: 'name' },
      { kind: 'secret', ref: 'e6', value: '12345', sites, hidden: false, card: 'postal_code' },
    ]);
    expect(done.tools[1]?.summary).toBe(
      'Filled the number, expiry month, expiry year, security code, name and postal code from Visa ·· 4242',
    );
    const rows = await yana.db.pool.query(
      `select m::text as row from messages m union all select a::text from approvals a
       union all select output from dbos.operation_outputs where output is not null`,
    );
    for (const text of [JSON.stringify(rows.rows), JSON.stringify(ai.requests)]) expect(text).not.toContain(NUMBER);
    const history = (await owner.get(`${vaultOf()}/${id}/history`)).json as { what: string; field: string }[];
    expect(history.filter((one) => one.what === 'used')).toHaveLength(1);

    // Allowed a moment ago: it asks again. Not now: nothing is typed.
    const sent = fake.browsers.length;
    ai.script.push({ calls: [open] }, act(all));
    const next = await chat.send('Two more.');
    await owner.post(`/api/approvals/${(await card(chat, next)).id}`, { decision: 'deny' });
    expect((await chat.ended(next)).tools[1]?.summary).toBe('Not allowed: fill in Visa ·· 4242 on shop.example');
    expect(fake.browsers.length).toBe(sent + 1);
  });

  it('refuses without a card in the chat what it cannot ask for', async () => {
    const chat = await newChat('Usama');
    for (const [steps, said] of [
      [[...all, { kind: 'click', ref: 'e9' }], 'only its fill_card steps'],
      [all.slice(1), 'needs a reason'],
      [[{ ...all[0], card: 'Amex' }], 'There is no such card'],
      [[{ ...all[0], detail: undefined }], 'needs ref, card and detail'],
    ] as const) {
      const sent = fake.browsers.length;
      ai.script.push({ calls: [open] }, act([...steps]));
      const reply = await chat.ended(await chat.send('Pay.'));
      expect(reply.tools[1]?.status).toBe('failed');
      expect(told()).toContain(said);
      expect(fake.browsers.length).toBe(sent + 1);
    }
  });

  it('under Never ask pays only within a limit for all payments, and asks without one', async () => {
    const chat = await newChat('Nabil');
    const limit = `/api/spaces/${spaceId}/payments/limit`;
    const buy = {
      ok: false,
      completed: 0,
      uncertain: false,
      error: 'This press pays',
      payment: {
        button: 'Pay now',
        url: 'https://shop.example/pay',
        total: { shown: '84.00 SAR', currency: 'SAR', thousandths: 84_000 },
      },
    };
    const press = act([{ kind: 'click', ref: 'e9' }]);
    const pay = { calls: [{ name: 'browser_pay', args: { reason: 'Two tickets.' } }] };
    expect((await owner.put('/api/me/approvals', { mode: 'never' })).status).toBe(204);
    try {
      // No limit: both cards.
      ai.script.push({ calls: [open] }, act(all));
      const first = await chat.send('Buy two tickets.');
      await owner.post(`/api/approvals/${(await card(chat, first)).id}`, { decision: 'deny' });
      await chat.ended(first);

      // With only a limit for one purchase, which any number of purchases stays within: both cards.
      const each = await owner.put(limit, { currency: 'SAR', total: null, period: 'day', each: 100_000 });
      expect(each.status).toBe(200);
      ai.script.push({ calls: [open] }, act(all));
      const fills = await chat.send('Buy two tickets, please.');
      await owner.post(`/api/approvals/${(await card(chat, fills)).id}`, { decision: 'deny' });
      await chat.ended(fills);
      ai.script.push({ calls: [open] }, press, pay);
      fake.nextFill = buy;
      const pays = await chat.send('Pay for them.');
      const asked = await card(chat, pays);
      expect(asked.payAsk).toMatchObject({ host: 'shop.example', total: '84.00 SAR' });
      await owner.post(`/api/approvals/${asked.id}`, { decision: 'deny' });
      await chat.ended(pays);
      expect((await owner.get(`/api/spaces/${spaceId}/payments`)).json.payments).toHaveLength(0);

      // With one for all payments: filled in and paid without a card, and counted.
      const set = await owner.put(limit, { currency: 'SAR', total: 100_000, period: 'day', each: null });
      expect(set.status).toBe(200);
      ai.script.push({ calls: [open] }, act(all));
      const filled = await chat.ended(await chat.send('Buy two tickets now.'));
      expect(filled.tools[1]).toMatchObject({ status: 'done' });
      expect(filled.tools[1]?.approval).toBeUndefined();
      ai.script.push({ calls: [open] }, press, pay);
      fake.nextFill = buy;
      const paid = await chat.ended(await chat.send('Pay.'));
      expect(paid.tools[2]?.summary).toContain('within your spending limit');
      expect(paid.tools[2]?.approval).toBeUndefined();
      expect((await owner.get(`/api/spaces/${spaceId}/payments`)).json.limit.used).toBe(84_000);

      // Over what is left: refused, without a card.
      ai.script.push({ calls: [open] }, press, pay);
      fake.nextFill = buy;
      const over = await chat.ended(await chat.send('Pay again.'));
      expect(over.tools.map((call) => call.approval)).toEqual([undefined, undefined, undefined]);
      expect((await owner.get(`/api/spaces/${spaceId}/payments`)).json.payments).toHaveLength(1);
    } finally {
      fake.nextFill = undefined;
      await owner.request('DELETE', limit);
      await owner.put('/api/me/approvals', { mode: 'ask' });
    }
  });

  it('opens a device with a certificate of its own only after a card, also under Never ask', async () => {
    const device = { calls: [{ name: 'browser_open', args: { url: 'https://192.168.1.1/' } }] };
    expect((await owner.put('/api/me/approvals', { mode: 'never' })).status).toBe(204);
    try {
      const chat = await newChat('Rami');
      ai.script.push(device, device);
      const denied = await chat.send('Open my router.');
      const first = await card(chat, denied);
      expect(first.certAsk).toEqual({ host: '192.168.1.1' });
      let sent = fake.browsers.length;
      await owner.post(`/api/approvals/${first.id}`, { decision: 'deny' });
      await chat.ended(denied);
      expect(fake.browsers.length).toBe(sent);

      ai.script.push(device, device);
      const reply = await chat.send('Open it now.');
      const second = await card(chat, reply);
      sent = fake.browsers.length;
      await owner.post(`/api/approvals/${second.id}`, { decision: 'allow' });
      const ended = await chat.ended(reply);
      expect(ended.tools[0]?.summary).toBe('Couldn’t confirm the identity of 192.168.1.1');
      expect(ended.tools[1]?.status).toBe('done');
      expect(fake.browsers.slice(sent)).toEqual([{ tool: 'open', url: 'https://192.168.1.1/', trust: 'KEY' }]);
    } finally {
      await owner.put('/api/me/approvals', { mode: 'ask' });
    }
  });

  it('takes a security code that is not saved on the card, and asks again when the card has changed', async () => {
    const chat = await newChat('Widad');
    expect((await owner.patch(`${vaultOf()}/${id}`, { ...item, clear: ['cvc'] })).status).toBe(200);
    ai.script.push(
      { calls: [open] },
      act(all.slice(0, 4)),
      act(all.slice(0, 4).map((step) => ({ ...step, card: 'visa ·· 4242' }))),
    );
    const reply = await chat.send('Pay.');
    const first = await card(chat, reply);
    expect(first.cardAsk?.cvc).toBe(true);
    const sent = fake.browsers.length;
    expect((await owner.patch(`${vaultOf()}/${id}`, { ...item, expiry: '09/35' })).status).toBe(200);
    await owner.post(`/api/approvals/${first.id}/code`, { code: '6041' });
    const second = await card(chat, reply, first.id);
    expect(fake.browsers.length).toBe(sent);
    await owner.post(`/api/approvals/${second.id}/code`, { code: '6042' });
    await chat.ended(reply);
    const steps = fake.browsers.at(-1)?.steps as { value: string }[];
    expect(steps.map((step) => step.value)).toEqual([NUMBER, '09', '2035', '6042']);
    const rows = await yana.db.pool.query(
      `select a::text as row from approvals a where message_id = $1
       union all select m::text from messages m where id = $1`,
      [reply],
    );
    expect(JSON.stringify(rows.rows)).not.toContain('6042');
    const asked = ai.requests.map((request) => request.messages.filter((one) => one.role === 'tool'));
    expect(JSON.stringify(asked)).not.toContain('6042');
    expect((await yana.db.pool.query('select 1 from approvals where answer is not null')).rowCount).toBe(0);
  });
});

describe('filling in an identity document', () => {
  const vaultOf = () => `/api/spaces/${spaceId}/vault`;
  const NUMBER = 'K7741952';
  const open = { name: 'browser_open', args: { url: 'https://visa.example/apply' } };
  const box = (part: string, ref: string, extra: Record<string, unknown> = {}) => ({
    kind: 'fill_document',
    ref,
    document: 'Passport',
    part,
    ...extra,
  });
  const all = [
    box('number', 'e1', { reason: 'Your visa application.' }),
    box('full_name', 'e2'),
    box('birth_date', 'e3', { format: 'DD' }),
    box('birth_date', 'e4', { format: 'YYYY' }),
  ];
  const act = (steps: Record<string, unknown>[]) => ({ calls: [{ name: 'browser_act', args: { steps } }] });
  const told = () => ai.requests.at(-1)?.messages.findLast((message) => message.role === 'tool')?.content ?? '';
  const card = (chat: Awaited<ReturnType<typeof newChat>>, reply: string) =>
    vi.waitFor(
      async () => {
        const call = (await chat.replyOf(reply))?.tools.find((one) => one.status === 'waiting' && one.approval);
        if (!call?.approval) throw new Error('No card yet');
        return call.approval;
      },
      { timeout: 15_000, interval: 50 },
    );
  const review = `Check your form. Name: HADDAD, OMAR AHMED. Born 17 March 1990 (17/03/1990). Passport ${NUMBER}. Omaran Street.`;
  const page = (url: string) => ({ ok: true, url, title: 'Review', page: review, completed: 4, targets: [] });
  let id: string;

  it('asks, types each part after Allow, and shows the assistant none of it on that site, also in a later reply', async () => {
    const made = await owner.post(vaultOf(), {
      kind: 'document',
      title: 'Passport',
      type: 'passport',
      country: 'SA',
      number: NUMBER,
      given: 'Omar Ahmed',
      family: 'Haddad',
      birth: '1990-03-17',
      expires: '2039-05-20',
    });
    id = made.json.id;
    const chat = await newChat('Hala');
    ai.script.push({ calls: [{ name: 'vault_list', args: {} }] });
    await chat.ended(await chat.send('Which documents do I have?'));
    expect(JSON.parse(told()).documents).toEqual([
      {
        id,
        title: 'Passport',
        type: 'passport',
        country: 'SA',
        expires: '2039-05-20',
        parts: ['number', 'full_name', 'given_names', 'family_name', 'birth_date'],
      },
    ]);

    ai.script.push({ calls: [open] }, act(all));
    fake.nextFill = page('https://visa.example/review');
    const reply = await chat.send('Fill in the visa form with my passport.');
    const shown = await card(chat, reply);
    expect(shown).toMatchObject({
      action: 'fill in Passport on visa.example',
      detail: 'It will type: number, full name, date of birth.',
      docAsk: { host: 'visa.example', reason: 'Your visa application.' },
    });
    expect(shown.always).toBeUndefined();
    expect((await owner.post(`/api/approvals/${shown.id}`, { decision: 'allow' })).status).toBe(204);
    const done = await chat.ended(reply);
    fake.nextFill = undefined;
    const kept = { kind: 'secret', sites: ['https://visa.example'], hidden: true };
    expect(fake.browsers.at(-1)?.steps).toEqual([
      { ...kept, ref: 'e1', value: NUMBER, document: {} },
      { ...kept, ref: 'e2', value: 'Omar Ahmed Haddad', document: {} },
      { ...kept, ref: 'e3', value: '1990-03-17', document: { date: 'DD' } },
      { ...kept, ref: 'e4', value: '1990-03-17', document: { date: 'YYYY' } },
    ]);
    expect(done.tools[1]?.summary).toBe('Filled the number, full name and date of birth from Passport');
    expect(told()).toContain('The boxes have their values.');
    expect(told()).toContain('Name: [hidden]. Born [hidden] ([hidden]). Passport [hidden]. Omaran Street.');
    const rows = await yana.db.pool.query(
      `select m::text as row from messages m union all select a::text from approvals a
       union all select output from dbos.operation_outputs where output is not null`,
    );
    for (const text of [JSON.stringify(rows.rows), JSON.stringify(ai.requests)])
      for (const value of [NUMBER, '1990-03-17', 'Omar Ahmed']) expect(text).not.toContain(value);
    const history = (await owner.get(`${vaultOf()}/${id}/history`)).json as { what: string; field: string }[];
    expect(history.filter((one) => one.what === 'used').map((one) => one.field)).toEqual([
      'Hala: filled in on visa.example',
    ]);

    // A later reply on the same site hides them too; another site shows a name as it is, and never the number.
    for (const [url, name] of [
      ['https://pay.visa.example/done', 'Name: [hidden]'],
      ['https://news.example/', 'Name: HADDAD, OMAR AHMED'],
    ] as const) {
      ai.script.push(act([{ kind: 'click', ref: 'e9' }]));
      fake.nextFill = page(url);
      await chat.ended(await chat.send('Go on.'));
      expect(told()).toContain(name);
      expect(told()).not.toContain(NUMBER);
    }
    fake.nextFill = undefined;
  });

  it('refuses without a card what it cannot ask for', async () => {
    const chat = await newChat('Rami');
    for (const [steps, said] of [
      [[...all, { kind: 'click', ref: 'e9' }], 'only its fill_document steps'],
      [all.slice(1), 'needs a reason'],
      [[{ ...all[0], document: 'Licence' }], 'There is no such document'],
      [[{ ...all[0], part: 'authority' }], 'Passport has no issuing authority saved'],
      [[{ ...all[2], reason: 'x', format: undefined }], 'needs format'],
    ] as const) {
      const sent = fake.browsers.length;
      ai.script.push({ calls: [open] }, act([...steps]));
      const reply = await chat.ended(await chat.send('Fill it in.'));
      expect(reply.tools[1]?.status).toBe('failed');
      expect(told()).toContain(said);
      expect(fake.browsers.length).toBe(sent + 1);
    }
  });

  it('runs without a card under Never ask, and not for an assistant it is kept from', async () => {
    const chat = await newChat('Lina');
    try {
      expect((await owner.put('/api/me/approvals', { mode: 'never' })).status).toBe(204);
      ai.script.push({ calls: [open] }, act(all));
      const free = await chat.ended(await chat.send('Fill in the form.'));
      expect(free.tools[1]).toMatchObject({ status: 'done' });
      expect(free.tools[1]?.approval).toBeUndefined();
    } finally {
      await owner.put('/api/me/approvals', { mode: 'ask' });
    }
    // Not usable by the assistant: as if it were not there.
    await owner.put(`${vaultOf()}/${id}/access`, { except: [chat.assistantId], ask: false });
    ai.script.push({ calls: [open] }, act(all));
    await chat.ended(await chat.send('Again.'));
    expect(told()).toContain('There is no such document');
  });
});

describe('saving in the vault from the chat', () => {
  const vaultOf = () => `/api/spaces/${spaceId}/vault`;
  const told = () => ai.requests.at(-1)?.messages.findLast((message) => message.role === 'tool')?.content ?? '';
  const card = (chat: Awaited<ReturnType<typeof newChat>>, reply: string) =>
    vi.waitFor(
      async () => {
        const call = (await chat.replyOf(reply))?.tools.find((one) => one.status === 'waiting' && one.approval);
        if (!call?.approval) throw new Error('No card yet');
        return call.approval;
      },
      { timeout: 15_000, interval: 50 },
    );
  const fill = (login: string, field: string, ref: string) => ({ kind: 'fill_login', ref, login, field });
  const items = async () => (await owner.get(vaultOf())).json.items as Record<string, unknown>[];
  const everywhere = async () => {
    const rows = await yana.db.pool.query(
      `select m::text as row from messages m union all select a::text from approvals a
       union all select v.details::text from vault_items v
       union all select output from dbos.operation_outputs where output is not null`,
    );
    return JSON.stringify(rows.rows) + JSON.stringify(ai.requests);
  };
  const ask = {
    name: 'vault_ask_login',
    args: { title: 'Tickets', address: 'https://tickets.example/login?next=1', reason: 'To open your orders.' },
  };
  const PASSWORD = 'Tickets!pass-55120';

  it('asks for a login on a card that saves it, and signs in with it in the same reply', async () => {
    const chat = await newChat('Yara');
    ai.script.push(
      { calls: [ask] },
      {
        calls: [
          {
            name: 'browser_act',
            args: { steps: [fill('Tickets', 'username', 'e1'), fill('Tickets', 'password', 'e2')] },
          },
        ],
      },
    );
    const reply = await chat.send('Show my orders.');
    const shown = await card(chat, reply);
    expect(shown).toMatchObject({
      action: 'save your login for tickets.example in your vault',
      loginAsk: { title: 'Tickets', address: 'https://tickets.example', username: '', kept: [] },
    });
    const answer = (login: Record<string, unknown>) =>
      owner.post(`${vaultOf()}/asks/${shown.id}`, {
        login: { title: 'Tickets', address: 'https://tickets.example', ...login },
      });
    expect((await owner.post(`/api/approvals/${shown.id}`, { decision: 'allow' })).status).toBe(400);
    expect((await answer({ username: 'omar' })).status).toBe(400);
    expect((await owner.post(`${vaultOf()}/asks/${shown.id}`, { use: shown.id })).status).toBe(409);
    expect((await answer({ username: 'omar', password: PASSWORD })).status).toBe(200);
    const done = await chat.ended(reply);
    expect(done.tools.map((one) => one.status)).toEqual(['done', 'done']);
    expect(done.tools[0]?.summary).toBe('Saved Tickets in your vault');
    expect(fake.browsers.at(-1)?.steps).toMatchObject([{ value: 'omar' }, { value: PASSWORD }]);
    expect(await everywhere()).not.toContain(PASSWORD);

    // Kept from this assistant: the card names it, and the same user name is not saved twice.
    const saved = (await items()).find((one) => one.title === 'Tickets');
    await owner.put(`${vaultOf()}/${saved?.id}/access`, { except: [chat.assistantId], ask: false });
    ai.script.push({ calls: [ask] });
    const next = await chat.send('Again.');
    const kept = await card(chat, next);
    expect(kept.loginAsk?.kept).toEqual([{ id: saved?.id, title: 'Tickets', expired: false }]);
    const twice = await owner.post(`${vaultOf()}/asks/${kept.id}`, {
      login: { title: 'Tickets', address: 'https://tickets.example', username: 'OMAR', password: 'other-1234' },
    });
    expect(twice.status).toBe(409);
    // Once the person lets the assistant use it, the same card goes on with it.
    const use = () => owner.post(`${vaultOf()}/asks/${kept.id}`, { use: saved?.id });
    expect((await use()).status).toBe(409);
    await owner.put(`${vaultOf()}/${saved?.id}/access`, { except: [], ask: false });
    expect((await use()).status).toBe(200);
    expect((await chat.ended(next)).tools[0]).toMatchObject({ status: 'done', summary: 'Got Tickets from your vault' });
    expect(told()).toContain(String(saved?.id));
  });

  it('makes a login and a variable with values no one sees, and never changes a saved one', async () => {
    const chat = await newChat('Ziad');
    const create = (args: Record<string, unknown>) => ({ calls: [{ name: 'vault_create', args }] });
    const account = {
      kind: 'login',
      title: 'Forum',
      address: 'https://forum.example/join',
      username: 'omar@example.com',
    };
    ai.script.push(create(account), {
      calls: [
        {
          name: 'browser_act',
          args: {
            steps: [fill('Forum', 'username', 'e1'), fill('Forum', 'password', 'e2'), fill('Forum', 'password', 'e3')],
          },
        },
      ],
    });
    const reply = await chat.ended(await chat.send('Make me an account.'));
    expect(reply.tools[0]).toMatchObject({
      status: 'done',
      summary: 'Saved a new login for forum.example in your vault',
    });
    const [, first, second] = (fake.browsers.at(-1)?.steps ?? []) as { value: string }[];
    const made = first?.value ?? '';
    expect(made).toHaveLength(20);
    expect(made).toMatch(/[a-z]/);
    expect(made).toMatch(/[A-Z]/);
    expect(made).toMatch(/\d/);
    expect(made).toMatch(/[^A-Za-z0-9]/);
    expect(second?.value).toBe(made);
    expect(await everywhere()).not.toContain(made);
    const saved = (await items()).find((one) => one.title === 'Forum');
    expect(saved).toMatchObject({ kind: 'login', address: 'https://forum.example', username: 'omar@example.com' });
    const history = (await owner.get(`${vaultOf()}/${saved?.id}/history`)).json as { what: string; field: string }[];
    expect(history.at(-1)).toMatchObject({ what: 'added', field: 'Ziad' });

    // The same user name on the same site, a variable's name that is taken, and a name a computer needs.
    ai.script.push(create({ ...account, address: 'https://www.forum.example', username: 'Omar@Example.com' }));
    expect((await chat.ended(await chat.send('Once more.'))).tools[0]?.status).toBe('failed');
    expect(told()).toContain('already has this user name for this site: Forum');
    ai.script.push(create({ kind: 'variable', name: 'APP_SECRET' }), {
      calls: [{ name: 'computer_run', args: { command: 'printenv APP_SECRET' } }],
    });
    const variable = await chat.ended(await chat.send('Make a secret.'));
    expect(variable.tools[0]?.summary).toBe('Saved a new variable APP_SECRET in your vault');
    const value = (fake.runs.at(-1)?.env as Record<string, string> | undefined)?.APP_SECRET ?? '';
    expect(value).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(await everywhere()).not.toContain(value);
    for (const [name, said] of [
      ['APP_SECRET', 'already gives commands a variable with this name'],
      ['PATH', 'The computer needs this name for itself'],
    ]) {
      ai.script.push(create({ kind: 'variable', name }));
      expect((await chat.ended(await chat.send('And this.'))).tools[0]?.status).toBe('failed');
      expect(told()).toContain(said);
    }
  });
});

describe('a plugin that is a program', () => {
  it('runs on the assistant’s computer with its key, and takes its new version when asked', async () => {
    let newest = '1.2.0';
    const asked: string[] = [];
    yana.app.get(ProgramsService).fetchImpl = (async (url: string) => {
      asked.push(url);
      return url.endsWith('/latest') ? Response.json({ version: newest }) : new Response(null, { status: 404 });
    }) as typeof fetch;
    const chat = await newChat('Nadia');
    const computer = (on: boolean) => owner.patch(`/api/assistants/${chat.assistantId}`, { computer: on });
    const text = '{"mcpServers":{"notes":{"command":"npx","args":["-y","@acme/notes"],"env":{"NOTES_KEY":"<key>"}}}}';
    const read = (await owner.post('/api/plugins/programs/read', { text })).json;
    expect(read).toEqual({
      program: { runner: 'npx', package: '@acme/notes', version: '1.2.0', args: [] },
      page: 'https://www.npmjs.com/package/@acme/notes/v/1.2.0',
      variables: [{ name: 'NOTES_KEY', value: '' }],
    });
    expect(asked).toEqual(['https://registry.npmjs.org/@acme%2fnotes/latest']);
    expect((await owner.post('/api/plugins/programs/read', { text: 'npx nothing@9.9.9' })).json.message).toBe(
      'npm has no nothing at 9.9.9.',
    );
    expect(fake.programs).toEqual([]);

    // It runs on the computer of an assistant of the person that has one.
    const input = { program: read.program, env: { NOTES_KEY: 'key-abcdef' }, assistantId: chat.assistantId };
    await computer(false);
    expect((await owner.post('/api/plugins/programs/preview', input)).json.message).toContain('has no computer');
    await computer(true);
    fake.programFails = 'Wrong key: key-abcdef';
    const failed = await owner.post('/api/plugins/programs/preview', input);
    expect(failed.status).toBe(400);
    expect(failed.json.message).toBe('@acme/notes stopped (exit code 1): Wrong key: [hidden]');
    fake.programFails = '';
    fake.programs.length = 0;
    const preview = (await owner.post('/api/plugins/programs/preview', input)).json;
    expect(preview.tools.map((tool: { name: string }) => tool.name)).toEqual(['add', 'whoami']);
    expect(fake.programs[0]).toMatchObject({ package: '@acme/notes@1.2.0', env: { NOTES_KEY: 'key-abcdef' } });
    await vi.waitFor(() => expect(fake.programs.some((each) => each.open)).toBe(false));
    const plugin = (await owner.post('/api/plugins/programs', input)).json;
    expect(plugin).toMatchObject({
      name: 'Notes',
      assistants: [chat.assistantId],
      server: { program: read.program, address: read.page, accounts: [{ hasKey: true, variables: ['NOTES_KEY'] }] },
    });
    expect(JSON.stringify(plugin)).not.toContain('key-abcdef');

    // A reply uses it: one program for the reply, ended with it; its key shows nowhere.
    for (const tool of plugin.tools)
      await owner.put(`/api/plugins/${plugin.id}/tools/${tool.id}`, {
        rule: 'allow',
        accountId: plugin.server.accounts[0].id,
      });
    fake.programs.length = 0;
    ai.script.push(
      { calls: [{ name: 'notes__add', args: { text: 'Milk' } }] },
      { calls: [{ name: 'notes__whoami', args: {} }] },
      { text: 'Added.' },
    );
    const reply = await chat.ended(await chat.send('Add milk'));
    expect(reply.tools.map((tool) => tool.status)).toEqual(['done', 'done']);
    expect(fake.programs).toHaveLength(1);
    await vi.waitFor(() => expect(fake.programs[0]?.open).toBe(false));
    const sent = JSON.stringify(ai.requests.at(-1)?.messages);
    expect(sent).toContain('with [hidden]');
    expect(sent).not.toContain('key-abcdef');
    // One that cannot start: the reply says so, and the plugin shows why.
    fake.programFails = 'Out of paper';
    ai.script.push({ calls: [{ name: 'notes__whoami', args: {} }] });
    expect((await chat.ended(await chat.send('Who am I?'))).tools[0]?.status).toBe('failed');
    fake.programFails = '';
    const own = async () =>
      (await owner.get('/api/plugins')).json.find((each: { id: string }) => each.id === plugin.id).server;
    expect((await own()).lastError).toBe('Notes stopped (exit code 1): Out of paper');

    // Another version is shown, and runs only once it is accepted: its changed tool asks again.
    const check = () => owner.post(`/api/plugins/${plugin.id}/check`, {});
    const same = (await check()).json;
    expect(same.changes).toEqual([]);
    expect(same.version).toBeUndefined();
    newest = '1.3.0';
    fake.programs.length = 0;
    const found = (await check()).json;
    expect(found).toMatchObject({ version: '1.3.0', changes: [] });
    newest = '1.4.0';
    expect((await owner.post(`/api/plugins/${plugin.id}/accept`, { seen: found.seen })).status).toBe(409);
    expect(fake.programs).toEqual([]);
    const updated = await owner.post(`/api/plugins/${plugin.id}/accept`, { seen: (await check()).json.seen });
    expect(updated.json.server.program.version).toBe('1.4.0');
    expect(updated.json.server.address).toContain('/v/1.4.0');
    expect(updated.json.tools.map((tool: { rules: Record<string, string> }) => Object.values(tool.rules)[0])).toEqual([
      'ask',
      'allow',
    ]);

    // A second account has variables of its own.
    const second = await owner.post(`/api/plugins/${plugin.id}/accounts`, {
      label: 'Work',
      firstLabel: 'Home',
      env: { NOTES_KEY: 'key-second' },
    });
    expect(second.json.server.accounts.map((each: { label: string }) => each.label)).toEqual(['Home', 'Work']);
    expect(fake.programs.at(-1)?.env).toEqual({ NOTES_KEY: 'key-second' });
    // Its variables are changed as a whole, after the program started with them.
    const work = second.json.server.accounts[1].id;
    await owner.put(`/api/plugins/${plugin.id}/assistants/${chat.assistantId}`, { accounts: { [work]: {} } });
    fake.programs.length = 0;
    expect((await check()).status).toBe(200);
    expect(fake.programs.at(-1)?.env).toEqual({ NOTES_KEY: 'key-second' });
    const changed = await owner.put(`/api/plugins/${plugin.id}/accounts/${work}/key`, { env: { NOTES_MODE: 'read' } });
    expect(changed.json.server.accounts[1]).toMatchObject({ label: 'Work', variables: ['NOTES_MODE'] });
    expect(fake.programs.at(-1)?.env).toEqual({ NOTES_MODE: 'read' });

    // Without its computer, the assistant is not offered the tools, and they cannot be read again.
    await computer(false);
    await chat.ended(await chat.send('And now?'));
    expect(offered().filter((name) => name.startsWith('notes__'))).toEqual([]);
    expect((await check()).json.message).toContain('has a computer');
  });
});

describe('background jobs', () => {
  const run = (args: Record<string, unknown>) => ({ calls: [{ name: 'computer_run', args }] });
  const jobs = (args: Record<string, unknown>) => ({ calls: [{ name: 'computer_jobs', args }] });
  const told = () => ai.requests.at(-1)?.messages.findLast((message) => message.role === 'tool')?.content ?? '';
  const look = () => yana.app.get(ComputerJobs).check();
  const all = async (chat: Awaited<ReturnType<typeof newChat>>) =>
    (await owner.get(`/api/assistants/${chat.assistantId}/chat`)).json.messages as ChatMessage[];
  // The follow-up that answers the newest notice, once it has ended.
  const followUp = (chat: Awaited<ReturnType<typeof newChat>>) =>
    vi.waitFor(
      async () => {
        const list = await all(chat);
        const at = list.findLastIndex((message) => message.routine?.kind === 'job');
        const answer = list[at + 1];
        if (at < 0 || !answer || answer.status === 'streaming') throw new Error('No follow-up yet');
        return { notice: list[at]?.routine, answer };
      },
      { timeout: 15_000, interval: 50 },
    );
  const start = async (chat: Awaited<ReturnType<typeof newChat>>, args: Record<string, unknown>) => {
    ai.script.push(run(args));
    const reply = await chat.ended(await chat.send('Start it.'));
    const job = reply.tools[0]?.computer?.job;
    if (!job) throw new Error('No job');
    return { reply, id: job.id };
  };
  const setJob = (id: string, now: { state: string; code: number; output: string }) => fake.jobs.set(id, now);

  it('goes on after the command’s time, and its end starts a new reply with the result', async () => {
    const chat = await newChat('Badr');
    await owner.post(`/api/spaces/${spaceId}/vault`, {
      kind: 'variable',
      name: 'BUILD_KEY',
      value: 'k3y-for-the-build',
    });
    const { reply, id } = await start(chat, { command: 'long build', background: true });
    expect(fake.runs.at(-1)).toMatchObject({ job: true, timeoutSeconds: 3 });
    expect(reply.tools[0]).toMatchObject({
      status: 'done',
      summary: 'In the background: `long build`',
      computer: { exitCode: null, output: 'started\n', job: { state: 'running' } },
    });
    expect(told()).toContain('You get a new turn with its result');
    expect((await owner.get(`/api/assistants/${chat.assistantId}/computer`)).json.jobs).toBe(1);

    // It keeps the computer awake, however long ago the assistant used it.
    await yana.db.pool.query(`update computers set last_used_at = now() - interval '5 hours' where assistant_id = $1`, [
      chat.assistantId,
    ]);
    await yana.app.get(ComputersService).tick();
    expect(fake.computers.get(chat.assistantId)?.running).toBe(true);
    await look();
    expect((await all(chat)).some((message) => message.routine)).toBe(false);

    setJob(id, { state: 'done', code: 0, output: 'started\nbuilt with k3y-for-the-build\n' });
    ai.script.push({ text: 'The build is done.' });
    await look();
    const { notice, answer } = await followUp(chat);
    expect(notice).toMatchObject({ kind: 'job', jobId: id, command: 'long build', exitCode: 0 });
    expect(answer.text).toBe('The build is done.');
    const asked = ai.requests.at(-1)?.messages.at(-1)?.content ?? '';
    expect(asked).toContain('is done (exit code 0)');
    expect(asked).toContain('built with');
    expect(JSON.stringify([notice, ai.requests])).not.toContain('k3y-for-the-build');
    expect((await chat.replyOf(reply.id))?.tools[0]?.computer?.job?.state).toBe('done');
    // Told once.
    await look();
    expect((await all(chat)).filter((message) => message.routine?.kind === 'job')).toHaveLength(1);
    expect((await owner.post(`/api/computer-jobs/${id}/stop`)).status).toBe(409);
  });

  it('is listed, read and stopped by the assistant, and stopped by the person, without a new reply', async () => {
    const chat = await newChat('Dalia');
    const { id } = await start(chat, { command: 'long one', timeoutSeconds: 30 });
    expect(fake.runs.at(-1)).toMatchObject({ job: true, timeoutSeconds: 30 });
    expect(told()).toContain('it took longer than 30 seconds');
    ai.script.push(jobs({ action: 'list' }));
    await chat.ended(await chat.send('What runs?'));
    expect(told()).toContain(id);
    ai.script.push(jobs({ action: 'read', job: id }));
    expect((await chat.ended(await chat.send('How is it?'))).tools[0]?.summary).toBe(
      'Read the output of the job `long one`',
    );
    expect(told()).toContain('started');
    ai.script.push(jobs({ action: 'stop', job: id }));
    expect((await chat.ended(await chat.send('Stop it.'))).tools[0]?.summary).toBe('Stopped the job `long one`');
    expect(fake.jobs.get(id)?.state).toBe('stopped');

    const second = await start(chat, { command: 'long two', background: true });
    expect((await yana.browser().post(`/api/computer-jobs/${second.id}/stop`)).status).toBe(401);
    expect((await owner.post(`/api/computer-jobs/${second.id}/stop`)).status).toBe(204);
    expect((await chat.replyOf(second.reply.id))?.tools[0]?.computer?.job?.state).toBe('stopped');
    await look();
    expect((await all(chat)).some((message) => message.routine)).toBe(false);
  });

  it('says when it failed or was lost, and waits for the end of a reply that is being written', async () => {
    const chat = await newChat('Emad');
    const { id } = await start(chat, { command: 'long three', background: true });
    // Another command holds a reply open while the job ends.
    ai.script.push(run({ command: 'hold' }));
    const busy = await chat.send('Do something else.');
    await vi.waitFor(() => expect(fake.holding).toBe(true), { timeout: 15_000 });
    setJob(id, { state: 'done', code: 2, output: 'no space left' });
    await look();
    expect((await all(chat)).at(-1)?.routine).toMatchObject({ kind: 'job', exitCode: 2 });
    fake.release?.();
    await chat.ended(busy);
    const { answer } = await followUp(chat);
    expect(answer.status).toBe('complete');
    expect(ai.requests.at(-1)?.messages.at(-1)?.content).toContain('failed (exit code 2)');

    const next = await start(chat, { command: 'long four', background: true });
    await owner.post(`/api/assistants/${chat.assistantId}/computer/stop`);
    await look();
    const lost = await followUp(chat);
    expect(lost.notice).toMatchObject({ jobId: next.id, ended: 'lost', exitCode: null });
    expect(ai.requests.at(-1)?.messages.at(-1)?.content).toContain('was lost');
    expect(ai.requests.at(-1)?.messages.at(-1)?.content).toContain('ask whether to run it again');
  });

  it('stops a chain of jobs that start each other after ten replies, until the person writes', async () => {
    const chat = await newChat('Ghada');
    let { id } = await start(chat, { command: 'long 0', background: true });
    for (let round = 1; round <= 10; round++) {
      ai.script.push(run({ command: `long ${round}`, background: true }));
      setJob(id, { state: 'done', code: 0, output: '' });
      await look();
      const { notice, answer } = await followUp(chat);
      expect(notice).toMatchObject({ command: `long ${round - 1}` });
      expect(notice).not.toHaveProperty('waits');
      id = answer.tools[0]?.computer?.job?.id ?? '';
    }
    setJob(id, { state: 'done', code: 0, output: 'the last' });
    const asked = ai.requests.length;
    await look();
    expect((await all(chat)).at(-1)?.routine).toMatchObject({ kind: 'job', command: 'long 10', waits: true });
    expect(ai.requests).toHaveLength(asked);
    // The person's message is answered with that result, and jobs start replies again.
    const next = await start(chat, { command: 'long again', background: true });
    expect(JSON.stringify(ai.requests.at(-1)?.messages)).toContain('the last');
    setJob(next.id, { state: 'done', code: 0, output: '' });
    await look();
    expect((await followUp(chat)).answer.status).toBe('complete');
  }, 60_000);

  it('tells each of two jobs that end together once, also when one stops as it is looked at', async () => {
    const chat = await newChat('Fares');
    ai.script.push({
      calls: ['long a', 'long b', 'long c'].map((command) => ({
        name: 'computer_run',
        args: { command, background: true },
      })),
    });
    const reply = await chat.ended(await chat.send('Start them.'));
    const [a, b, c] = reply.tools.map((call) => call.computer?.job?.id ?? '');
    setJob(a ?? '', { state: 'done', code: 0, output: 'one' });
    setJob(b ?? '', { state: 'done', code: 0, output: 'two' });
    const [stopped] = await Promise.all([owner.post(`/api/computer-jobs/${c}/stop`), look()]);
    expect(stopped.status).toBe(204);
    await look();
    await vi.waitFor(
      async () => {
        const list = await all(chat);
        if (list.at(-1)?.routine || list.at(-1)?.status === 'streaming') throw new Error('Not answered yet');
        const told = list.flatMap((message) => (message.routine?.kind === 'job' ? [message.routine.command] : []));
        expect(told.toSorted()).toEqual(['long a', 'long b']);
      },
      { timeout: 15_000, interval: 50 },
    );
    expect((await chat.replyOf(reply.id))?.tools.map((call) => call.computer?.job?.state)).toEqual([
      'done',
      'done',
      'stopped',
    ]);
  });
});

describe('the computers of a group’s members', () => {
  const run = (args: Record<string, unknown>) => ({ calls: [{ name: 'computer_run', args }] });
  const look = () => yana.app.get(ComputerJobs).check();
  // The newest request of a member, told apart by its name in its instructions.
  const requestOf = (name: string) =>
    ai.requests.findLast((request) => request.messages[0]?.content.startsWith(`You are ${name}.`));
  async function newGroup(...names: string[]) {
    const members = await Promise.all(names.map(async (name) => (await newChat(name)).assistantId));
    const made = await owner.post(`/api/spaces/${spaceId}/groups`, {
      name: names.join(' and '),
      assistantIds: members,
    });
    expect(made.status).toBe(201);
    const { id, chatId } = made.json as { id: string; chatId: string };
    const all = async () => {
      const chat = (await owner.get(`/api/groups/${id}/chat`)).json;
      const list = chat.messages as ChatMessage[];
      return chat.activeReply && !list.some((message) => message.id === chat.activeReply.id)
        ? [...list, chat.activeReply as ChatMessage]
        : list;
    };
    return {
      id,
      chatId,
      members,
      all,
      say: async (text: string) => {
        const sent = await owner.post(`/api/chats/${chatId}/messages`, { text });
        expect(sent.status).toBe(201);
      },
      quiet: () =>
        vi.waitFor(
          async () => {
            const list = await all();
            if (list.some((message) => message.status === 'streaming')) throw new Error('Still streaming');
            return list;
          },
          { timeout: 15_000, interval: 50 },
        ),
      card: () =>
        vi.waitFor(
          async () => {
            for (const message of await all())
              for (const call of message.tools)
                if (call.status === 'waiting' && call.approval) return { ...call.approval, by: message.assistantId };
            throw new Error('No card yet');
          },
          { timeout: 15_000, interval: 50 },
        ),
    };
  }
  const started = (list: ChatMessage[]) => {
    const id = list.flatMap((message) => message.tools).findLast((call) => call.computer?.job)?.computer?.job?.id;
    if (!id) throw new Error('No job');
    return id;
  };

  it('are each member’s own, and Computer off is offered to turn on', async () => {
    const pair = await newGroup('Lina', 'Majd');
    const [lina = '', majd = ''] = pair.members;
    await owner.patch(`/api/assistants/${majd}`, { computer: false });
    ai.script.push(run({ command: 'uname' }), { text: 'Debian.' }, { text: 'As Lina says.' });
    await pair.say('@Lina @Majd What runs there?');
    const list = await pair.quiet();
    expect(list.slice(-2).map((message) => [message.assistantId, message.text])).toEqual([
      [lina, 'Debian.'],
      [majd, 'As Lina says.'],
    ]);
    expect(fake.computers.has(lina)).toBe(true);
    expect(fake.computers.has(majd)).toBe(false);
    const tools = (name: string) => requestOf(name)?.tools?.map((tool) => tool.function.name) ?? [];
    expect(tools('Lina')).toEqual(expect.arrayContaining(['computer_run', 'browser_open', 'computer_needs_you']));
    expect(tools('Majd')).toContain('computer_offer');
    expect(tools('Majd')).not.toContain('computer_run');
    // What Lina's command printed is not given to Majd: only what she said.
    expect(JSON.stringify(requestOf('Majd')?.messages.slice(1))).not.toContain('GNU/Linux');
  });

  it('stay awake while their card waits in the group, and go on once it is answered', async () => {
    const pair = await newGroup('Nadia', 'Osama');
    const [nadia = ''] = pair.members;
    ai.script.push(run({ command: 'echo hi' }), {
      calls: [{ name: 'computer_needs_you', args: { reason: 'Please solve the CAPTCHA.' } }],
    });
    await pair.say('@Nadia Sign me in.');
    const card = await pair.card();
    expect(card).toMatchObject({ by: nadia, needsYou: true });
    await yana.db.pool.query(`update computers set last_used_at = now() - interval '1 hour' where assistant_id = $1`, [
      nadia,
    ]);
    await yana.app.get(ComputersService).tick();
    expect(fake.computers.get(nadia)?.running).toBe(true);
    expect((await owner.post(`/api/approvals/${card.id}`, { decision: 'allow' })).status).toBe(204);
    expect((await pair.quiet()).at(-1)?.tools.at(-1)).toMatchObject({ name: 'computer_needs_you', status: 'done' });
  });

  it('pay with a card of the vault only after its card, also under Never ask without a limit', async () => {
    const made = await owner.post(`/api/spaces/${spaceId}/vault`, {
      kind: 'card',
      title: 'Group Visa',
      number: '4111 1111 1111 1111',
      expiry: '08/34',
      name: 'Omar Haddad',
      cvc: '917',
    });
    expect(made.status).toBe(201);
    const pair = await newGroup('Rami', 'Salma');
    const [rami = ''] = pair.members;
    await owner.put('/api/me/approvals', { mode: 'never' });
    try {
      const steps = [
        { kind: 'fill_card', ref: 'e1', card: 'Group Visa', detail: 'number', reason: 'A ticket, 84 SAR.' },
      ];
      ai.script.push(
        { calls: [{ name: 'browser_open', args: { url: 'https://shop.example/checkout' } }] },
        { calls: [{ name: 'browser_act', args: { steps } }] },
        { text: 'Not paid.' },
      );
      const before = fake.browsers.length;
      await pair.say('@Rami Buy a ticket.');
      const card = await pair.card();
      expect(card).toMatchObject({ by: rami, cardAsk: { host: 'shop.example' } });
      expect((await owner.post(`/api/approvals/${card.id}`, { decision: 'deny' })).status).toBe(204);
      await pair.quiet();
      expect(fake.browsers.length).toBe(before + 1);
    } finally {
      await owner.put('/api/me/approvals', { mode: 'ask' });
    }
  });

  it('tell a job’s end in the group where it was started, and that member answers it', async () => {
    const pair = await newGroup('Tariq', 'Wafa');
    const [tariq = '', wafa = ''] = pair.members;
    ai.script.push(run({ command: 'long build', background: true }), { text: 'Started.' }, { text: 'I wait.' });
    await pair.say('@Tariq @Wafa Build it.');
    const id = started(await pair.quiet());
    fake.jobs.set(id, { state: 'done', code: 0, output: 'built in 40 minutes' });
    ai.script.push({ text: 'The build is done.' });
    await look();
    await vi.waitFor(async () => expect((await pair.all()).at(-1)?.text).toBe('The build is done.'), {
      timeout: 15_000,
    });
    const list = await pair.quiet();
    expect(list.at(-2)).toMatchObject({ assistantId: tariq, routine: { kind: 'job', jobId: id, exitCode: 0 } });
    expect(list.at(-1)).toMatchObject({ assistantId: tariq, status: 'complete' });
    expect(requestOf('Tariq')?.messages.at(-1)?.content).toContain('built in 40 minutes');
    // Nothing in the member's own chat; and the other member does not read the job as its own.
    expect((await owner.get(`/api/assistants/${tariq}/chat`)).json.messages).toEqual([]);
    ai.script.push({ text: 'Good.' });
    await pair.say('@Wafa And you?');
    expect((await pair.quiet()).at(-1)?.assistantId).toBe(wafa);
    const read = JSON.stringify(requestOf('Wafa')?.messages.slice(1));
    expect(read).toContain('The build is done.');
    expect(read).not.toContain('built in 40 minutes');
  });

  it('tell a job that ends during a turn after everyone has answered, once', async () => {
    const pair = await newGroup('Yara', 'Ziad');
    const [yara = '', ziad = ''] = pair.members;
    ai.script.push(run({ command: 'long scan', background: true }), { text: 'Started.' });
    await pair.say('@Yara Scan it.');
    const id = started(await pair.quiet());
    // Ziad answers, and Yara after him: the job ends while he writes.
    ai.script.push(run({ command: 'hold' }));
    await pair.say('@Ziad @Yara What else?');
    await vi.waitFor(() => expect(fake.holding).toBe(true), { timeout: 15_000 });
    fake.jobs.set(id, { state: 'done', code: 0, output: 'scanned' });
    await look();
    const before = (await pair.all()).length;
    ai.script.push({ text: 'Mine is done.' }, { text: 'And the scan is done.' });
    fake.release?.();
    await vi.waitFor(async () => expect((await pair.all()).at(-1)?.text).toBe('And the scan is done.'), {
      timeout: 15_000,
    });
    // Yara's turn read the notice as it came before it: one reply says it, not two.
    const list = await pair.quiet();
    expect(list.slice(before).map((message) => message.assistantId)).toEqual([yara]);
    expect(requestOf('Yara')?.messages.at(-1)?.content).toContain('scanned');

    // With only Ziad to answer, Yara follows him.
    ai.script.push(run({ command: 'long scan 2', background: true }), { text: 'Started.' });
    await pair.say('@Yara Again.');
    const second = started(await pair.quiet());
    ai.script.push(run({ command: 'hold' }));
    await pair.say('@Ziad Wait.');
    await vi.waitFor(() => expect(fake.holding).toBe(true), { timeout: 15_000 });
    fake.jobs.set(second, { state: 'done', code: 0, output: 'scanned twice' });
    await look();
    ai.script.push({ text: 'Waited.' }, { text: 'The second scan is done.' });
    fake.release?.();
    await vi.waitFor(async () => expect((await pair.all()).at(-1)?.text).toBe('The second scan is done.'), {
      timeout: 15_000,
    });
    const end = (await pair.quiet()).filter((message) => !message.routine).slice(-2);
    expect(end.map((message) => message.assistantId)).toEqual([ziad, yara]);
  });

  it('tell a job in the member’s own chat once it has left the group', async () => {
    const trio = await newGroup('Adam', 'Bana', 'Celine');
    const [adam = '', ...others] = trio.members;
    ai.script.push(run({ command: 'long copy', background: true }), { text: 'Started.' });
    await trio.say('@Adam Copy it.');
    const id = started(await trio.quiet());
    expect((await owner.patch(`/api/groups/${trio.id}`, { assistantIds: others })).status).toBeLessThan(300);
    const before = (await trio.all()).length;
    fake.jobs.set(id, { state: 'done', code: 0, output: 'copied' });
    ai.script.push({ text: 'Copied.' });
    await look();
    await vi.waitFor(
      async () =>
        expect((await owner.get(`/api/assistants/${adam}/chat`)).json.messages.at(-1)).toMatchObject({
          text: 'Copied.',
          status: 'complete',
        }),
      { timeout: 15_000 },
    );
    expect((await trio.all()).length).toBe(before);
  });
});

describe('computer_needs_you', () => {
  const waitingCard = (chat: Awaited<ReturnType<typeof newChat>>, id: string) =>
    vi.waitFor(
      async () => {
        const call = (await chat.replyOf(id))?.tools.find((each) => each.approval?.needsYou);
        if (call?.status !== 'waiting' || !call.approval) throw new Error('No card yet');
        return call.approval;
      },
      { timeout: 15_000, interval: 50 },
    );
  const ask = {
    calls: [{ name: 'computer_needs_you', args: { reason: 'Please solve the CAPTCHA on the sign-in page.' } }],
  };

  it('waits on a card, keeps the computer awake, and goes on after I’m done', async () => {
    const chat = await newChat('Hala');
    ai.script.push({ calls: [{ name: 'computer_run', args: { command: 'echo hi' } }] }, ask);
    const id = await chat.send('Sign me in.');
    const card = await waitingCard(chat, id);
    expect(card).toMatchObject({ detail: 'Please solve the CAPTCHA on the sign-in page.', needsYou: true });
    expect((await chat.replyOf(id))?.tools.at(-1)?.summary).toBe('Waiting for you on the computer');
    // Idle by the clock, but a Needs you waits: the minute's check leaves it running.
    await yana.db.pool.query(`update computers set last_used_at = now() - interval '1 hour' where assistant_id = $1`, [
      chat.assistantId,
    ]);
    await yana.app.get(ComputersService).tick();
    expect(fake.computers.get(chat.assistantId)?.running).toBe(true);
    expect((await owner.post(`/api/approvals/${card.id}`, { decision: 'allow' })).status).toBe(204);
    const reply = await chat.ended(id);
    expect(reply.tools.at(-1)).toMatchObject({
      name: 'computer_needs_you',
      status: 'done',
      summary: 'You helped on the computer: Please solve the CAPTCHA on the sign-in page.',
    });
    const told = ai.requests.at(-1)?.messages.filter((message) => message.role === 'tool') ?? [];
    expect(told.at(-1)?.content).toContain('The person says they are done.');
  });

  it('Skip tells the model the person did not do it', async () => {
    const chat = await newChat('Imad');
    ai.script.push(ask);
    const id = await chat.send('Sign me in.');
    const card = await waitingCard(chat, id);
    expect((await owner.post(`/api/approvals/${card.id}`, { decision: 'deny' })).status).toBe(204);
    const reply = await chat.ended(id);
    expect(reply.tools.at(-1)).toMatchObject({
      status: 'failed',
      summary: 'Skipped: Please solve the CAPTCHA on the sign-in page.',
    });
    const told = ai.requests.at(-1)?.messages.filter((message) => message.role === 'tool') ?? [];
    expect(told.at(-1)?.content).toContain('The person did not do this step');
  });

  it('a new message counts as Skip', async () => {
    const chat = await newChat('Jana');
    ai.script.push(ask);
    const id = await chat.send('Sign me in.');
    await waitingCard(chat, id);
    await chat.send('Never mind.');
    const reply = await chat.ended(id);
    expect(reply.tools.at(-1)).toMatchObject({ status: 'failed', summary: 'Skipped: you wrote instead' });
  });
});

describe('the screen', () => {
  it('takes one call at a time, waits while the person has control, and looks first after it', async () => {
    const chat = await newChat('Kamal');
    const computers = yana.app.get(ComputersService);
    const signal = new AbortController().signal;
    const states: string[] = [];
    // The first call wakes the computer; a call that starts it waits for the desktop to draw.
    await computers.screenAct(chat.assistantId, [], signal, () => {});
    const release = computers.takeControl(chat.assistantId);
    const first = computers.screenAct(chat.assistantId, [{ action: 'key', key: 'Return' }], signal, (now) =>
      states.push(`first ${now}`),
    );
    const second = computers.screenAct(chat.assistantId, [{ action: 'key', key: 'Tab' }], signal, (now) =>
      states.push(`second ${now}`),
    );
    await vi.waitFor(() => expect(states).toEqual(expect.arrayContaining(['first waiting', 'second queued'])));
    const before = fake.screens.length;
    release();
    const [one, two] = await Promise.all([first, second]);
    // The person used the screen: the first call's actions were not done; the second's were.
    expect(one.handedBack).toBe(true);
    expect(two.handedBack).toBe(false);
    expect(fake.screens.slice(before)).toEqual([[], [{ action: 'key', key: 'Tab' }]]);
  });

  it('browser calls take the screen’s turn; after the person used the computer, the next act only reads', async () => {
    const chat = await newChat('Kamal');
    const computers = yana.app.get(ComputersService);
    const signal = new AbortController().signal;
    const states: string[] = [];
    await computers.browser(chat.assistantId, { tool: 'read' }, signal, () => {});
    const release = computers.takeControl(chat.assistantId);
    const steps = [{ kind: 'click' as const, ref: 'e1' }];
    const act = computers.browser(chat.assistantId, { tool: 'act', steps }, signal, (now) => states.push(`act ${now}`));
    const screen = computers.screenAct(chat.assistantId, [], signal, (now) => states.push(`screen ${now}`));
    await vi.waitFor(() => expect(states).toEqual(expect.arrayContaining(['act waiting', 'screen queued'])));
    const before = fake.browsers.length;
    release();
    const [acted] = await Promise.all([act, screen]);
    expect(acted.handedBack).toBe(true);
    expect(fake.browsers.slice(before)).toEqual([{ tool: 'read' }]);
    // Once read, the next act is done.
    expect((await computers.browser(chat.assistantId, { tool: 'act', steps }, signal, () => {})).handedBack).toBe(
      false,
    );
    expect(fake.browsers.at(-1)).toEqual({ tool: 'act', steps });
    // A read after a hand-back is the fresh look: the act after it is done.
    computers.takeControl(chat.assistantId)();
    expect((await computers.browser(chat.assistantId, { tool: 'read' }, signal, () => {})).handedBack).toBe(false);
    const after = await computers.browser(chat.assistantId, { tool: 'act', steps }, signal, () => {});
    expect(after.handedBack).toBe(false);
    expect(fake.browsers.at(-1)).toEqual({ tool: 'act', steps });
  });
});
