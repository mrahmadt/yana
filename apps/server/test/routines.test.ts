import { type ChatEvent, isUnread } from '@app/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ChatEvents } from '../src/chat/events';
import { RoutineScheduler } from '../src/routines/scheduler';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let owner: ReturnType<Yana['browser']>;
const account = { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' };
const draft = { message: '  Call\nNora  ', date: '2099-03-07', time: '09:00' };
const routes = (assistant: string) => `/api/assistants/${assistant}/routines`;

beforeAll(async () => {
  yana = await startYana();
  admin = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
  await admin.post('/api/auth/sign-up/email', { ...account, email: 'admin@example.com' }, { 'x-setup-token': token });
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  await admin.post('/api/people', account);
  owner = yana.browser();
  await owner.post('/api/auth/sign-in/email', { email: account.email, password: account.password });
});

afterAll(async () => yana?.close());

async function space(name: string) {
  const { json } = await owner.post('/api/spaces', { name, assistantName: 'Nora' });
  return { id: json.id, assistant: json.mainAssistantId, path: routes(json.mainAssistantId) };
}

describe('assistant routines', () => {
  it('lists in local time order, preserves paused edits and can resume and delete', async () => {
    const { path } = await space('Home');
    expect((await owner.get(path)).json).toEqual({ timeZone: 'Asia/Riyadh', routines: [] });
    const later = await owner.post(path, { ...draft, time: '17:30', name: 'Dentist' });
    expect(later.status).toBe(201);
    const early = (await owner.post(path, draft)).json;
    expect(early).toMatchObject({ ...draft, name: null, enabled: true });
    expect((await owner.get(path)).json.routines).toEqual([early, later.json]);
    const item = `${path}/${early.id}`;
    expect((await owner.patch(item, { enabled: false })).json.enabled).toBe(false);
    const edit = { ...draft, name: 'Post', time: '18:00', message: 'Pick up the parcel' };
    const updated = await owner.put(item, edit);
    expect(updated.json).toMatchObject({ ...edit, enabled: false });
    expect((await owner.get(path)).json.routines).toEqual([later.json, updated.json]);
    expect((await owner.patch(item, { enabled: true })).json.enabled).toBe(true);
    expect((await owner.request('DELETE', item)).status).toBe(204);
    expect((await owner.get(path)).json.routines).toEqual([later.json]);
  });

  it('uses the space, then account, then server zone without shifting the chosen minute', async () => {
    const { path, id } = await space('Travel');
    const saved = (await owner.post(path, draft)).json;
    expect((await owner.get(path)).json.timeZone).toBe('Asia/Riyadh');
    const profile = { name: account.name, photo: null, timeZone: 'America/New_York' };
    await owner.put('/api/me/profile', profile);
    expect((await owner.get(path)).json.timeZone).toBe('America/New_York');
    await owner.patch(`/api/spaces/${id}`, { name: 'Travel', photo: null, timeZone: 'Pacific/Auckland' });
    await owner.put('/api/me/profile', { ...profile, timeZone: null });
    expect((await owner.get(path)).json).toEqual({ timeZone: 'Pacific/Auckland', routines: [saved] });
    expect(saved.time).toBe('09:00');
  });

  it('requires a future time for new, rescheduled and resumed reminders', async () => {
    const { path } = await space('Past');
    // An hour ahead in UTC, but already past in the inherited Riyadh time zone.
    const utc = new Date(Date.now() + 3600000).toISOString();
    const past = { ...draft, date: utc.slice(0, 10), time: utc.slice(11, 16) };
    expect((await owner.post(path, past)).status).toBe(400);
    expect((await owner.post(path, { ...draft, message: '  ' })).status).toBe(400);
    const { id } = (await owner.post(path, draft)).json;
    const item = `${path}/${id}`;
    expect((await owner.put(item, past)).status).toBe(400);
    await owner.patch(item, { enabled: false });
    await yana.db.pool.query('update routines set date = $1, time = $2 where id = $3', [past.date, past.time, id]);
    expect((await owner.put(item, { ...past, message: 'Other words' })).status).toBe(200);
    expect((await owner.patch(item, { enabled: true })).status).toBe(400);
    expect((await owner.put(item, draft)).json.enabled).toBe(false);
    expect((await owner.patch(item, { enabled: true })).status).toBe(200);
  });

  it('limits all operations to the named assistant and owner, even for an admin', async () => {
    const { path, id } = await space('Private');
    const saved = (await owner.post(path, draft)).json;
    const second = (
      await owner.post(`/api/spaces/${id}/assistants`, {
        name: 'Nora',
        kite: null,
        personality: null,
        instructions: '',
        about: '',
      })
    ).json.id;
    expect((await yana.browser().get(path)).status).toBe(401);
    expect((await admin.get(path)).status).toBe(404);
    expect((await admin.post(path, draft)).status).toBe(404);
    expect((await owner.get(routes(second))).json.routines).toEqual([]);
    for (const [person, base] of [
      [admin, path],
      [owner, routes(second)],
    ] as const) {
      const item = `${base}/${saved.id}`;
      expect((await person.put(item, { ...draft, message: 'Wrong' })).status).toBe(404);
      expect((await person.patch(item, { enabled: false })).status).toBe(404);
      expect((await person.request('DELETE', item)).status).toBe(404);
    }
    expect((await owner.get(path)).json.routines).toEqual([saved]);
  });

  it('counts paused reminders and admits only one last slot, per assistant', async () => {
    const { path } = await space('Full');
    const first = (await owner.post(path, draft)).json;
    const item = `${path}/${first.id}`;
    await owner.patch(item, { enabled: false });
    for (let i = 1; i < 49; i++) expect((await owner.post(path, { ...draft, message: `Item ${i}` })).status).toBe(201);
    const last = await Promise.all([owner.post(path, draft), owner.post(path, draft)]);
    expect(last.map((r) => r.status).sort()).toEqual([201, 400]);
    expect((await owner.get(path)).json.routines).toHaveLength(50);
    expect((await owner.put(item, { ...draft, message: 'Changed' })).status).toBe(200);
    await owner.request('DELETE', item);
    expect((await owner.post(path, draft)).status).toBe(201);
  });

  it('fires once, preserves the due instant and history on rearming and checks the owner', async () => {
    const { path, id } = await space('Scheduled');
    const saved = (await owner.post(path, draft)).json;
    const item = `${path}/${saved.id}`;
    expect((await owner.get(`${item}/runs`)).json).toEqual([]);
    const {
      rows: [due],
    } = await yana.db.pool.query(
      `update routines set date = '2020-01-01', time = '02:00' where id = $1 returning occurrence_id`,
      [saved.id],
    );
    const scheduler = yana.app.get(RoutineScheduler);
    await scheduler.check();
    await scheduler.fire(due.occurrence_id);
    const history = (await owner.get(`${item}/runs`)).json;
    expect(history).toMatchObject([
      { id: due.occurrence_id, dueAt: '2019-12-31T23:00:00.000Z', timeZone: 'Asia/Riyadh' },
    ]);
    expect((await owner.get(path)).json.routines[0]).toMatchObject({ enabled: false, done: true });
    expect((await admin.get(`${item}/runs`)).status).toBe(404);
    const other = await space('Other');
    expect((await owner.get(`${other.path}/${saved.id}/runs`)).status).toBe(404);
    const again = await owner.put(item, draft);
    expect(again.json).toMatchObject({ enabled: true, done: false });
    await owner.patch(`/api/spaces/${id}`, { name: 'Scheduled', photo: null, timeZone: 'UTC' });
    expect((await owner.get(`${item}/runs`)).json).toEqual(history);
  });

  it('delivers exactly once to an unopened private chat without AI, marks it read and keeps it after deletion', async () => {
    const { path, assistant } = await space('Delivery');
    const details = async () => (await owner.get(`/api/assistants/${assistant}`)).json;
    expect((await details()).chatId).toBeNull();
    const saved = (await owner.post(path, draft)).json;
    const hub = yana.app.get(ChatEvents);
    const events: ChatEvent[] = [];
    const others: ChatEvent[] = [];
    const listen = async (person: typeof owner, seen: ChatEvent[]) =>
      hub.subscribe((await person.get('/api/me')).json.user.id, { next: (event) => seen.push(event), end: () => {} });
    const stop = await listen(owner, events);
    const stopAdmin = await listen(admin, others);
    const {
      rows: [due],
    } = await yana.db.pool.query("update routines set date='2020-01-04' where id=$1 returning occurrence_id", [
      saved.id,
    ]);
    const scheduler = yana.app.get(RoutineScheduler);
    await scheduler.check();
    await scheduler.fire(due.occurrence_id);
    stop();
    stopAdmin();
    const view = (await owner.get(`/api/assistants/${assistant}/chat`)).json;
    expect(view.messages).toMatchObject([
      {
        role: 'assistant',
        status: 'complete',
        text: draft.message,
        continuable: false,
        routine: { kind: 'reminder', dueAt: '2020-01-04T06:00:00.000Z', timeZone: 'Asia/Riyadh' },
      },
    ]);
    const [message] = view.messages;
    expect(events).toMatchObject([{ type: 'message', assistantId: assistant, message }]);
    expect(others).toEqual([]);
    const activity = await details();
    expect(activity.newest).toBeNull();
    expect(isUnread(activity.newest, activity.read, activity.routineSeq)).toBe(true);
    expect(
      (await owner.post(`/api/chats/${view.chatId}/read`, { messageId: message.id, attempt: 1 })).json,
    ).toMatchObject({ seq: 0, routineSeq: message.seq });
    const seen = await details();
    expect(isUnread(seen.newest, seen.read, seen.routineSeq)).toBe(false);
    expect((await admin.get(`/api/assistants/${assistant}/chat`)).status).toBe(404);
    await owner.request('DELETE', `${path}/${saved.id}`);
    expect((await owner.get(`/api/assistants/${assistant}/chat`)).json.messages).toEqual([message]);
    expect((await owner.get(`/api/chats/${view.chatId}/reset-messages`)).json.remove).toBe(0);
  });

  it('keeps timers working when another space chooses a fixed offset', async () => {
    const here = await space('Local');
    const far = await space('Fixed offset');
    const one = (await owner.post(here.path, draft)).json;
    const two = (await owner.post(far.path, draft)).json;
    expect((await owner.patch(`/api/spaces/${far.id}`, { name: 'India', photo: null, timeZone: '+0530' })).status).toBe(
      200,
    );
    try {
      await yana.db.pool.query("update routines set date='2021-01-01' where id=any($1::uuid[])", [[one.id, two.id]]);
      await yana.app.get(RoutineScheduler).check();
      expect((await owner.get(`${here.path}/${one.id}/runs`)).json).toMatchObject([
        { dueAt: '2021-01-01T06:00:00.000Z' },
      ]);
      expect((await owner.get(`${far.path}/${two.id}/runs`)).json).toMatchObject([
        { dueAt: '2021-01-01T03:30:00.000Z' },
      ]);
      expect((await owner.get(far.path)).json.timeZone).toBe('+0530');
    } finally {
      await owner.patch(`/api/spaces/${far.id}`, { name: 'India', photo: null, timeZone: null });
    }
  });

  it('does not reactivate a completed time when the zone moves west', async () => {
    const { id, path } = await space('Flight');
    const saved = (await owner.post(path, draft)).json;
    const utc = new Date(Date.now() + 3600000).toISOString();
    await yana.db.pool.query('update routines set date=$1, time=$2 where id=$3', [
      utc.slice(0, 10),
      utc.slice(11, 16),
      saved.id,
    ]);
    await yana.app.get(RoutineScheduler).check();
    expect((await owner.get(path)).json.routines[0].done).toBe(true);
    await owner.patch(`/api/spaces/${id}`, { name: 'Flight', photo: null, timeZone: 'UTC' });
    expect((await owner.patch(`${path}/${saved.id}`, { enabled: true })).status).toBe(400);
    expect((await owner.get(path)).json.routines[0]).toMatchObject({ enabled: false, done: true });
  });

  it('can run another reminder while an earlier one is locked, and retries the locked one', async () => {
    const { path } = await space('Busy');
    const a = (await owner.post(path, draft)).json;
    const b = (await owner.post(path, draft)).json;
    const lock = await yana.db.pool.connect();
    const scheduler = yana.app.get(RoutineScheduler);
    try {
      // Keep the date visible to the scanner but hold the next write.
      await yana.db.pool.query("update routines set date='2021-01-01' where id=$1", [a.id]);
      await lock.query('begin');
      await lock.query('select 1 from routines where id=$1 for update', [a.id]);
      await yana.db.pool.query("update routines set date='2021-01-02' where id=$1", [b.id]);
      await Promise.race([scheduler.check(), new Promise((resolve) => setTimeout(resolve, 3000))]);
      expect((await owner.get(`${path}/${b.id}/runs`)).json).toHaveLength(1);
    } finally {
      await lock.query('rollback');
      lock.release();
      await scheduler.check();
    }
    expect((await owner.get(`${path}/${a.id}/runs`)).json).toHaveLength(1);
  });

  it('does not pass database error details to the workflow recorder', async () => {
    const { path } = await space('Failed write');
    const r = (await owner.post(path, draft)).json;
    const {
      rows: [due],
    } = await yana.db.pool.query("update routines set date='2020-12-03' where id=$1 returning occurrence_id", [r.id]);
    await yana.db.pool.query(
      "alter table routine_runs add constraint refuse_test_write check (due_at > '2021-01-01') not valid",
    );
    try {
      const error = await yana.app
        .get(RoutineScheduler)
        .fire(due.occurrence_id)
        .catch((e) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).not.toContain(due.occurrence_id);
      expect(error.message).not.toContain('insert into');
    } finally {
      await yana.db.pool.query('alter table routine_runs drop constraint refuse_test_write');
      await owner.request('DELETE', `${path}/${r.id}`);
    }
  });

  it('rechecks pauses, reschedules, deletion and zone changes before firing a selected occurrence', async () => {
    const { path, id } = await space('Recheck');
    const scheduler = yana.app.get(RoutineScheduler);
    const occurrence = async () => {
      const saved = (await owner.post(path, draft)).json;
      const {
        rows: [row],
      } = await yana.db.pool.query('select occurrence_id from routines where id=$1', [saved.id]);
      return { item: `${path}/${saved.id}`, occurrence: row.occurrence_id, id: saved.id };
    };
    for (const action of ['pause', 'move', 'delete']) {
      const r = await occurrence();
      if (action === 'pause') await owner.patch(r.item, { enabled: false });
      else if (action === 'move') await owner.put(r.item, { ...draft, time: '20:00' });
      else await owner.request('DELETE', r.item);
      await yana.db.pool.query("update routines set date='2020-03-01' where id=$1", [r.id]);
      await scheduler.fire(r.occurrence);
      expect((await yana.db.pool.query('select 1 from routine_runs where id=$1', [r.occurrence])).rowCount).toBe(0);
      await owner.request('DELETE', r.item);
    }
    const r = await occurrence();
    const zone = (timeZone: string) => owner.patch(`/api/spaces/${id}`, { name: 'Recheck', photo: null, timeZone });
    await zone('UTC');
    const utc = new Date(Date.now() + 3600000).toISOString();
    await yana.db.pool.query('update routines set date=$1, time=$2 where id=$3', [
      utc.slice(0, 10),
      utc.slice(11, 16),
      r.id,
    ]);
    await scheduler.fire(r.occurrence);
    expect((await owner.get(`${r.item}/runs`)).json).toEqual([]);
    await zone('Asia/Riyadh');
    await scheduler.check();
    expect((await owner.get(`${r.item}/runs`)).json).toHaveLength(1);
  });

  it('previews the same local dates it saves and keeps the original repeat when only the words change', async () => {
    const { path } = await space('Monthly');
    const pattern = { date: '2099-01-15', time: '09:00', repeat: { kind: 'monthly', day: 1 } };
    const expected = ['2099-02-01T06:00:00.000Z', '2099-03-01T06:00:00.000Z', '2099-04-01T06:00:00.000Z'];
    expect((await admin.post(`${path}/preview`, pattern)).status).toBe(404);
    expect((await owner.post(`${path}/preview`, pattern)).json).toEqual({ timeZone: 'Asia/Riyadh', next: expected });
    expect((await owner.get(path)).json.routines).toEqual([]);
    const saved = (await owner.post(path, { ...draft, ...pattern })).json;
    expect(saved).toMatchObject({
      date: '2099-02-01',
      start: { date: pattern.date, time: pattern.time },
      next: expected,
    });
    const item = `${path}/${saved.id}`;
    const changed = await owner.put(item, { ...pattern, message: 'Rent', version: saved.occurrenceId });
    expect(changed.json).toMatchObject({ message: 'Rent', repeat: pattern.repeat, next: expected });
    expect((await owner.put(item, { ...draft, repeat: null, version: saved.occurrenceId })).status).toBe(409);
    expect((await owner.put(item, { ...draft, repeat: null, version: changed.json.occurrenceId })).json).toMatchObject({
      repeat: null,
      time: '09:00',
    });
    expect((await owner.post(path, { ...draft, repeat: { kind: 'interval', every: 2, unit: 'minutes' } })).status).toBe(
      400,
    );
  });

  it('sends one repeat after an outage, advances exactly once and skips paused times on resume', async () => {
    const { path, assistant } = await space('Repeat');
    const repeat = { kind: 'interval', every: 10, unit: 'minutes' };
    const saved = (await owner.post(path, { ...draft, repeat })).json;
    const item = `${path}/${saved.id}`;
    const elapsed = async () => {
      const start = new Date(Date.now() + (180 - 21) * 60000).toISOString();
      const date = start.slice(0, 10),
        time = start.slice(11, 16);
      const {
        rows: [row],
      } = await yana.db.pool.query(
        `update routines set date=$1,time=$2,start=jsonb_build_object('date',$1::text,'time',$2::text) where id=$3 returning occurrence_id`,
        [date, time, saved.id],
      );
      return { date, time, occurrence: row.occurrence_id };
    };
    const due = await elapsed();
    const scheduler = yana.app.get(RoutineScheduler);
    await scheduler.fire(due.occurrence);
    await scheduler.fire(due.occurrence);
    const history = (await owner.get(`${item}/runs`)).json;
    expect(history).toMatchObject([{ missed: 2 }]);
    expect((await owner.get(`/api/assistants/${assistant}/chat`)).json.messages).toMatchObject([
      { text: draft.message, routine: { dueAt: history[0].dueAt } },
    ]);
    const [current] = (await owner.get(path)).json.routines;
    expect(current).toMatchObject({ enabled: true, done: false, repeat });
    expect(Date.parse(current.next[0]) - Date.parse(history[0].dueAt)).toBe(600000);
    const edit = await owner.put(item, {
      message: 'New words',
      date: due.date,
      time: due.time,
      repeat,
      version: due.occurrence,
    });
    expect(edit.json).toMatchObject({ message: 'New words', date: current.date, time: current.time });
    await owner.patch(item, { enabled: false });
    await elapsed();
    const resumed = await owner.patch(item, { enabled: true });
    expect(resumed.json).toMatchObject({ enabled: true, repeat });
    expect(Date.parse(resumed.json.next[0])).toBeGreaterThan(Date.now());
    await scheduler.check();
    expect((await owner.get(`${item}/runs`)).json).toEqual(history);
  });

  it('does not preview or resume a day already delivered when the space moves west', async () => {
    const { path, id } = await space('Time zones');
    const saved = (await owner.post(path, { ...draft, repeat: { kind: 'daily' } })).json;
    const justBefore = new Date(Date.now() + (180 - 5) * 60000).toISOString();
    const date = justBefore.slice(0, 10),
      time = justBefore.slice(11, 16);
    await yana.db.pool.query(
      `update routines set date=$1,time=$2,start=jsonb_build_object('date',$1::text,'time',$2::text) where id=$3`,
      [date, time, saved.id],
    );
    await yana.app.get(RoutineScheduler).check();
    const [after] = (await owner.get(path)).json.routines;
    expect(after.date).not.toBe(date);
    await owner.patch(`/api/spaces/${id}`, { name: 'Time zones', photo: null, timeZone: 'UTC' });
    expect((await owner.get(path)).json.routines[0].next[0]).toBe(`${after.date}T${time}:00.000Z`);
    const preview = await owner.post(`${path}/preview`, {
      date,
      time,
      repeat: after.repeat,
      version: after.occurrenceId,
    });
    expect(preview.json.next[0]).toBe(`${after.date}T${time}:00.000Z`);
    await owner.patch(`${path}/${saved.id}`, { enabled: false });
    const resumed = await owner.patch(`${path}/${saved.id}`, { enabled: true });
    expect(resumed.json.date).toBe(after.date);
  });

  it('never silently replaces an expired preview with a later first run', async () => {
    const { path } = await space('Preview');
    const input = { ...draft, repeat: { kind: 'daily' } };
    const expectedNext = '2020-01-01T06:00:00.000Z';
    expect((await owner.post(path, { ...input, expectedNext })).status).toBe(409);
    expect((await owner.get(path)).json.routines).toHaveLength(0);
    const created = await owner.post(path, { ...input, expectedNext: '2099-03-07T06:00:00.000Z' });
    expect(created.status).toBe(201);
    expect((await owner.put(`${path}/${created.json.id}`, { ...input, time: '09:30', expectedNext })).status).toBe(409);
    expect((await owner.get(path)).json.routines[0].time).toBe('09:00');
  });

  it('runs a paused reminder now in its own chat without spending AI or moving its schedule', async () => {
    const { path, assistant } = await space('Try a reminder');
    const saved = (await owner.post(path, { ...draft, repeat: { kind: 'weekdays' } })).json;
    const item = `${path}/${saved.id}`;
    const paused = (await owner.patch(item, { enabled: false })).json;
    expect((await admin.post(`${item}/runs`)).status).toBe(404);
    const run = await owner.post(`${item}/runs`);
    expect(run.status).toBe(201);
    expect((await owner.get(path)).json.routines).toEqual([paused]);
    expect((await owner.get(`${item}/runs`)).json).toMatchObject([
      { id: run.json.id, manual: true, status: 'complete' },
    ]);
    const chat = (await owner.get(`/api/assistants/${assistant}/chat`)).json;
    expect(chat.messages).toMatchObject([{ text: draft.message, routine: { kind: 'reminder' } }]);
    expect((await yana.db.pool.query('select id from ai_usage where assistant_id=$1', [assistant])).rowCount).toBe(0);
  });

  it('previews, pauses and clears scheduled work without activating existing manual tasks', async () => {
    const { path } = await space('Scheduled');
    const work = { kind: 'work', message: 'Check the latest prices.' };
    const schedule = { date: draft.date, time: draft.time, repeat: { kind: 'daily' } };
    const { next } = (await owner.post(`${path}/preview`, schedule)).json;
    expect(next).toHaveLength(3);
    expect((await owner.post(path, { ...work, schedule: { ...schedule, expectedNext: next[1] } })).status).toBe(409);
    const saved = await owner.post(path, { ...work, schedule, onlyWhenNeeded: true });
    expect(saved.status).toBe(201);
    expect(saved.json.schedule).toMatchObject({ ...schedule, enabled: true, done: false, next });
    const item = `${path}/${saved.json.id}`;
    expect((await admin.patch(item, { enabled: false })).status).toBe(404);
    expect((await owner.patch(item, { enabled: false })).json.schedule.enabled).toBe(false);
    const edited = await owner.put(item, { ...work, name: 'Watch' });
    expect(edited.json).toMatchObject({ schedule: { enabled: false, next }, onlyWhenNeeded: true });
    expect((await owner.patch(item, { enabled: true })).json.schedule.enabled).toBe(true);
    const stale = await owner.put(item, {
      ...work,
      schedule: { ...schedule, time: '10:00', version: saved.json.schedule.occurrenceId },
    });
    expect(stale.status).toBe(409);
    expect((await owner.put(item, { ...work, schedule: null })).json.schedule).toBeNull();
    expect((await owner.patch(item, { enabled: true })).status).toBe(404);
    expect((await owner.put(item, { ...work, schedule })).json.schedule.enabled).toBe(true);
    expect((await owner.get(path)).json.routines[0].schedule.next).toEqual(next);
  });

  it('keeps manual work out of the timer, isolates it from admins and records a failed start without a model', async () => {
    const { path, assistant } = await space('Manual only');
    const work = { kind: 'work', name: 'Headlines', message: 'Check the news.' };
    expect((await owner.post(path, { ...work, message: '  ' })).status).toBe(400);
    expect((await owner.post(path, { ...work, repeat: { kind: 'daily' } })).status).toBe(400);
    const created = await owner.post(path, work);
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ ...work, running: null });
    const item = `${path}/${created.json.id}`;
    expect((await owner.patch(item, { enabled: true })).status).toBe(404);
    expect((await owner.put(item, draft)).status).toBe(404);
    expect((await owner.put(item, { ...work, name: 'News' })).json.name).toBe('News');
    await yana.app.get(RoutineScheduler).check();
    expect((await owner.get(`${item}/runs`)).json).toEqual([]);
    expect((await admin.get(path)).status).toBe(404);
    expect((await admin.put(item, work)).status).toBe(404);
    expect((await admin.post(`${item}/runs`)).status).toBe(404);
    expect((await admin.request('DELETE', item)).status).toBe(404);
    const run = await owner.post(`${item}/runs`);
    expect(run.status).toBe(201);
    await vi.waitFor(
      async () =>
        expect((await owner.get(`${item}/runs`)).json).toMatchObject([
          { id: run.json.id, status: 'failed', manual: true },
        ]),
      { timeout: 10000 },
    );
    expect((await owner.get(`/api/assistants/${assistant}/chat`)).json.messages).toMatchObject([
      { text: '', routine: { kind: 'failure', reason: 'model', paused: false } },
    ]);
    expect((await owner.get(path)).json.routines[0]).toMatchObject({
      running: null,
      lastStatus: 'failed',
      failures: 1,
      failure: 'model',
      autoPaused: false,
    });
    expect((await owner.request('DELETE', item)).status).toBe(204);
  });

  it('removes the right reminders with an assistant, space or account', async () => {
    const home = await space('Cleanup');
    const second = (
      await owner.post(`/api/spaces/${home.id}/assistants`, {
        name: 'Second',
        kite: null,
        personality: null,
        instructions: '',
        about: '',
      })
    ).json.id;
    const a = (await owner.post(routes(second), draft)).json;
    const b = (await owner.post(home.path, draft)).json;
    const kept = await space('Stays');
    const c = (await owner.post(kept.path, draft)).json;
    const remaining = async () =>
      (await yana.db.pool.query('select id from routines where id = any($1::uuid[])', [[a.id, b.id, c.id]])).rows.map(
        (r) => r.id,
      );
    await owner.request('DELETE', `/api/assistants/${second}`);
    expect((await remaining()).sort()).toEqual([b.id, c.id].sort());
    await owner.request('DELETE', `/api/spaces/${home.id}`);
    expect(await remaining()).toEqual([c.id]);
    const { user } = (await owner.get('/api/me')).json;
    await admin.request('DELETE', `/api/people/${user.id}`);
    expect(await remaining()).toEqual([]);
  });
});
