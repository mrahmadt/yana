import { randomUUID } from 'node:crypto';
import { defaultKite, type WatchHome } from '@app/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { approvals, messages, routineRuns, routines } from '../src/db/schema';
import { PhonesService } from '../src/phones/phones.service';
import { deliver } from '../src/routines/delivery';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

let yana: Yana;
let owner: ReturnType<Yana['browser']>;
let userId: string;
let assistantId: string;
let chatId: string;
let mine: string;
let theirs: string;

async function pair(phone: typeof owner) {
  expect((await phone.put('/api/phone', { platform: 'ios', relayToken: null })).status).toBe(200);
  const grant = await phone.post('/api/phone/watch', {});
  expect(grant.status).toBe(200);
  expect((await phone.post('/api/phone/watch/confirm', { link: grant.json.link })).status).toBe(204);
  return grant.json.token as string;
}

beforeAll(async () => {
  yana = await startYana();
  owner = yana.browser();
  const token = new URL((await createSetupLink(yana.db.db, PUBLIC_URL)) ?? '').searchParams.get('token') ?? '';
  await owner.post(
    '/api/auth/sign-up/email',
    { name: 'Sam', email: 'sam@example.com', password: randomUUID() },
    { 'x-setup-token': token },
  );
  await owner.put('/api/setup/server', { name: 'Home', timeZone: 'UTC' });
  userId = (await owner.get('/api/me')).json.user.id;
  assistantId = (await owner.post('/api/spaces', { name: 'Home', assistantName: 'Nora' })).json.mainAssistantId;
  chatId = (await owner.get(`/api/assistants/${assistantId}/chat`)).json.chatId;
  const login = { email: 'mira@example.com', password: randomUUID() };
  await owner.post('/api/people', { name: 'Mira', ...login });
  const other = yana.browser();
  await other.post('/api/auth/sign-in/email', login);
  mine = await pair(owner);
  theirs = await pair(other);
});

afterAll(async () => yana?.close());
beforeEach(async () => {
  await yana.db.db.delete(messages);
});

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
async function read(token = mine): Promise<WatchHome> {
  const home = await yana.browser().get('/api/watch', bearer(token));
  expect(home.status).toBe(200);
  return home.json;
}
const answer = (body: object, token = mine) => yana.browser().post('/api/watch/answer', body, bearer(token));
const nora = () => ({ assistant: 'Nora', kite: defaultKite(assistantId) });

// Store both sides of a request as chat does: the card in the reply and the record that is answered once.
async function ask(run?: { runId: string; routineId: string }) {
  const id = randomUUID();
  const workflowId = run?.runId ?? `reply:${id}:1`;
  const approval = { id: randomUUID(), action: 'delete your saved place “Gym”' };
  const call = { id: 'c1', name: 'place_delete', offset: 0, status: 'waiting', summary: 'Waiting', approval };
  await yana.db.db.insert(messages).values({
    id,
    chatId,
    role: 'assistant',
    tools: [call],
    status: run ? 'complete' : 'streaming',
    workflowId: run ? null : workflowId,
    routine: run ? { kind: 'asks', ...run, name: 'Places', timeZone: 'UTC' } : null,
  });
  await yana.db.db.insert(approvals).values({
    ...approval,
    messageId: id,
    callId: call.id,
    tool: call.name,
    workflowId,
    seq: 0,
    attempt: 1,
    expiresAt: new Date(Date.now() + 60_000),
  });
  return { id, approval: approval.id, text: 'Delete your saved place “Gym”' };
}

it('shows the chosen kite even with a photo and keeps the phone recipient unchanged', async () => {
  const target = { assistantId, name: 'Nora' };
  expect((await read()).target).toEqual({ ...target, kite: defaultKite(assistantId) });
  expect((await read(theirs)).target).toBeNull();
  const request = await ask();
  const id = randomUUID();
  await yana.db.db.insert(messages).values({ id, chatId, role: 'assistant', text: 'Ready.' });
  const kite = defaultKite(assistantId) === 'delta-sky' ? 'sled-red' : 'delta-sky';
  const path = `/api/assistants/${assistantId}`;
  expect((await owner.patch(path, { kite, photo: 'data:image/webp;base64,cGhvdG8=' })).status).toBe(200);
  try {
    expect(await yana.app.get(PhonesService).captureTarget(userId)).toEqual(target);
    expect(await read()).toEqual({
      target: { ...target, kite },
      buttons: [],
      pending: [{ ...request, assistant: 'Nora', kite }],
      replies: [{ id, assistant: 'Nora', kite, text: 'Ready.', at: expect.any(String) }],
    });
  } finally {
    await owner.patch(path, { kite: null, photo: null });
  }
});

it.each(['allow', 'deny'])('accepts %s once from the owner for exactly what the Watch showed', async (decision) => {
  const request = await ask();
  expect((await read()).pending).toEqual([{ ...request, ...nora() }]);
  expect((await read(theirs)).pending).toEqual([]);
  const body = { ...request, decision };
  expect((await answer(body, theirs)).status).toBe(404);
  expect((await answer({ ...body, decision: 'always' })).status).toBe(400);
  expect((await answer({ ...body, id: randomUUID() })).status).toBe(404);
  expect((await answer({ ...body, approval: randomUUID() })).status).toBe(404);
  expect((await answer({ ...body, text: 'Delete your saved place “Work”' })).status).toBe(404);
  expect((await answer(body)).status).toBe(204);
  expect((await read()).pending).toEqual([]);
  expect((await answer(body)).status).toBe(404);
  const [record] = await yana.db.db.select().from(approvals).where(eq(approvals.id, request.approval));
  expect(record).toMatchObject({ state: decision === 'allow' ? 'allowed' : 'denied', how: 'person', always: false });
});

it('rechecks changed and expired requests even when the saved chat card still says waiting', async () => {
  const request = await ask();
  expect((await read()).pending[0]?.approval).toBe(request.approval);
  const which = eq(approvals.id, request.approval);
  await yana.db.db.update(approvals).set({ detail: 'Different details' }).where(which);
  expect((await read()).pending).toEqual([{ id: request.id, ...nora(), text: null, approval: null }]);
  expect((await answer({ ...request, decision: 'allow' })).status).toBe(404);
  await yana.db.db
    .update(approvals)
    .set({ detail: null, expiresAt: new Date(0) })
    .where(which);
  expect((await read()).pending).toEqual([]);
  expect((await answer({ ...request, decision: 'deny' })).status).toBe(404);
});

it('shows a routine’s credential request only as a referral to the phone and drops it when stopped', async () => {
  const routineId = randomUUID();
  const runId = randomUUID();
  await yana.db.db.insert(routines).values({ id: routineId, userId, assistantId, kind: 'work', message: 'Check mail' });
  await yana.db.db
    .insert(routineRuns)
    .values({ id: runId, routineId, status: 'running', timeZone: 'UTC', dueAt: new Date() });
  const { id, approval } = await ask({ runId, routineId });
  const action = 'sign in to private.example';
  const call = {
    id: 'c1',
    name: 'browser_act',
    status: 'waiting',
    offset: 0,
    summary: action,
    approval: { id: approval, action, vaultUse: 'login', always: true },
  };
  await yana.db.db
    .update(messages)
    .set({ tools: [call] })
    .where(eq(messages.id, id));
  await yana.db.db
    .update(approvals)
    .set({ tool: call.name, action, vaultUse: 'login', vaultItemId: randomUUID() })
    .where(eq(approvals.id, approval));
  const home = await read();
  expect(home.pending).toEqual([{ id, ...nora(), approval: null, text: null }]);
  expect(home.replies).toEqual([]);
  expect((await answer({ id, approval, text: 'Sign in to private.example', decision: 'allow' })).status).toBe(404);
  await yana.db.db.update(routineRuns).set({ status: 'stopped' }).where(eq(routineRuns.id, runId));
  expect((await read()).pending).toEqual([]);
});

it('keeps long replies short and readable on the Watch', async () => {
  await yana.db.db
    .insert(messages)
    .values({ chatId, role: 'assistant', text: `**Here** is [your brief](https://example.com).\n${'X'.repeat(600)}` });
  const { replies } = await read();
  expect(replies[0]?.text).toMatch(/^Here is your brief\. X+…$/);
  expect(replies[0]?.text).toHaveLength(500);
});

it('returns finished replies, reports and reminders even after reading, excluding drafts and internal messages', async () => {
  const [reply] = await yana.db.db
    .insert(messages)
    .values({
      chatId,
      role: 'assistant',
      text: 'The parcel arrived.',
    })
    .returning();
  if (!reply) throw new Error('No reply');
  const writer = { userId, assistantId, groupId: null };
  const report = await yana.db.db.transaction((tx) =>
    deliver(tx, writer, 'The price dropped to $449.', { kind: 'work', name: 'Prices', timeZone: 'UTC' }),
  );
  const reminder = await yana.db.db.transaction((tx) =>
    deliver(tx, writer, 'Call Mira.', { kind: 'reminder', dueAt: new Date().toISOString(), timeZone: 'UTC' }),
  );
  for (const messageId of [reply.id, reminder.message.id])
    expect((await owner.post(`/api/chats/${chatId}/read`, { messageId, attempt: 1 })).status).toBe(200);
  await yana.db.db.insert(messages).values([
    { chatId, role: 'user', text: 'My message' },
    { chatId, role: 'assistant', status: 'streaming', text: 'Not ready' },
    { chatId, role: 'assistant', status: 'failed', text: 'Incomplete' },
    { chatId, role: 'assistant', text: 'Internal note', routine: { kind: 'review' } },
    { chatId, role: 'assistant', text: 'PIN: 1234' },
    { chatId, role: 'assistant', text: '' },
  ]);
  expect((await read()).replies).toEqual([
    { id: reminder.message.id, ...nora(), text: 'Call Mira.', at: reminder.message.createdAt },
    { id: report.message.id, ...nora(), text: 'The price dropped to $449.', at: report.message.createdAt },
    { id: reply.id, ...nora(), text: 'The parcel arrived.', at: reply.createdAt.toISOString() },
  ]);
  expect((await read(theirs)).replies).toEqual([]);
});
