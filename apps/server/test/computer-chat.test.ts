import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ChatMessage } from '@app/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ComputersService } from '../src/computers/computers.service';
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
    dropped: 0,
    holding: false,
    afterRun: undefined as (() => Promise<void>) | undefined,
    envFile: '',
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
      return send(200, { ok: true, url: 'https://example.com/', title: 'Example', page: 'Hello', completed: 0 });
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
      if (body.command === 'hold') {
        state.holding = true;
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
    ended: (id: string) =>
      vi.waitFor(
        async () => {
          const reply = await replyOf(id);
          if (!reply || reply.status === 'streaming') throw new Error('Still streaming');
          return reply;
        },
        { timeout: 15_000, interval: 50 },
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

  it('is not offered with Computer off', async () => {
    const chat = await newChat('Eli');
    expect((await owner.patch(`/api/assistants/${chat.assistantId}`, { computer: false })).status).toBe(200);
    await chat.ended(await chat.send('Hello'));
    expect(offered()).not.toContain('computer_run');
    expect(ai.requests.at(-1)?.messages[0]?.content).toContain('use apps or a computer');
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
