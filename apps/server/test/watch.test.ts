import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { resetPassword } from '../src/reset-password';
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

async function pair(account = login) {
  const phone = yana.browser();
  expect((await phone.post('/api/auth/sign-in/email', account)).status).toBe(200);
  const registered = await phone.put('/api/phone', ios);
  const issued = await phone.post(path);
  expect(issued.status).toBe(200);
  expect(issued.json.person).toBe(registered.json.person);
  const { token, link, removalKey, person } = issued.json;
  expect((await phone.post(`${path}/confirm`, { link })).status).toBe(204);
  return { phone, secret: registered.json.secret, token, link, removalKey, person };
}

async function idle(phone: typeof owner) {
  const { session } = (await phone.get('/api/auth/get-session')).json;
  await yana.db.pool.query("update session set expires_at = now() - interval '180 days' where id = $1", [session.id]);
}

async function rejected(token: string) {
  expect((await read(token)).status).toBe(401);
  for (const action of ['capture', 'run', 'answer'])
    expect((await yana.browser().post(`/api/watch/${action}`, {}, bearer(token))).status).toBe(401);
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

it('survives phone registration and disconnects without revoking another phone or the phone itself', async () => {
  const { phone, token, link } = await pair();
  const second = await pair();
  const { secret } = (await phone.put('/api/phone', ios)).json;
  expect((await second.phone.request('DELETE', `${path}/${link}`)).status).toBe(404);
  expect((await read(token)).status).toBe(200);
  expect((await phone.request('DELETE', `${path}/${link}`)).status).toBe(204);
  expect((await read(token)).status).toBe(401);
  expect((await phone.post(`${path}/confirm`, { link })).status).toBe(404);
  expect((await read(second.token)).status).toBe(200);
  expect((await yana.browser().get('/api/phone/targets', bearer(secret))).status).toBe(200);
});

it('expires abandoned handoffs and only accepts confirmation from the phone that paired', async () => {
  const { phone } = await pair();
  const second = await pair();
  const { link, token } = (await phone.post(path)).json;
  expect((await phone.get(path)).json.link).toBeNull();
  expect((await read(token)).status).toBe(200);
  // A 401 makes the Watch erase its credentials. This handoff is still in progress.
  for (const action of ['capture', 'run', 'answer'])
    expect((await yana.browser().post(`/api/watch/${action}`, {}, bearer(token))).status).toBe(403);
  expect((await second.phone.post(`${path}/confirm`, { link })).status).toBe(404);
  await yana.db.pool.query("update watch_grants set pending_until = now() - interval '1 second' where link = $1", [
    link,
  ]);
  await rejected(token);
  expect((await phone.post(`${path}/confirm`, { link })).status).toBe(404);
});

it('rejects replaced and signed-out access even after a late removal', async () => {
  const { phone } = await pair();
  const old = (await phone.post(path)).json;
  const current = (await phone.post(path)).json;
  expect((await phone.post(`${path}/confirm`, { link: current.link })).status).toBe(204);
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
    expect((await phone.post(`${path}/confirm`, { link })).status).toBe(403);
  } finally {
    await yana.db.pool.query('update server_settings set mfa_required = false');
  }
});

it.each(['/api/me', '/api/auth/get-session'])(
  'survives 180 idle days and cleanup via %s, ending at sign-out',
  async (route) => {
    const { phone, token, link } = await pair();
    await idle(phone);
    expect((await read(token)).status).toBe(200);
    const expired = await phone.get(route);
    if (route === '/api/me') expect(expired.status).toBe(401);
    else expect(expired.json).toBeNull();
    expect((await yana.db.pool.query('select session_id from watch_grants where link = $1', [link])).rows).toEqual([
      { session_id: null },
    ]);
    expect((await read(token)).status).toBe(200);
    expect((await phone.post('/api/auth/sign-in/email', login)).status).toBe(200);
    expect((await phone.put('/api/phone', { ...ios, watchLink: link })).status).toBe(200);
    expect((await phone.get(path)).json.link).toBe(link);
    expect((await read(token)).status).toBe(200);
    await phone.post('/api/auth/sign-out');
    await rejected(token);
  },
);

it('recovers management even if the browser dropped the cookie without calling get-session', async () => {
  const { phone, token, link } = await pair();
  await idle(phone);
  const fresh = yana.browser();
  await fresh.post('/api/auth/sign-in/email', login);
  await fresh.put('/api/phone', { ...ios, watchLink: link });
  expect((await fresh.get(path)).json.link).toBe(link);
  await phone.get('/api/auth/get-session');
  expect((await read(token)).status).toBe(200);
  await fresh.request('DELETE', `${path}/${link}`);
  await rejected(token);
});

it('lets the iPhone key only remove its specific link after session cleanup', async () => {
  const { token, removalKey, phone, link } = await pair();
  const second = await pair();
  await idle(phone);
  await phone.get('/api/auth/get-session');
  expect(removalKey).toEqual(expect.any(String));
  await rejected(removalKey);
  const guest = yana.browser();
  expect((await guest.get(path, bearer(removalKey))).status).toBe(401);
  expect((await guest.post(path, {}, bearer(removalKey))).status).toBe(401);
  const remove = (id: string, key: string) => guest.raw('DELETE', `${path}/${id}`, undefined, bearer(key));
  expect((await remove(link, token)).status).toBe(404);
  expect((await remove(second.link, removalKey)).status).toBe(404);
  expect((await read(token)).status).toBe(200);
  expect((await remove(link, removalKey)).status).toBe(204);
  expect((await remove(link, removalKey)).status).toBe(204);
  await rejected(token);
  expect((await read(second.token)).status).toBe(200);
});

it('revokes both active and detached watches on account-wide sign-out', async () => {
  const detached = await pair();
  await idle(detached.phone);
  await detached.phone.get('/api/auth/get-session');
  const next = await pair();
  expect((await owner.post('/api/auth/revoke-other-sessions')).status).toBe(200);
  await rejected(next.token);
  await rejected(detached.token);
});

it('revokes only the matching Watch when its phone leaves or its session is revoked', async () => {
  const first = await pair();
  const next = await pair();
  const { session } = (await first.phone.get('/api/auth/get-session')).json;
  expect((await owner.post('/api/auth/revoke-session', { token: session.token })).status).toBe(200);
  await rejected(first.token);
  expect((await read(next.token)).status).toBe(200);
  expect((await yana.browser().raw('DELETE', '/api/phone', undefined, bearer(next.secret))).status).toBe(204);
  await rejected(next.token);
});

it('keeps grants with their owner and applies the password change choice to every Watch', async () => {
  const other = await pair();
  const account = { email: 'password@example.com', password: randomUUID() };
  await owner.post('/api/people', { ...account, name: 'Dana' });
  const first = await pair(account);
  const second = await pair(account);
  await idle(first.phone);
  await first.phone.get('/api/auth/get-session');
  const stranger = yana.browser();
  await stranger.post('/api/auth/sign-in/email', login);
  await stranger.put('/api/phone', { ...ios, watchLink: first.link });
  expect((await stranger.get(path)).json.link).toBeNull();
  expect((await stranger.request('DELETE', `${path}/${first.link}`)).status).toBe(404);
  for (const revokeOtherSessions of [false, true]) {
    const newPassword = randomUUID();
    const changed = await second.phone.post('/api/auth/change-password', {
      currentPassword: account.password,
      newPassword,
      revokeOtherSessions,
    });
    expect(changed.status).toBe(200);
    account.password = newPassword;
    expect((await read(first.token)).status).toBe(revokeOtherSessions ? 401 : 200);
    expect((await read(second.token)).status).toBe(revokeOtherSessions ? 401 : 200);
    expect((await read(other.token)).status).toBe(200);
  }
});

it.each(['admin', 'cli', 'delete'])('ends detached access on account recovery or deletion: %s', async (action) => {
  const account = { email: `${action}@example.com`, password: randomUUID() };
  await owner.post('/api/people', { ...account, name: 'Dana' });
  const { token, phone, person } = await pair(account);
  await idle(phone);
  await phone.get('/api/auth/get-session');
  expect((await read(token)).status).toBe(200);
  if (action === 'cli') expect(await resetPassword(yana.db.db, account.email)).toBeTruthy();
  else if (action === 'admin')
    expect((await owner.post(`/api/people/${person}/password`, { password: randomUUID() })).status).toBe(204);
  else expect((await owner.request('DELETE', `/api/people/${person}`)).status).toBe(204);
  await rejected(token);
});

it('blocks a banned account even when no phone session remains', async () => {
  const { phone, token, person } = await pair();
  await idle(phone);
  await phone.get('/api/auth/get-session');
  await yana.db.pool.query('update "user" set banned = true where id = $1', [person]);
  try {
    await rejected(token);
  } finally {
    await yana.db.pool.query('update "user" set banned = false where id = $1', [person]);
  }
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
