import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocationAsks } from '../src/places/location-asks';
import { RoutinesService } from '../src/routines/routines.service';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

let yana: Yana;
let owner: ReturnType<Yana['browser']>;
let other: ReturnType<Yana['browser']>;
let assistant: string;
let home: string;

beforeAll(async () => {
  yana = await startYana();
  owner = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
  await owner.post(
    '/api/auth/sign-up/email',
    { name: 'Sam', email: 'sam@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token },
  );
  await owner.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  await owner.post('/api/people', { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' });
  other = yana.browser();
  await other.post('/api/auth/sign-in/email', { email: 'mira@example.com', password: 'correct horse 2' });
  assistant = (await owner.post('/api/spaces', { name: 'Errands', assistantName: 'Nora' })).json.mainAssistantId;
  home = (await owner.post('/api/places', { name: 'Home', lat: 24.7, lng: 46.6 })).json.id;
});

afterAll(async () => yana?.close());

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
// Each person's phone, by the secret that the app got.
const phones = new Map<unknown, { authorization: string }>();
const phoneOf = async (who: ReturnType<Yana['browser']>) => {
  const known = phones.get(who);
  if (known) return known;
  const { secret } = (await who.put('/api/phone', { platform: 'ios', relayToken: null })).json;
  const phone = { authorization: `Bearer ${secret}` };
  phones.set(who, phone);
  return phone;
};
const send = async (who: ReturnType<Yana['browser']>, body: Record<string, unknown>) =>
  yana.browser().post('/api/phone/places/events', body, await phoneOf(who));
const report = (who: ReturnType<Yana['browser']>, placeId: string, event: 'arrive' | 'leave', minutes = 0) =>
  send(who, { eventId: randomUUID(), placeId, event, observedAt: minutesAgo(minutes) });
const routine = async (body: Record<string, unknown>) => {
  const created = await owner.post(`/api/assistants/${assistant}/place-routines`, body);
  expect(created.status).toBe(201);
  return created.json.id as string;
};
const runs = async (id: string) => (await owner.get(`/api/assistants/${assistant}/routines/${id}/runs`)).json;
const reminders = async () => {
  const chat = (await owner.get(`/api/assistants/${assistant}/chat`)).json;
  return chat.messages.filter((m: { routine?: unknown }) => m.routine).map((m: { text: string }) => m.text);
};

describe('arrive and leave routines', () => {
  it('reminds once on time, never twice for the same report or the phone wavering, and skips a late report', async () => {
    const id = await routine({ kind: 'reminder', message: 'Buy milk', placeId: home, event: 'leave' });
    // In a list of their own: they have no time.
    const listed = (await owner.get(`/api/assistants/${assistant}/routines`)).json;
    expect(listed.routines).toEqual([]);
    expect(listed.atPlaces).toMatchObject([{ id, place: { id: home, name: 'Home' }, event: 'leave', enabled: true }]);

    const late = await report(owner, home, 'leave', 11);
    expect(late.json).toEqual({ started: 0, late: 1, repeated: 0 });
    expect(await runs(id)).toMatchObject([{ status: 'skipped', late: true }]);
    expect(await reminders()).toEqual([]);

    expect((await report(owner, home, 'arrive')).json).toEqual({ started: 0, late: 0, repeated: 0 });
    const body = { eventId: randomUUID(), placeId: home, event: 'leave', observedAt: minutesAgo(1) };
    expect((await send(owner, body)).json).toEqual({ started: 1, late: 0, repeated: 0 });
    expect((await send(owner, body)).json).toEqual({ started: 0, late: 0, repeated: 1 });
    expect((await report(owner, home, 'leave')).json).toEqual({ started: 0, late: 0, repeated: 1 });
    expect(await reminders()).toEqual(['Buy milk']);
    expect((await runs(id))[0]).toMatchObject({ status: 'complete' });
    // Due when it started, not when the phone saw it a minute earlier: the reminder is not shown as late.
    expect(Date.parse((await runs(id))[0].dueAt)).toBeGreaterThan(Date.parse(body.observedAt) + 30_000);
    const space = (await owner.get('/api/me')).json.spaces[0].id;
    const activity = await owner.get(`/api/spaces/${space}/routine-runs?days=1`);
    expect(activity.json.runs).toContainEqual(expect.objectContaining({ routineId: id }));
    expect((await runs(id))[0].late).toBeUndefined();
  });

  it('refuses a report from the future, and starts nothing for another person’s place', async () => {
    expect((await report(owner, home, 'leave', -3)).status).toBe(400);
    expect((await report(other, home, 'leave', 0)).json).toEqual({ started: 0, late: 0, repeated: 0 });
    expect(
      (
        await other.post(`/api/assistants/${assistant}/place-routines`, {
          kind: 'reminder',
          message: 'x',
          placeId: home,
          event: 'arrive',
        })
      ).status,
    ).toBe(404);
  });

  it('listens only to the phone on which the person opened the app last', async () => {
    const old = await phoneOf(owner);
    expect((await yana.browser().get('/api/phone/places', old)).json).toMatchObject([{ id: home, name: 'Home' }]);
    const signed = yana.browser();
    await signed.post('/api/auth/sign-in/email', { email: 'sam@example.com', password: 'correct horse 1' });
    const newer = await phoneOf(signed);
    expect((await yana.browser().get('/api/phone/places', old)).json).toEqual([]);
    expect((await yana.browser().get('/api/phone/places', newer)).json).toHaveLength(1);
    const cafe = (await owner.post('/api/places', { name: 'Cafe', lat: 24.9, lng: 46.9 })).json.id;
    await routine({ kind: 'reminder', message: 'Buy beans', placeId: cafe, event: 'arrive' });
    expect((await report(owner, cafe, 'arrive')).json.started).toBe(0);
    expect((await report(signed, cafe, 'arrive')).json.started).toBe(1);
    phones.delete(owner);
  });

  it('ends a once routine after its start, waits while routines are paused, and starts work', async () => {
    const gym = (await owner.post('/api/places', { name: 'Gym', lat: 24.8, lng: 46.7 })).json.id;
    const once = await routine({ kind: 'reminder', message: 'Stretch', placeId: gym, event: 'arrive', once: true });
    const work = await routine({ kind: 'work', message: 'Summarize my day', placeId: gym, event: 'arrive' });
    await owner.put(`/api/assistants/${assistant}/routines/paused`, { paused: true });
    expect((await report(owner, gym, 'arrive', 0)).json.started).toBe(0);
    await owner.put(`/api/assistants/${assistant}/routines/paused`, { paused: false });
    expect((await report(owner, gym, 'arrive', 0)).json.started).toBe(2);
    expect(await runs(work)).toMatchObject([{ status: expect.stringMatching(/running|failed/) }]);
    const { rows } = await yana.db.pool.query('select enabled, done from routines where id = $1', [once]);
    expect(rows[0]).toEqual({ enabled: false, done: true });
  });

  it('pauses the routines of a deleted place and leaves them without a place', async () => {
    const work = (await owner.post('/api/places', { name: 'Work', lat: 24.6, lng: 46.5 })).json.id;
    const id = await routine({ kind: 'reminder', message: 'Call mum', placeId: work, event: 'leave' });
    expect((await owner.request('DELETE', `/api/places/${work}`)).status).toBe(204);
    const { rows } = await yana.db.pool.query(
      'select enabled, auto_paused, causes, place_id from routines where id = $1',
      [id],
    );
    expect(rows[0]).toEqual({ enabled: false, auto_paused: true, causes: ['place_deleted'], place_id: null });
    const path = `/api/assistants/${assistant}/place-routines/${id}`;
    expect((await owner.patch(path, { enabled: true })).status).toBe(400);
    const again = await owner.put(path, { kind: 'reminder', message: 'Call dad', placeId: home, event: 'arrive' });
    expect(again.json).toMatchObject({
      message: 'Call dad',
      place: { name: 'Home' },
      enabled: true,
      autoPaused: false,
    });
    expect((await owner.patch(path, { enabled: false })).json.enabled).toBe(false);
    expect((await owner.request('DELETE', `/api/assistants/${assistant}/routines/${id}`)).status).toBe(204);
  });

  it('are written from the chat: a reminder at once, a task after the person agrees', async () => {
    const service = yana.app.get(RoutinesService);
    const { rows } = await yana.db.pool.query(
      `select a.user_id, c.id as chat_id from assistants a join chats c on c.assistant_id = a.id where a.id = $1`,
      [assistant],
    );
    const { rows: replies } = await yana.db.pool.query(
      `insert into messages (id, chat_id, role, status, text)
       values (gen_random_uuid(), $1, 'assistant', 'complete', 'ok') returning id`,
      [rows[0].chat_id],
    );
    let step = 0;
    const chat = (command: Record<string, unknown>) =>
      service.fromChat(
        {
          userId: rows[0].user_id,
          assistantId: assistant,
          groupId: null,
          replyId: replies[0].id,
          workflowId: 'w',
          sentAt: new Date(),
          signal: new AbortController().signal,
          callId: 'c',
          step: ++step,
        },
        command as never,
      );
    const saved = await chat({
      action: 'save',
      message: 'Take the bins out',
      place: 'home',
      event: 'arrive',
      once: true,
    });
    expect(saved.summary).toBe('Reminder set · on arrival at “Home”, once');
    const id = (saved.output as { id: string }).id;
    expect((await chat({ action: 'save', id, event: 'leave' })).summary).toBe('Reminder set · on leaving “Home”, once');
    expect((await chat({ action: 'list' })).output).toMatchObject({
      reminders: expect.arrayContaining([
        expect.objectContaining({ id, message: 'Take the bins out', starts: 'on leaving “Home”, once', enabled: true }),
      ]),
    });
    expect((await chat({ action: 'pause', id })).summary).toBe('Paused reminder · on leaving “Home”, once');
    expect((await chat({ action: 'delete', id })).status).toBe('done');
    await expect(chat({ action: 'save', message: 'x', place: 'Moon', event: 'arrive' })).rejects.toThrow(
      'No saved place',
    );
    const timed = await chat({ action: 'save', message: 'Call the bank', date: '2099-01-01', time: '09:00' });
    await expect(
      chat({ action: 'save', id: (timed.output as { id: string }).id, place: 'home', event: 'arrive' }),
    ).rejects.toThrow('cannot move to a place');

    const { proposal } = await chat({ action: 'propose', message: 'Sum up my mail', place: 'Home', event: 'arrive' });
    expect(proposal?.after).toMatchObject({ schedule: null, place: { name: 'Home', event: 'arrive', once: false } });
    await yana.db.pool.query('update messages set tools = $1 where id = $2', [
      JSON.stringify([{ id: 'c', name: 'routine', status: 'done', summary: '', proposal }]),
      replies[0].id,
    ]);
    const card = `/api/assistants/${assistant}/routines/proposals/${replies[0].id}/${proposal?.id}`;
    expect((await owner.post(card, { decision: 'save' })).status).toBe(204);
    const { atPlaces } = (await owner.get(`/api/assistants/${assistant}/routines`)).json;
    expect(atPlaces).toContainEqual(
      expect.objectContaining({ kind: 'work', message: 'Sum up my mail', event: 'arrive' }),
    );
  });

  it('asks the person on their phone where they are, for one question at a time', async () => {
    const asks = yana.app.get(LocationAsks);
    const { rows } = await yana.db.pool.query('select user_id from assistants where id = $1', [assistant]);
    const userId = rows[0].user_id;
    const signal = new AbortController().signal;
    const first = asks.ask(userId, { id: assistant, name: 'Nora' }, signal);
    const second = asks.ask(userId, { id: assistant, name: 'Nora' }, signal);
    expect(await first).toBe('no-answer');
    const { ask } = (await owner.get('/api/places/ask')).json;
    expect(ask).toEqual({ id: expect.any(String), name: 'Nora' });
    expect((await other.get('/api/places/ask')).json).toEqual({ ask: null });
    const here = { lat: 24.7, lng: 46.6, accuracyM: 12 };
    expect((await other.post(`/api/places/ask/${ask.id}`, { location: here })).status).toBe(404);
    expect((await owner.post(`/api/places/ask/${ask.id}`, { location: here })).status).toBe(204);
    expect(await second).toEqual(here);
    expect((await owner.get('/api/places/ask')).json).toEqual({ ask: null });
  });
});
