import { randomUUID } from 'node:crypto';
import { defaultKite, type WatchChoice } from '@app/contracts';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { RoutineWork } from '../src/routines/work';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const settings = '/api/phone/watch';
const reminder = { message: 'Water the plants', date: '2099-01-01', time: '09:00' };
let yana: Yana;
let phone: ReturnType<Yana['browser']>;
let watch: { authorization: string };
let link: string;

async function routine(browser: typeof phone, assistantName: string, draft: object) {
  const space = await browser.post('/api/spaces', { name: assistantName, assistantName });
  const assistantId: string = space.json.mainAssistantId;
  const assistant = `/api/assistants/${assistantId}`;
  const path = `${assistant}/routines`;
  const result = await browser.post(path, draft);
  expect(result.status).toBe(201);
  const id: string = result.json.id;
  return { id, assistantId, item: `${path}/${id}`, path, chat: `${assistant}/chat` };
}

const save = (...buttons: WatchChoice[]) => phone.put(settings, { buttons });
const buttons = async () => (await yana.browser().get('/api/watch', watch)).json.buttons;
const run = (id: string, requestId = randomUUID(), confirmed = false) =>
  yana.browser().post('/api/watch/run', { id, requestId, confirmed }, watch);

beforeAll(async () => {
  yana = await startYana();
  phone = yana.browser();
  const token = new URL((await createSetupLink(yana.db.db, PUBLIC_URL)) ?? '').searchParams.get('token') ?? '';
  await phone.post(
    '/api/auth/sign-up/email',
    { name: 'Sam', email: 'sam@example.com', password: randomUUID() },
    { 'x-setup-token': token },
  );
  await phone.put('/api/setup/server', { name: 'Home', timeZone: 'UTC' });
  expect((await phone.put('/api/phone', { platform: 'ios', relayToken: null })).status).toBe(200);
  const grant = await phone.post(settings, {});
  expect(grant.status).toBe(200);
  link = grant.json.link;
  expect((await phone.post(`${settings}/confirm`, { link })).status).toBe(204);
  watch = { authorization: `Bearer ${grant.json.token}` };
});

afterAll(async () => yana?.close());

it('keeps the chosen order across assistants and rejects missing, duplicate and foreign buttons', async () => {
  const account = { email: 'mira@example.com', password: randomUUID() };
  await phone.post('/api/people', { name: 'Mira', ...account });
  const other = yana.browser();
  await other.post('/api/auth/sign-in/email', account);
  const foreign = await routine(other, 'Leo', reminder);
  const first = await routine(phone, 'Zoe', reminder);
  const second = await routine(phone, 'Ada', { kind: 'work', name: 'News', message: 'Read the headlines.' });
  const artwork = { kite: 'sled-red', photo: 'data:image/webp;base64,cGhvdG8=' };
  expect((await phone.patch(`/api/assistants/${second.assistantId}`, artwork)).status).toBe(200);
  const a = { id: first.id, confirm: true };
  const b = { id: second.id, confirm: false };
  const saved = await save(a, b);
  expect(saved.status).toBe(200);
  expect(saved.json).toMatchObject({ link, buttons: [a, b] });
  expect(saved.json.routines).toContainEqual({ id: second.id, assistant: 'Ada', name: 'News' });
  expect(saved.json.routines).not.toContainEqual(expect.objectContaining({ id: foreign.id }));
  expect(await buttons()).toEqual([
    { ...a, assistant: 'Zoe', name: 'Water the plants', kite: defaultKite(first.assistantId) },
    { ...b, assistant: 'Ada', name: 'News', kite: 'sled-red' },
  ]);
  expect((await save(b, a)).status).toBe(200);
  expect((await save(a, a)).status).toBe(400);
  for (const id of [randomUUID(), foreign.id]) {
    expect((await save(a, { id, confirm: false })).status).toBe(404);
    expect((await run(id)).status).toBe(404);
  }
  expect((await phone.get(settings)).json.buttons).toEqual([b, a]);
  expect(await buttons()).toMatchObject([b, a]);
  expect((await save()).json.buttons).toEqual([]);
  expect((await run(second.id)).status).toBe(404);
});

it('rechecks confirmation and delivers a single reminder for simultaneous and repeated requests', async () => {
  const { id, item, chat } = await routine(phone, 'Nora', reminder);
  const another = await routine(phone, 'Lina', reminder);
  const second = { id: another.id, confirm: false };
  await save({ id, confirm: false }, second);
  expect(await buttons()).toMatchObject([{ id, confirm: false }, second]);
  await save({ id, confirm: true }, second);
  const requestId = randomUUID();
  expect((await run(id, requestId)).status).toBe(409);
  expect((await phone.get(`${item}/runs`)).json).toEqual([]);
  const start = () => run(id, requestId, true);
  const [one, two] = await Promise.all([start(), start()]);
  expect(one).toEqual({ status: 200, json: { id: expect.any(String), status: 'complete' } });
  expect(two).toEqual(one);
  expect(await start()).toEqual(one);
  expect((await run(another.id, requestId)).status).toBe(409);
  expect((await phone.get(`${another.item}/runs`)).json).toEqual([]);
  expect((await phone.get(`${item}/runs`)).json).toMatchObject([{ id: one.json.id, manual: true }]);
  expect((await phone.get(chat)).json.messages).toMatchObject([
    { text: reminder.message, routine: { kind: 'reminder' } },
  ]);
  const next = await run(id, randomUUID(), true);
  expect(next.status).toBe(200);
  expect(next.json.id).not.toBe(one.json.id);
  await save(second);
  expect((await start()).status).toBe(404);
});

it('hides unavailable routines and refuses stale starts even with confirmation', async () => {
  const { id, item, path } = await routine(phone, 'Rana', reminder);
  const choice = { id, confirm: true };
  expect((await save(choice)).status).toBe(200);
  expect((await phone.put(`${path}/paused`, { paused: true })).status).toBe(200);
  expect((await run(id, randomUUID(), true)).status).toBe(404);
  const second = await routine(phone, 'Pat', reminder);
  const added = { id: second.id, confirm: false };
  expect((await save(added)).status).toBe(200);
  expect(await buttons()).toMatchObject([added]);
  expect((await phone.put(`${path}/paused`, { paused: false })).status).toBe(200);
  expect(await buttons()).toMatchObject([choice, added]);
  await save(choice);
  expect((await phone.patch(item, { enabled: false })).status).toBe(200);
  expect(await buttons()).toEqual([]);
  expect((await run(id, randomUUID(), true)).status).toBe(404);
  expect((await save(choice)).status).toBe(404);
  expect((await phone.get(`${item}/runs`)).json).toEqual([]);
  expect((await phone.request('DELETE', item)).status).toBe(204);
  expect((await phone.get(settings)).json.buttons).toEqual([]);
  expect((await run(id, randomUUID(), true)).status).toBe(404);
});

it('queues manual-only work once and returns the same run after its report arrives', async () => {
  const { id, item, chat } = await routine(phone, 'Dana', { kind: 'work', name: 'Brief', message: 'Plan my day.' });
  expect((await save({ id, confirm: false })).status).toBe(200);
  const work = vi.spyOn(yana.app.get(RoutineWork), 'perform').mockResolvedValue({
    text: 'Visit the library.',
    sources: [],
    tools: [],
    quiet: false,
    end: false,
    openWork: false,
  });
  try {
    const requestId = randomUUID();
    const started = await run(id, requestId);
    expect(started).toEqual({ status: 200, json: { id: expect.any(String), status: 'running' } });
    await vi.waitFor(async () => {
      expect((await phone.get(chat)).json.messages).toMatchObject([
        { text: 'Visit the library.', routine: { kind: 'work', routineId: id } },
      ]);
    }, 15_000);
    expect(await run(id, requestId)).toEqual({ status: 200, json: { id: started.json.id, status: 'complete' } });
    expect((await phone.get(`${item}/runs`)).json).toMatchObject([{ id: started.json.id, manual: true }]);
  } finally {
    work.mockRestore();
  }
});
