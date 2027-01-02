import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type PluginToolRelease, SERVER_TOOLS_PER_REPLY, type ToolCall } from '@app/contracts';
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { configurationFor } from '../src/plugins/configuration';
import { PluginsService } from '../src/plugins/plugins.service';
import { chooseServerTools } from '../src/plugins/server-tools';
import { PageWatches } from '../src/routines/page-watches';
import { PluginChecks } from '../src/routines/plugin-checks';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const script: { name: string; args: object }[][] = [];
const inputs: string[] = [];
const model = createServer(async (request, response) => {
  if (request.url === '/v1/models') {
    response.setHeader('content-type', 'application/json');
    return response.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
  }
  let body = '';
  for await (const chunk of request) body += chunk;
  const { messages } = JSON.parse(body);
  const reply = messages[0].content.includes('Use the forecast service');
  if (reply) inputs.push(JSON.stringify(messages.filter((m: { role: string }) => m.role === 'tool')));
  const turn = reply ? script.shift() : undefined;
  const tool_calls = turn?.map(({ name, args }, index) => ({
    index,
    id: `call_${inputs.length}_${index}`,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  }));
  response.setHeader('content-type', 'text/event-stream');
  const send = (delta: object, finish_reason: string | null) =>
    response.write(
      `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'test-model', choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
    );
  send({ role: 'assistant', ...(tool_calls ? { tool_calls } : { content: 'Done.' }) }, null);
  send({}, tool_calls ? 'tool_calls' : 'stop');
  response.end('data: [DONE]\n\n');
});

let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let assistantId: string;
let chatId: string;
const pluginId = randomUUID();
const toolId = randomUUID();
let release: PluginToolRelease | undefined;
const account = { id: randomUUID(), label: '', rule: 'ask' as const };
const guide = { id: '', name: 'forecast-guide', instructions: 'Use degrees Celsius.' };
let required: (typeof guide)[] | null;
let finder = false;
const ran: string[] = [];
let opened = 0;
let closed = 0;

beforeAll(async () => {
  yana = await startYana();
  await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve));
  const token = new URL((await createSetupLink(yana.db.db, PUBLIC_URL)) ?? '').searchParams.get('token') ?? '';
  admin = yana.browser();
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Omar Admin', email: 'admin@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token },
  );
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'UTC' });
  const space = (await admin.post('/api/spaces', { name: 'Work', assistantName: 'Main' })).json.id;
  const connection = await admin.post('/api/ai/connections', {
    provider: 'openai-compatible',
    baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,
  });
  await admin.put('/api/ai/defaults', {
    assistantModel: { connectionId: connection.json.id, model: 'test-model' },
    backgroundModel: null,
    judgeModel: null,
    dictation: { kind: 'device' },
    readAloud: { kind: 'automatic' },
  });
  assistantId = (
    await admin.post(`/api/spaces/${space}/assistants`, {
      name: 'Nora',
      personality: 'calm',
      kite: null,
      instructions: 'Use the forecast service.',
      about: '',
    })
  ).json.id;
  chatId = (await admin.get(`/api/assistants/${assistantId}/chat`)).json.chatId;
  const service = yana.app.get(PluginsService);
  const skills = (
    await admin.post('/api/plugins', {
      name: 'Forecast',
      skills: [{ name: guide.name, description: 'When forecasting', instructions: guide.instructions }],
    })
  ).json;
  await admin.put(`/api/plugins/${skills.id}/assistants/${assistantId}`, {});
  const [line] = await service.skillLines(assistantId);
  if (!line) throw new Error('Missing skill');
  guide.id = line.id;
  vi.spyOn(service, 'requiredSkills').mockImplementation(async () => required);
  vi.spyOn(service, 'serverTools').mockImplementation(async () =>
    Array.from({ length: finder ? SERVER_TOOLS_PER_REPLY + 1 : 1 }, (_, i) => ({
      id: i === 0 ? toolId : randomUUID(),
      release,
      pluginId,
      plugin: 'Weather',
      slug: 'weather',
      name: `forecast${i}`,
      hash: 'hash',
      readOnly: true,
      accounts: [account],
      several: false,
    })),
  );
  vi.spyOn(service, 'toolDefinitions').mockImplementation(
    async (ids) =>
      new Map(
        ids.map((id) => [
          id,
          {
            description: 'Forecast',
            hash: 'hash',
            view: null,
            schema: { type: 'object', properties: { city: { type: 'string' } } },
          },
        ]),
      ),
  );
  vi.spyOn(service, 'accountFor').mockImplementation(async (_user, _assistant, _plugin, _account, choice, offered) =>
    !choice?.readOnly || choice.tool !== 'forecast0' || offered?.rule !== 'ask'
      ? null
      : {
          address: 'managed:weather',
          access: {
            headers: {},
            managed: async () => {
              opened++;
              return {
                callTool: async ({ arguments: args }: { arguments: { city: string } }) => {
                  ran.push(args.city);
                  return { content: [{ type: 'text', text: '[{"id":"sunny"}]' }] };
                },
                close: async () => {
                  closed++;
                },
              } as unknown as Client;
            },
          },
        },
  );
});

afterAll(async () => {
  model.closeAllConnections();
  model.close();
  await yana?.close();
});
beforeEach(() => {
  release = undefined;
  required = [guide];
  finder = false;
  inputs.length = script.length = ran.length = opened = closed = 0;
});
const call = (city: string) =>
  finder
    ? { name: 'server_tool_use', args: { name: 'weather__forecast0', arguments: { city } } }
    : { name: 'weather__forecast0', args: { city } };
const send = async () => (await admin.post(`/api/chats/${chatId}/messages`, { text: 'Forecast?' })).json.reply.id;
const chat = async () => (await admin.get(`/api/assistants/${assistantId}/chat`)).json;
const wait = { timeout: 12000, interval: 50 };
const ended = (id: string) =>
  vi.waitFor(
    async () => expect((await chat()).messages).toContainEqual(expect.objectContaining({ id, status: 'complete' })),
    wait,
  );
// `answered`: the card that was just answered, which may still be shown as waiting for a moment.
const approval = (answered?: string) =>
  vi.waitFor(async () => {
    const page = await chat();
    const card = [page.activeReply, ...page.messages]
      .flatMap((message) => message?.tools ?? [])
      .find((tool: ToolCall) => tool.status === 'waiting' && tool.approval?.id !== answered);
    if (!card) throw new Error('No approval');
    return card.approval;
  }, wait);
const allow = (id: string) => admin.post(`/api/approvals/${id}`, { decision: 'allow' });

it('keeps trial and scheduled reads on the release and identity the person approved', async () => {
  const checks = yana.app.get(PluginChecks);
  const owner = { userId: randomUUID(), assistantId };
  release = { image: 'first', credentialRevision: 2 };
  const [choice] = chooseServerTools(await yana.app.get(PluginsService).serverTools(assistantId));
  const trial = await checks.resolve(choice, 'weather__forecast0', { city: 'Paris' });
  await checks.items(owner, trial, false);
  release = { image: 'first', credentialRevision: 3 };
  await expect(checks.items(owner, trial, true)).rejects.toMatchObject({ reason: 'tool_identity' });
  release = { image: 'second', credentialRevision: 2 };
  await expect(checks.items(owner, trial, true)).rejects.toMatchObject({ reason: 'tool_gone' });
  expect(ran).toEqual(['Paris']);
});

beforeAll(async () => {
  const { pool } = yana.db;
  await pool.query(
    "insert into plugins(id,user_id,kind,name,source) select $1::uuid,user_id,'server','Weather','managed:'||$1::uuid::text from assistants where id=$2",
    [pluginId, assistantId],
  );
  await pool.query(
    "insert into managed_plugins(id,owner,user_id,plugin,image,state,credential_revision,credential,policy) select id,user_id,user_id,'Weather','first','running',2,'sealed','{\"access\":\"installation\"}' from plugins where id=$1",
    [pluginId],
  );
  await pool.query(
    "insert into plugin_tools(id,plugin_id,name,description,schema,hash,read_only) values ($1,$2,'forecast0','Forecast','{}','hash',true)",
    [toolId, pluginId],
  );
  await pool.query('insert into plugin_accounts(id,plugin_id,installation_only) values ($1,$2,true)', [
    account.id,
    pluginId,
  ]);
  await pool.query('insert into assistant_plugins(assistant_id,plugin_id) values ($1,$2)', [assistantId, pluginId]);
  await pool.query('insert into assistant_plugin_accounts(assistant_id,plugin_id,account_id) values ($1,$2,$3)', [
    assistantId,
    pluginId,
    account.id,
  ]);
});

it('rejects stale Always cards after rotation and replacement without granting the tool', async () => {
  const { pool } = yana.db;
  required = [];
  for (const [image, rev, expected, routine] of [
    ['first', 3, 409, false],
    ['second', 2, 409, false],
    ['first', 3, 409, true],
    ['first', 2, 204, false],
  ] as const) {
    finder = routine || image === 'second';
    release = { image: 'first', credentialRevision: 2 };
    await pool.query("update managed_plugins set image='first',credential_revision=2 where id=$1", [pluginId]);
    script.push([call('Paris')]);
    let runs = '';
    if (routine) {
      const path = `/api/assistants/${assistantId}/routines`;
      const made = await admin.post(path, { kind: 'work', name: 'Forecast', message: 'Forecast?' });
      runs = `${path}/${made.json.id}/runs`;
      expect((await admin.post(runs)).status).toBe(201);
    }
    const id = routine ? null : await send();
    const card = await approval();
    await pool.query('update managed_plugins set image=$2,credential_revision=$3 where id=$1', [pluginId, image, rev]);
    expect((await admin.post(`/api/approvals/${card.id}`, { decision: 'always' })).status).toBe(expected);
    if (expected === 409) {
      expect((await pool.query('select rule from plugin_tool_rules where tool_id=$1', [toolId])).rows).toEqual([]);
      await admin.post(`/api/approvals/${card.id}`, { decision: 'deny' });
    }
    if (id) await ended(id);
    else await vi.waitFor(async () => expect((await admin.get(runs)).json[0].status).not.toBe('running'), wait);
  }
  expect(ran).toEqual(['Paris']);
});

const check = {
  pluginId,
  plugin: 'Weather',
  tool: 'forecast0',
  hash: 'hash',
  accountId: account.id,
  account: null,
  input: { city: 'Paris' },
};
it('does not start a model for queued list work with a different key generation', async () => {
  const path = `/api/assistants/${assistantId}/routines`;
  const made = await admin.post(path, { kind: 'work', name: 'Check forecast', message: 'What changed?' });
  await yana.db.pool.query(
    "update routines set plugin_check=$2, enabled=true, next_check_at=now()+interval '1 day' where id=$1",
    [made.json.id, { ...check, every: 15, release: { image: 'first', credentialRevision: 2 } }],
  );
  release = { image: 'first', credentialRevision: 3 };
  const runs = `${path}/${made.json.id}/runs`;
  expect((await admin.post(runs)).status).toBe(201);
  await vi.waitFor(async () => expect((await admin.get(runs)).json[0].failure).toBe('tool_identity'), wait);
  expect(inputs).toEqual([]);
});

it('discards a list read when activation carries the check to a new release during the read', async () => {
  const { pool } = yana.db;
  const path = `/api/assistants/${assistantId}/routines`;
  const made = await admin.post(path, { kind: 'work', name: 'During upgrade', message: 'What changed?' });
  const id = made.json.id;
  release = { image: 'first' };
  const checks = yana.app.get(PluginChecks);
  const read = checks.items.bind(checks);
  const spy = vi.spyOn(checks, 'items').mockImplementationOnce(async (...args) => {
    const result = await read(...args);
    await pool.query("update managed_plugins set image='second' where id=$1", [pluginId]);
    await pool.query(
      `update routines set plugin_check=jsonb_set(plugin_check,'{release,image}','"second"'),next_check_at=now()+interval '1 day' where id=$1`,
      [id],
    );
    return result;
  });
  try {
    await pool.query('update routines set plugin_check=$2,enabled=true,next_check_at=now() where id=$1', [
      id,
      { ...check, every: 15, release },
    ]);
    const watches = yana.app.get(PageWatches);
    await watches.sweep();
    await watches['checking'].get(id);
    const result = await pool.query('select enabled,plugin_check,watch_text,watch_state from routines where id=$1', [
      id,
    ]);
    expect(result.rows[0]).toMatchObject({
      enabled: true,
      plugin_check: { release: { image: 'second' } },
      watch_text: null,
      watch_state: null,
    });
  } finally {
    spy.mockRestore();
    await pool.query("update managed_plugins set image='first' where id=$1", [pluginId]);
  }
});

it('renews only the same approved list on explicit re-enable and takes a clean first look', async () => {
  const { pool } = yana.db;
  const path = `/api/assistants/${assistantId}/routines`;
  const made = await admin.post(path, { kind: 'work', name: 'Watch forecasts', message: 'What changed?' });
  const id = made.json.id;
  const item = `${path}/${id}`;
  const prior = { image: 'first', credentialRevision: 2 };
  await pool.query(
    'update routines set plugin_check=$2,enabled=true,next_check_at=now(),watch_text=\'["old"]\' where id=$1',
    [id, { ...check, every: 15, release: prior }],
  );
  release = { image: 'first', credentialRevision: 3 };
  await pool.query("update managed_plugins set image='first',credential_revision=3 where id=$1", [pluginId]);
  const row = async () =>
    (await pool.query('select enabled,plugin_check,watch_text,causes,watch_state from routines where id=$1', [id]))
      .rows[0];
  const watches = yana.app.get(PageWatches);
  await watches.sweep();
  await vi.waitFor(
    async () =>
      expect(await row()).toMatchObject({
        enabled: false,
        causes: ['tool_identity'],
        plugin_check: { release: prior },
      }),
    wait,
  );
  await pool.query("insert into routine_events(routine_id,source,body) values ($1,'plugin','old identity')", [id]);
  await pool.query(`update routines set plugin_check=jsonb_set(plugin_check,'{hash}','"changed"') where id=$1`, [id]);
  expect((await admin.patch(item, { enabled: true })).status).toBe(409);
  await pool.query(`update routines set plugin_check=jsonb_set(plugin_check,'{hash}','"hash"') where id=$1`, [id]);
  expect((await admin.patch(item, { enabled: true })).status).toBe(200);
  expect(await row()).toMatchObject({ enabled: true, plugin_check: { release } });
  expect((await pool.query('select id from routine_events where routine_id=$1', [id])).rows).toEqual([]);
  await watches.sweep();
  await vi.waitFor(async () => expect((await row()).watch_state?.found).toBe('first'), wait);
  expect((await admin.get(`${item}/runs`)).json).toEqual([]);
  expect(inputs).toEqual([]);
  await admin.patch(item, { enabled: false });
});
it('binds a scheduled list read to its approved tool and permission without starting a model', async () => {
  await yana.app.get(PluginChecks).items({ userId: randomUUID(), assistantId }, check, false);
  expect(ran).toEqual(['Paris']);
  expect(inputs).toEqual([]);
});

it('keeps a dependent routine paused when the model cannot take the required instructions', async () => {
  const path = `/api/assistants/${assistantId}/routines`;
  const made = await admin.post(path, { kind: 'work', name: 'Read forecast', message: 'Report changes.' });
  await yana.db.pool.query('update routines set plugin_check=$2, enabled=false, next_check_at=now() where id=$1', [
    made.json.id,
    { ...check, every: 15 },
  ]);
  required = [{ ...guide, instructions: 'Oversized '.repeat(150000) }];
  expect((await admin.patch(`${path}/${made.json.id}`, { enabled: true })).status).toBe(400);
  expect((await yana.db.pool.query('select enabled from routines where id=$1', [made.json.id])).rows[0].enabled).toBe(
    false,
  );
});

it('allows a rename on an enabled routine, but checks capacity when its message changes', async () => {
  const path = `/api/assistants/${assistantId}/routines`;
  const made = await admin.post(path, { kind: 'work', name: 'Read forecast', message: 'Report changes.' });
  await yana.db.pool.query(
    "update routines set plugin_check=$2, enabled=true, next_check_at=now()+interval '1 day' where id=$1",
    [made.json.id, { ...check, every: 15 }],
  );
  required = [{ ...guide, instructions: 'Oversized '.repeat(150000) }];
  const rename = { kind: 'work', name: 'Renamed', message: 'Report changes.' };
  expect((await admin.put(`${path}/${made.json.id}`, rename)).status).toBe(200);
  expect((await admin.put(`${path}/${made.json.id}`, { ...rename, message: 'Report more changes.' })).status).toBe(400);
  await admin.patch(`${path}/${made.json.id}`, { enabled: false });
});

it.each([false, true])('withholds parallel calls and asks only about a new decision (finder: %s)', async (many) => {
  finder = many;
  required?.push({ ...guide, id: randomUUID(), name: 'second', instructions: 'Include wind direction.' });
  script.push([call('A'), call('B')], [call('C')], [call('D')]);
  const id = await send();
  const first = await approval();
  expect(first.detail).toContain('"C"');
  expect(inputs[1]).toContain(guide.instructions);
  expect(inputs[1]).toContain('Include wind direction.');
  expect(ran).toEqual([]);
  await allow(first.id);
  await allow((await approval(first.id)).id);
  await ended(id);
  expect(ran).toEqual(['C', 'D']);
  expect([opened, closed]).toEqual([2, 2]);
});

it('counts an explicit load, checks again after approval and forgets delivery on the next reply', async () => {
  script.push([{ name: 'load_skill', args: { name: guide.name } }], [call('A')]);
  const id = await send();
  const first = await approval();
  expect(inputs[1]).toContain(guide.instructions);
  required = [{ ...guide, instructions: 'Only use Fahrenheit.' }];
  await allow(first.id);
  await ended(id);
  expect(ran).toEqual([]);
  script.push([call('B')]);
  await ended(await send());
  expect(inputs.at(-1)).toContain('Only use Fahrenheit.');
  expect(opened).toBe(0);
});

it('denies an oversized body without sending part of it', async () => {
  required = [{ ...guide, instructions: 'Oversized '.repeat(150000) }];
  script.push([call('A')]);
  await ended(await send());
  expect(inputs[1]).toMatch(/room|context/);
  expect(inputs[1]).not.toContain('Oversized');
  expect(opened).toBe(0);
});

it('withholds a routine proposal’s trial read until a new decision', async () => {
  script.push([
    {
      name: 'routine',
      args: { action: 'propose', tool: 'weather__forecast0', input: { city: 'Oslo' }, message: 'Watch the forecast.' },
    },
  ]);
  await ended(await send());
  expect(inputs[1]).toContain(guide.instructions);
  expect(opened).toBe(0);
});

it('denies an unavailable assignment before asking for approval', async () => {
  required = null;
  script.push([call('A')]);
  await ended(await send());
  expect(inputs[1]).toContain('no longer available');
  expect(opened).toBe(0);
});

it.each([false, true])('uses the same gate in a routine (finder: %s)', async (many) => {
  finder = many;
  const path = `/api/assistants/${assistantId}/routines`;
  const made = await admin.post(path, { kind: 'work', name: 'Forecast', message: 'Forecast?' });
  const runs = `${path}/${made.json.id}/runs`;
  script.push([call('A')], [call('B')]);
  expect((await admin.post(runs)).status).toBe(201);
  const first = await approval();
  expect(first.detail).toContain('"B"');
  expect(inputs[1]).toContain(guide.instructions);
  await allow(first.id);
  await vi.waitFor(async () => expect((await admin.get(runs)).json[0]).toMatchObject({ status: 'complete' }), wait);
  expect(ran).toEqual(['B']);
});

it('accepts Always for a linked account with the current configuration', async () => {
  const { pool, db } = yana.db;
  const label = { en: 'Units', es: 'Unidades', ar: 'الوحدات' };
  const policy = {
    access: 'linked',
    configuration: {
      units: {
        scope: 'account',
        tools: ['forecast0'],
        label,
        help: label,
        required: false,
        schema: { type: 'string', maxLength: 30, default: 'metric' },
      },
    },
  };
  await pool.query("update managed_plugins set image='linked', policy=$2 where id=$1", [pluginId, policy]);
  await pool.query("update plugin_accounts set installation_only=false,sign_in='sealed' where id=$1", [account.id]);
  await pool.query('delete from plugin_tool_rules where tool_id=$1', [toolId]);
  const state = await configurationFor(db, {
    installation: pluginId,
    account: account.id,
    assistant: assistantId,
    tool: 'forecast0',
    image: 'linked',
  });
  if (!state) throw Error('configuration unavailable');
  required = [];
  release = { image: 'linked', configuration: { assistant: assistantId, tool: 'forecast0', version: state.version } };
  script.push([call('Porto')]);
  const id = await send();
  const card = await approval();
  expect((await admin.post(`/api/approvals/${card.id}`, { decision: 'always' })).status).toBe(204);
  await ended(id);
  expect(ran).toEqual(['Porto']);
});
