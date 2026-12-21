import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
const report = (who: ReturnType<Yana['browser']>, placeId: string, event: 'arrive' | 'leave', minutes = 0) =>
  who.post('/api/places/events', { eventId: randomUUID(), placeId, event, observedAt: minutesAgo(minutes) });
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
    // Hidden from the lists and the editor until the phone can report.
    const listed = (await owner.get(`/api/assistants/${assistant}/routines`)).json.routines;
    expect(listed.find((row: { id: string }) => row.id === id)).toBeUndefined();

    const late = await report(owner, home, 'leave', 11);
    expect(late.json).toEqual({ started: 0, late: 1, repeated: 0 });
    expect(await runs(id)).toMatchObject([{ status: 'skipped', late: true }]);
    expect(await reminders()).toEqual([]);

    expect((await report(owner, home, 'arrive')).json).toEqual({ started: 0, late: 0, repeated: 0 });
    const body = { eventId: randomUUID(), placeId: home, event: 'leave', observedAt: minutesAgo(1) };
    expect((await owner.post('/api/places/events', body)).json).toEqual({ started: 1, late: 0, repeated: 0 });
    expect((await owner.post('/api/places/events', body)).json).toEqual({ started: 0, late: 0, repeated: 1 });
    expect((await report(owner, home, 'leave')).json).toEqual({ started: 0, late: 0, repeated: 1 });
    expect(await reminders()).toEqual(['Buy milk']);
    expect((await runs(id))[0]).toMatchObject({ status: 'complete' });
    // Due when it started, not when the phone saw it a minute earlier: the reminder is not shown as late.
    expect(Date.parse((await runs(id))[0].dueAt)).toBeGreaterThan(Date.parse(body.observedAt) + 30_000);
    // Hidden from Activity too, until the phone can report.
    const space = (await owner.get('/api/me')).json.spaces[0].id;
    const activity = await owner.get(`/api/spaces/${space}/routine-runs?days=1`);
    expect(activity.json.runs ?? activity.json).not.toContainEqual(expect.objectContaining({ routineId: id }));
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
  });
});
