import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const login = { email: 'watch@example.com', password: randomUUID() };
const path = '/api/phone/watch';
const ios = { platform: 'ios', relayToken: null };
const reply = 'I received the note.';
const provider = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  if (req.url === '/v1/models') {
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
  }
  if (req.url !== '/v1/chat/completions') return res.writeHead(404).end();
  res.setHeader('Content-Type', 'text/event-stream');
  const last = JSON.parse(body).messages.at(-1);
  const ask = last.role === 'user' && JSON.stringify(last.content).includes('Try an approval');
  const call = { index: 0, id: 'call_1', type: 'function', function: { name: 'practice_action', arguments: '{}' } };
  for (const [delta, finish_reason] of [
    [{ role: 'assistant', ...(ask ? { tool_calls: [call] } : { content: reply }) }, null],
    [{}, ask ? 'tool_calls' : 'stop'],
  ]) {
    const chunk = {
      id: 'chatcmpl-1',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'test-model',
      choices: [{ index: 0, delta, finish_reason }],
    };
    res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  }
  res.end('data: [DONE]\n\n');
});
let yana: Yana;
let owner: ReturnType<Yana['browser']>;
let assistantId: string;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const read = (token: string) => yana.browser().get('/api/watch', bearer(token));

beforeAll(async () => {
  yana = await startYana({ APPROVAL_PRACTICE: 'on' });
  owner = yana.browser();
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
  const token = new URL((await createSetupLink(yana.db.db, PUBLIC_URL)) ?? '').searchParams.get('token') ?? '';
  await owner.post('/api/auth/sign-up/email', { name: 'Sam', ...login }, { 'x-setup-token': token });
  await owner.put('/api/setup/server', { name: 'Home', timeZone: 'UTC' });
  const baseUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`;
  const connection = await owner.post('/api/ai/connections', { provider: 'openai-compatible', baseUrl });
  expect(
    (
      await owner.put('/api/ai/defaults', {
        assistantModel: { connectionId: connection.json.id, model: 'test-model' },
        backgroundModel: null,
        judgeModel: null,
        dictation: { kind: 'device' },
        readAloud: { kind: 'automatic' },
      })
    ).status,
  ).toBe(204);
  assistantId = (await owner.post('/api/spaces', { name: 'Personal', assistantName: 'Nora' })).json.mainAssistantId;
});
afterAll(async () => {
  provider.close();
  await yana?.close();
});

async function pair() {
  const phone = yana.browser();
  expect((await phone.post('/api/auth/sign-in/email', login)).status).toBe(200);
  const registered = await phone.put('/api/phone', ios);
  const issued = await phone.post(path);
  expect(issued.status).toBe(200);
  expect(issued.json.person).toBe(registered.json.person);
  return { phone, secret: registered.json.secret, token: issued.json.token, link: issued.json.link };
}

it('requires a signed-in iOS registration and keeps the phone and Watch credentials separate', async () => {
  expect((await yana.browser().post(path)).status).toBe(401);
  expect((await owner.post(path)).status).toBe(400);
  await owner.put('/api/phone', { ...ios, platform: 'android' });
  expect((await owner.post(path)).status).toBe(400);
  const { phone, token, secret, link } = await pair();
  expect((await phone.get(path)).json).toEqual({ link, buttons: [], routines: [] });
  expect((await read(token)).json).toMatchObject({ target: { assistantId, name: 'Nora' }, buttons: [], pending: [] });
  expect((await read(secret)).status).toBe(401);
  expect((await phone.get('/api/watch')).status).toBe(401);
  expect((await yana.browser().get('/api/phone/targets', bearer(secret))).status).toBe(200);
  for (const route of ['/api/phone/sign-in', '/api/phone/targets', path, '/api/me'])
    expect((await yana.browser().get(route, bearer(token))).status).toBe(401);
  expect((await yana.browser().post(path, {}, bearer(token))).status).toBe(401);
});

it('renews only the matching link, survives phone registration and disconnects without revoking the phone', async () => {
  const { phone, token, link } = await pair();
  const second = await pair();
  const { secret } = (await phone.put('/api/phone', ios)).json;
  await yana.db.pool.query("update phones set watch_until = now() + interval '1 minute' where watch_link = $1", [link]);
  expect((await second.phone.post(`${path}/renew`, { link })).status).toBe(404);
  expect((await phone.post(`${path}/renew`, { link })).status).toBe(204);
  const { rows } = await yana.db.pool.query(
    "select watch_until > now() + interval '1 day' as renewed from phones where watch_link = $1",
    [link],
  );
  expect(rows).toEqual([{ renewed: true }]);
  expect((await read(token)).status).toBe(200);
  expect((await phone.request('DELETE', `${path}/${link}`)).status).toBe(204);
  expect((await read(token)).status).toBe(401);
  expect((await phone.post(`${path}/renew`, { link })).status).toBe(404);
  expect((await read(second.token)).status).toBe(200);
  expect((await yana.browser().get('/api/phone/targets', bearer(secret))).status).toBe(200);
});

it('rejects expired, replaced and signed-out access', async () => {
  const { phone, token, link } = await pair();
  await yana.db.pool.query("update phones set watch_until = now() - interval '1 second' where watch_link = $1", [link]);
  expect((await read(token)).status).toBe(401);
  expect((await phone.post(`${path}/renew`, { link })).status).toBe(404);
  const old = (await phone.post(path)).json;
  const current = (await phone.post(path)).json;
  expect((await read(old.token)).status).toBe(401);
  await phone.request('DELETE', `${path}/${old.link}`);
  expect((await read(current.token)).status).toBe(200);
  await phone.post('/api/auth/sign-out');
  expect((await read(current.token)).status).toBe(401);
});

it('respects a new two-step sign-in requirement on reads and actions', async () => {
  const { token, phone, link } = await pair();
  await yana.db.pool.query('update server_settings set mfa_required = true');
  try {
    expect((await read(token)).status).toBe(401);
    expect((await yana.browser().post('/api/watch/capture', {}, bearer(token))).status).toBe(401);
    expect((await phone.post(`${path}/renew`, { link })).status).toBe(403);
  } finally {
    await yana.db.pool.query('update server_settings set mfa_required = false');
  }
});

it('rejects a live Watch token immediately when the parent session expires or is revoked', async () => {
  const { token, link } = await pair();
  await yana.db.pool.query(
    'update session set expires_at = now() where id = (select session_id from phones where watch_link = $1)',
    [link],
  );
  expect((await read(token)).status).toBe(401);
  const next = await pair();
  expect((await owner.post('/api/auth/revoke-other-sessions')).status).toBe(200);
  expect((await read(next.token)).status).toBe(401);
});

it('delivers a dictated note once, confirms the original chat and refuses to redirect a pending note', async () => {
  const { token } = await pair();
  const chat = `/api/assistants/${assistantId}/chat`;
  const note = { assistantId, text: 'Remember the lantern.', at: '2026-12-01T10:00:00.000Z', id: randomUUID() };
  const send = (body: object) => yana.browser().post('/api/watch/capture', body, bearer(token));
  expect((await send({ ...note, id: undefined })).status).toBe(400);
  expect((await send({ ...note, spaceId: randomUUID() })).status).toBe(400);
  expect((await send({ ...note, assistantId: randomUUID() })).status).toBe(409);
  expect(await send(note)).toEqual({ status: 200, json: { name: 'Nora' } });
  expect(await send(note)).toEqual({ status: 200, json: { name: 'Nora' } });
  const next = (await owner.post('/api/spaces', { name: 'Work', assistantName: 'Dana' })).json.mainAssistantId;
  await owner.put('/api/phone/quick-notes', { to: next });
  expect((await send({ ...note, id: randomUUID() })).status).toBe(409);
  expect((await send({ ...note, assistantId: next })).status).toBe(409);
  expect((await owner.get(`/api/assistants/${next}/chat`)).json.messages).toHaveLength(0);
  await vi.waitFor(async () => {
    expect((await owner.get(chat)).json.messages).toMatchObject([
      { id: note.id, role: 'user', text: note.text },
      { role: 'assistant', status: 'complete', text: reply },
    ]);
  }, 15_000);
  expect((await yana.db.pool.query('select spoken_at from messages where id=$1', [note.id])).rows).toEqual([
    { spoken_at: new Date(note.at) },
  ]);
});

it('shows a live practice request, answers once and returns the completed reply', async () => {
  const { token } = await pair();
  const { chatId } = (await owner.get(`/api/assistants/${assistantId}/chat`)).json;
  const sent = await owner.post(`/api/chats/${chatId}/messages`, { text: 'Try an approval' });
  expect(sent.status).toBe(201);
  const id = sent.json.reply.id;
  const decision = await vi.waitFor(async () => {
    const [request] = (await read(token)).json.pending;
    expect(request).toMatchObject({ id, assistant: 'Nora', text: expect.stringContaining('Run a practice action') });
    return { id, approval: request.approval, text: request.text, decision: 'allow' };
  }, 15_000);
  const answer = () => yana.browser().post('/api/watch/answer', decision, bearer(token));
  expect((await answer()).status).toBe(204);
  expect((await answer()).status).toBe(404);
  await vi.waitFor(async () => {
    const { pending, replies } = (await read(token)).json;
    expect(pending).toEqual([]);
    expect(replies[0]).toMatchObject({ id, assistant: 'Nora', text: reply });
  }, 15_000);
});
