import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ChatMessage, ReplyMark } from '@app/contracts';
import { desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatService } from '../src/chat/chat.service';
import { ChatEvents } from '../src/chat/events';
import { assistants, chats, ideas, messages, phones } from '../src/db/schema';
import { PhonesService } from '../src/phones/phones.service';
import { deliver } from '../src/routines/delivery';
import { ReminderSnooze } from '../src/routines/snooze';
import { createSetupLink } from '../src/setup/links';
import { UpdatesService } from '../src/updates/updates.service';
import { PUBLIC_URL, startYana, type Yana } from './harness';

// The phone app's own endpoints, and the pushes a person's phones get through Yana Cloud's relay.

type Push = {
  token: string;
  message: { kind: string; badge?: number; ids?: { message?: string; assistant?: string; space?: string } };
};

let yana: Yana;
let relay: Server;
let pushes: Push[] = [];
let answer = 202;
let owner: ReturnType<Yana['browser']>;
let other: ReturnType<Yana['browser']>;
let space: string;
let assistant: string;
let chat: { id: string; userId: string };

beforeAll(async () => {
  relay = createServer((request, response) => {
    let body = '';
    request.on('data', (part) => {
      body += part;
    });
    request.on('end', () => {
      pushes.push(JSON.parse(body));
      response.writeHead(answer).end('{}');
    });
  });
  await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
  yana = await startYana({ YANA_PUSH_URL: `http://127.0.0.1:${(relay.address() as AddressInfo).port}` });
  owner = yana.browser();
  const token = new URL((await createSetupLink(yana.db.db, PUBLIC_URL)) ?? '').searchParams.get('token') ?? '';
  await owner.post(
    '/api/auth/sign-up/email',
    { name: 'Sam', email: 'sam@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token },
  );
  await owner.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  await owner.post('/api/people', { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' });
  other = yana.browser();
  await other.post('/api/auth/sign-in/email', { email: 'mira@example.com', password: 'correct horse 2' });
  const made = (await owner.post('/api/spaces', { name: 'Errands', assistantName: 'Nora' })).json;
  space = made.id;
  assistant = made.mainAssistantId;
  const userId = (await owner.get('/api/me')).json.user.id;
  const [row] = await yana.db.db
    .insert(chats)
    .values({ userId, assistantId: assistant })
    .onConflictDoUpdate({ target: chats.assistantId, set: { userId } })
    .returning({ id: chats.id });
  chat = { id: row?.id ?? '', userId };
});

afterAll(async () => {
  relay.close();
  await yana.close();
});

beforeEach(async () => {
  pushes = [];
  answer = 202;
  await yana.db.db.delete(phones);
  await yana.db.db.delete(messages);
});

const register = async (browser: typeof owner, relayToken: string | null = 'sealed', platform = 'ios') => {
  const registered = await browser.put('/api/phone', { platform, relayToken });
  expect(registered.status).toBe(200);
  return { authorization: `Bearer ${registered.json.secret}` };
};

// A reply as the chat writes and tells it: being written, then as `end` says.
async function reply(end: { status: ReplyMark['status']; text?: string; tools?: unknown[] }) {
  const base = { chatId: chat.id, role: 'assistant' as const, attempt: 1 };
  const [row] = await yana.db.db
    .insert(messages)
    .values({ ...base, text: end.text ?? '', status: end.status, tools: end.tools ?? [] })
    .returning();
  if (!row) throw new Error('No message');
  const tell = (status: string, tools: unknown[]) =>
    yana.app.get(ChatEvents).publish(chat.userId, {
      type: 'message',
      chatId: chat.id,
      assistantId: assistant,
      message: {
        id: row.id,
        seq: row.seq,
        role: 'assistant',
        attempt: 1,
        text: end.text ?? '',
        status,
        tools,
      } as ChatMessage,
    });
  tell('streaming', []);
  tell(end.status, end.tools ?? []);
  return row;
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 5_000));
const news = () => pushes.filter((push) => push.message.kind !== 'badge');

describe('phones', () => {
  it("makes the iPhone's widgets ask again when what they show changed, and forgets widgets that are gone", async () => {
    const phone = await register(owner, null);
    const put = (relayToken: string | null) =>
      yana.app.inject({ method: 'PUT', url: '/api/phone/widgets', headers: phone, payload: { relayToken } });
    expect((await put('of the widgets')).statusCode).toBe(204);
    await reply({ status: 'complete', text: 'Your week is planned.' });
    await vi.waitFor(() => expect(pushes).toEqual([{ token: 'of the widgets', message: { kind: 'widgets' } }]), 15_000);
    // Nothing new to show.
    const again = () => yana.app.get(ChatEvents).publish(chat.userId, { type: 'groups' });
    again();
    await settled();
    expect(pushes).toHaveLength(1);
    answer = 410;
    await reply({ status: 'complete', text: 'And your month.' });
    await vi.waitFor(async () => {
      const [row] = await yana.db.db.select().from(phones);
      expect(pushes).toHaveLength(2);
      expect(row?.widgetsToken).toBeNull();
    }, 15_000);
  });

  it('tells a phone of a finished reply by its kind and ids only, and gives the words to that phone alone', async () => {
    const phone = await register(owner);
    const theirs = await register(other, 'theirs');
    const row = await reply({ status: 'complete', text: '**Your week** is planned.' });
    await vi.waitFor(() => expect(news()).toHaveLength(1), 15_000);
    expect(news()).toEqual([
      {
        token: 'sealed',
        message: { kind: 'replied', id: row.id, thread: chat.id, badge: 1, ids: { message: row.id, assistant } },
      },
    ]);
    expect((await yana.browser().get(`/api/phone/news/${row.id}`, phone)).json).toEqual({
      kind: 'replied',
      name: 'Nora',
      group: null,
      text: 'Your week is planned.',
      path: `/s/${space}/a/${assistant}`,
      answers: 'reply',
    });
    expect((await yana.browser().get(`/api/phone/news/${row.id}`, theirs)).status).toBe(404);
    // The assistant's picture: its kite, or the photo that the person gave it.
    const picture = `/api/phone/assistants/${assistant}/picture`;
    expect((await yana.browser().get(picture, theirs)).status).toBe(404);
    const drawn = () => yana.app.inject({ url: picture, headers: phone });
    expect((await drawn()).rawPayload.subarray(1, 4).toString()).toBe('PNG');
    await yana.db.db
      .update(assistants)
      .set({ photo: `data:image/webp;base64,${Buffer.from('photo').toString('base64')}` })
      .where(eq(assistants.id, assistant));
    const photo = await drawn();
    expect([photo.headers['content-type'], photo.body]).toEqual(['image/webp', 'photo']);
    expect((await yana.browser().get(`/api/phone/news/${row.id}`)).status).toBe(401);
  });

  it('stays quiet about a reply that was seen at once, and takes the number off the icon', async () => {
    await register(owner);
    await vi.waitFor(() => expect(pushes.at(-1)?.message).toEqual({ kind: 'badge', badge: 0 }), 15_000);
    const row = await reply({ status: 'complete', text: 'Hi' });
    await owner.post(`/api/chats/${chat.id}/read`, { messageId: row.id, attempt: 1 });
    await settled();
    expect(news()).toEqual([]);
    expect(pushes).toHaveLength(1);
  }, 40_000);

  it('tells when an assistant needs the person or could not finish, unless they turned it off', async () => {
    await register(owner);
    const waiting = await reply({ status: 'streaming', tools: [{ id: 'c1', status: 'waiting' }] });
    await vi.waitFor(() => expect(news().map((push) => push.message.kind)).toEqual(['needs_you']), 15_000);
    await yana.db.db.delete(messages).where(eq(messages.id, waiting.id));
    await owner.put('/api/me/notifications', { off: ['replied'] });
    await reply({ status: 'complete', text: 'Quiet' });
    await settled();
    await reply({ status: 'failed' });
    await vi.waitFor(
      () => expect(news().map((push) => push.message.kind)).toEqual(['needs_you', 'couldnt_finish']),
      15_000,
    );
    await owner.put('/api/me/notifications', { off: [] });
  }, 60_000);

  it('tells when a member of a group needs the person, with its name and the group’s', async () => {
    const phone = await register(owner);
    const second = await owner.post(`/api/spaces/${space}/assistants`, {
      name: 'Travel',
      personality: 'calm',
      kite: null,
      instructions: '',
      about: '',
    });
    const group = (
      await owner.post(`/api/spaces/${space}/groups`, { name: 'Trip', assistantIds: [assistant, second.json.id] })
    ).json;
    const [row] = await yana.db.db
      .insert(messages)
      .values({
        chatId: group.chatId,
        role: 'assistant',
        assistantId: second.json.id,
        status: 'streaming',
        tools: [{ id: 'c1', name: 'notes__add', offset: 0, status: 'waiting', summary: 'Waiting' }],
      })
      .returning();
    if (!row) throw new Error('No message');
    yana.app.get(ChatEvents).publish(chat.userId, {
      type: 'group-message',
      chatId: group.chatId,
      groupId: group.id,
      message: { ...row, tools: row.tools } as unknown as ChatMessage,
    });
    await vi.waitFor(() => expect(news().map((push) => push.message.kind)).toEqual(['needs_you']), 15_000);
    expect((await yana.browser().get(`/api/phone/news/${row.id}`, phone)).json).toMatchObject({
      kind: 'needs-you',
      name: 'Travel',
      group: 'Trip',
      path: `/s/${space}/g/${group.id}`,
    });
  });

  it('tells a reminder once, not when it is snoozed, and again when the snooze sends it', async () => {
    const phone = await register(owner);
    const saved = await owner.post(`/api/assistants/${assistant}/routines`, {
      message: 'Call **Mira**',
      date: '2099-03-07',
      time: '09:00',
    });
    expect(saved.status).toBe(201);
    const remind = () => owner.post(`/api/assistants/${assistant}/routines/${saved.json.id}/runs`);
    const newest = async () => {
      const [row] = await yana.db.db.select().from(messages).orderBy(desc(messages.seq)).limit(1);
      if (!row) throw new Error('No message');
      return row;
    };
    await remind();
    const reminder = await newest();
    await vi.waitFor(() => expect(news()).toHaveLength(1), 15_000);
    expect(news()[0]?.message).toMatchObject({ kind: 'reminder', id: reminder.id });
    expect((await yana.browser().get(`/api/phone/news/${reminder.id}`, phone)).json).toEqual({
      kind: 'reminder',
      name: 'Nora',
      group: null,
      text: 'Call Mira',
      path: `/s/${space}/a/${assistant}`,
      answers: 'snooze',
    });

    expect((await owner.post(`/api/chats/${chat.id}/messages/${reminder.id}/snooze`, { choice: '10m' })).status).toBe(
      200,
    );
    await settled();
    expect(news()).toHaveLength(1);
    await yana.db.db
      .update(messages)
      .set({ snoozeAt: new Date(Date.now() - 1_000) })
      .where(eq(messages.id, reminder.id));
    await yana.app.get(ReminderSnooze).sweep();
    const again = await newest();
    expect(again.id).not.toBe(reminder.id);
    await settled();
    expect(news().map((push) => push.message.ids?.message)).toEqual([reminder.id, again.id]);

    // Seen at once, as in a chat open on a computer: it still rings.
    await remind();
    const seen = await newest();
    await owner.post(`/api/chats/${chat.id}/read`, { messageId: seen.id, attempt: 1 });
    await vi.waitFor(() => expect(news().at(-1)?.message.ids?.message).toBe(seen.id), 15_000);
    expect((await yana.browser().get(`/api/phone/news/${seen.id}`, phone)).status).toBe(200);

    await owner.put('/api/me/notifications', { off: ['reminder'] });
    await remind();
    await settled();
    expect(news()).toHaveLength(3);
    await owner.put('/api/me/notifications', { off: [] });
  }, 60_000);

  it('tells a routine’s result until it is seen, and a failure only when it paused the routine', async () => {
    const phone = await register(owner);
    // As a finished run and a failed one do.
    const came = async (text: string, routine: Parameters<typeof deliver>[3]) => {
      const event = await yana.db.db.transaction((tx) =>
        deliver(tx, { userId: chat.userId, assistantId: assistant, groupId: null }, text, routine),
      );
      yana.app.get(ChatEvents).publish(chat.userId, event);
      return event.message.id;
    };
    const work = { kind: 'work', name: 'Prices', timeZone: 'UTC' } as const;
    const failure = {
      kind: 'failure',
      assistantId: assistant,
      routineId: assistant,
      name: 'Prices',
      timeZone: 'UTC',
      reason: 'interrupted',
    } as const;
    const result = await came('The price **dropped** to $449.', work);
    await vi.waitFor(() => expect(news()).toHaveLength(1), 15_000);
    expect(news()[0]?.message).toEqual({
      kind: 'result',
      id: result,
      thread: chat.id,
      badge: 1,
      ids: { message: result, assistant },
    });
    const words = () => yana.browser().get(`/api/phone/news/${result}`, phone);
    expect((await words()).json).toEqual({
      kind: 'result',
      name: 'Nora',
      group: null,
      text: 'The price dropped to $449.',
      path: `/s/${space}/a/${assistant}`,
      answers: 'reply',
    });
    await owner.post(`/api/chats/${chat.id}/read`, { messageId: result, attempt: 1 });
    expect((await words()).status).toBe(404);

    const seen = await came('Seen at once.', work);
    await owner.post(`/api/chats/${chat.id}/read`, { messageId: seen, attempt: 1 });
    await came('', { ...failure, paused: false });
    await settled();
    expect(news()).toHaveLength(1);
    const paused = await came('', { ...failure, paused: true });
    await vi.waitFor(() => expect(news()).toHaveLength(2), 15_000);
    expect(news()[1]?.message).toMatchObject({ kind: 'couldnt_finish', id: paused });

    // An account of a plugin that stopped working.
    const broken = await came('', { kind: 'account', pluginId: space, accountId: space, name: 'Mail', needs: 'key' });
    await vi.waitFor(() => expect(news()).toHaveLength(3), 15_000);
    expect(news()[2]?.message).toMatchObject({ kind: 'needs_you', id: broken });
    expect((await yana.browser().get(`/api/phone/news/${broken}`, phone)).json).not.toHaveProperty('answers');

    await owner.put('/api/me/notifications', { off: ['result'] });
    await came('Quiet.', work);
    await settled();
    expect(news()).toHaveLength(3);
    await owner.put('/api/me/notifications', { off: [] });
  }, 60_000);

  it('gives a widget the chats that wait, newest first, and only to their person', async () => {
    // The messages of the tests before were deleted without their chats.
    await yana.db.db.update(chats).set({ routineSeq: 0 });
    const phone = await register(owner);
    const theirs = await register(other, 'theirs');
    const glance = async (headers = phone) => (await yana.browser().get('/api/phone/glance', headers)).json;
    expect(await glance()).toEqual({ waiting: 0, chats: [] });
    expect((await yana.browser().get('/api/phone/glance')).status).toBe(401);

    const made = (await owner.post('/api/spaces', { name: 'School', assistantName: 'Tutor' })).json;
    const came = (assistantId: string, text: string, routine: Parameters<typeof deliver>[3]) =>
      yana.db.db.transaction((tx) => deliver(tx, { userId: chat.userId, assistantId, groupId: null }, text, routine));
    await reply({ status: 'complete', text: 'An **answer**.' });
    const quiz = await came(made.mainAssistantId, 'Your quiz is ready.', {
      kind: 'work',
      name: 'Quiz',
      timeZone: 'UTC',
    });
    const nora = { name: 'Nora', group: null, path: `/s/${space}/a/${assistant}`, assistantId: assistant };
    expect(await glance()).toEqual({
      waiting: 2,
      chats: [
        {
          kind: 'result',
          name: 'Tutor',
          group: null,
          text: 'Your quiz is ready.',
          path: `/s/${made.id}/a/${made.mainAssistantId}`,
          assistantId: made.mainAssistantId,
          at: quiz.message.createdAt,
        },
        { ...nora, kind: 'replied', text: 'An answer.', at: expect.any(String) },
      ],
    });
    // A failure that no notification tells: its chat is marked in Yana, so it is here too.
    await came(assistant, '', {
      kind: 'failure',
      assistantId: assistant,
      routineId: assistant,
      name: 'Prices',
      timeZone: 'UTC',
      reason: 'interrupted',
      paused: false,
    });
    expect((await glance()).chats[0]).toEqual({ ...nora, kind: 'couldnt-finish', text: '', at: expect.any(String) });

    // So is a login that expires soon; a notice that marks no chat does not take its place.
    await came(assistant, '', {
      kind: 'vault',
      spaceId: space,
      itemId: space,
      title: 'Passport',
      expires: '2099-01-01',
    });
    await yana.db.db.insert(messages).values({
      chatId: chat.id,
      role: 'assistant',
      routine: { kind: 'enabled', pluginId: space, name: 'Mail' } as never,
    });
    expect((await glance()).chats[0]).toEqual({ ...nora, kind: 'needs-you', text: '', at: expect.any(String) });

    await owner.post(`/api/chats/${quiz.chatId}/read`, { messageId: quiz.message.id, attempt: 1 });
    expect(await glance()).toMatchObject({ waiting: 1, chats: [{ name: 'Nora' }] });
    // A question that waits counts also after the chat was read.
    await yana.db.db.delete(messages);
    await yana.db.db.update(chats).set({ routineSeq: 0 }).where(eq(chats.id, chat.id));
    await reply({ status: 'streaming', tools: [{ id: 'c1', status: 'waiting' }] });
    expect(await glance()).toMatchObject({ waiting: 1, chats: [{ ...nora, kind: 'needs-you' }] });
    expect(await glance(theirs)).toEqual({ waiting: 0, chats: [] });
  });

  it('takes an answer to a routine’s result from its notification, in a private chat and in a group', async () => {
    const phone = await register(owner);
    const send = vi.spyOn(yana.app.get(ChatService), 'send').mockResolvedValue({} as never);
    const second = await owner.post(`/api/spaces/${space}/assistants`, {
      name: 'Prices',
      personality: 'calm',
      kite: null,
      instructions: '',
      about: '',
    });
    const group = (
      await owner.post(`/api/spaces/${space}/groups`, { name: 'Shopping', assistantIds: [assistant, second.json.id] })
    ).json;
    for (const groupId of [null, group.id]) {
      send.mockClear();
      const { message, chatId } = await yana.db.db.transaction((tx) =>
        // A report that is only a block of code has no words for the notification.
        deliver(tx, { userId: chat.userId, assistantId: second.json.id, groupId }, '```\n$449\n```', {
          kind: 'work',
          name: 'Prices',
          timeZone: 'UTC',
        }),
      );
      const asked = `/api/phone/news/${message.id}`;
      expect((await yana.browser().get(asked, phone)).json).toMatchObject({
        kind: 'result',
        name: 'Prices',
        group: groupId && 'Shopping',
        text: '',
        answers: 'reply',
      });
      expect((await yana.browser().post(`${asked}/reply`, { text: 'Buy it' }, phone)).status).toBe(204);
      expect(send).toHaveBeenCalledExactlyOnceWith(chat.userId, chatId, 'Buy it', [], undefined);
      expect((await yana.browser().get(asked, phone)).status).toBe(404);
    }
    send.mockRestore();
  });

  it('takes an answer to a reply from its notification, only from the person’s own phone', async () => {
    const phone = await register(owner);
    const others = await register(other, 'other');
    const send = vi.spyOn(yana.app.get(ChatService), 'send').mockResolvedValue({} as never);
    const [row] = await yana.db.db
      .insert(messages)
      .values({ chatId: chat.id, role: 'assistant', status: 'complete', text: 'Shall I book it?' })
      .returning();
    const id = row?.id ?? '';
    const answer = (headers: Record<string, string>, body: object, to = 'reply') =>
      yana.browser().post(`/api/phone/news/${id}/${to}`, body, headers);
    expect((await yana.browser().get(`/api/phone/news/${id}`, phone)).json.answers).toBe('reply');

    expect((await answer({}, { text: 'Yes' })).status).toBe(401);
    expect((await answer(others, { text: 'Yes' })).status).toBe(404);
    expect((await answer(phone, { text: ' ' })).status).toBe(400);
    expect((await answer(phone, { choice: '10m' }, 'snooze')).status).toBe(404);
    expect(send).not.toHaveBeenCalled();
    expect((await answer(phone, { text: 'Yes, please' })).status).toBe(204);
    expect(send).toHaveBeenCalledExactlyOnceWith(chat.userId, chat.id, 'Yes, please', [], undefined);
    // Answered is seen.
    expect((await yana.browser().get(`/api/phone/news/${id}`, phone)).status).toBe(404);
    send.mockRestore();
  });

  it('answers only the request that the notification showed', async () => {
    const phone = await register(owner);
    const answer = vi.spyOn(yana.app.get(ChatService), 'answerApproval').mockResolvedValue();
    const approval = { id: crypto.randomUUID(), action: 'send an email', detail: 'To Mira' };
    const call = { id: 'c1', name: 'mail__send', offset: 0, status: 'waiting', summary: 'Waiting', approval };
    const [row] = await yana.db.db
      .insert(messages)
      .values({ chatId: chat.id, role: 'assistant', status: 'streaming', tools: [call] })
      .returning();
    const path = `/api/phone/news/${row?.id}`;
    expect((await yana.browser().get(path, phone)).json).toMatchObject({
      kind: 'needs-you',
      text: 'Send an email\nTo Mira',
      answers: 'approval',
      approval: approval.id,
    });
    const say = (body: object) => yana.browser().post(`${path}/approval`, body, phone);
    expect((await say({ approval: crypto.randomUUID(), decision: 'allow' })).status).toBe(404);
    expect((await say({ approval: approval.id, decision: 'always' })).status).toBe(400);
    expect(answer).not.toHaveBeenCalled();
    expect((await say({ approval: approval.id, decision: 'allow' })).status).toBe(204);
    expect(answer).toHaveBeenCalledExactlyOnceWith(chat.userId, approval.id, 'allow');
    answer.mockRestore();
  });

  it('snoozes a reminder from its notification', async () => {
    const phone = await register(owner);
    const saved = await owner.post(`/api/assistants/${assistant}/routines`, {
      message: 'Call Mira',
      date: '2099-03-08',
      time: '09:00',
    });
    await owner.post(`/api/assistants/${assistant}/routines/${saved.json.id}/runs`);
    const newest = async () =>
      (await yana.db.db.select().from(messages).orderBy(desc(messages.seq)).limit(1))[0] ?? { id: '', snoozeAt: null };
    const { id } = await newest();
    const path = `/api/phone/news/${id}/snooze`;
    expect((await yana.browser().post(path, { choice: 'later' }, phone)).status).toBe(400);
    expect((await yana.browser().post(path, { choice: '1h' }, phone)).status).toBe(204);
    expect(((await newest()).snoozeAt?.getTime() ?? 0) - Date.now()).toBeGreaterThan(59 * 60_000);
  });

  it('tells the phones of admins of a new security notice, once, and only when it concerns this server', async () => {
    await register(owner);
    await register(other, 'theirs');
    const updates = yana.app.get(UpdatesService);
    const cloud = async (id: string, fixedIn: string) => {
      const notice = { id, fixedIn, message: { en: 'Update.', ar: 'حدّث.', es: 'Actualiza.' } };
      // GitHub gets the same answer, which is no list of releases.
      Object.assign(updates, { triedAt: 0, fetchImpl: async () => Response.json({ format: 1, notice }) });
      await updates.checkNow();
    };
    const id = crypto.randomUUID();
    yana.config.UPDATE_CHECK = 'on';
    try {
      await cloud(crypto.randomUUID(), '0.0.1');
      await cloud(id, '999.0.0');
      await cloud(id, '999.0.0');
      await settled();
    } finally {
      yana.config.UPDATE_CHECK = 'off';
    }
    expect(news()).toEqual([{ token: 'sealed', message: { kind: 'security_notice', id } }]);
  });

  it('tells of new ideas once for all of them, on phones whose app knows them, until they are seen or turned off', async () => {
    const put = (browser: typeof owner, relayToken: string, more = {}) =>
      browser.put('/api/phone', { platform: 'ios', relayToken, ...more });
    const headers = { authorization: `Bearer ${(await put(owner, 'sealed', { ideas: true })).json.secret}` };
    const theirs = { authorization: `Bearer ${(await put(other, 'theirs', { ideas: true })).json.secret}` };
    const signed = yana.browser();
    await signed.post('/api/auth/sign-in/email', { email: 'sam@example.com', password: 'correct horse 1' });
    await put(signed, 'older app');
    const idea = { userId: chat.userId, spaceId: space, assistantId: assistant, picture: 'home' as const };
    const words = { text: 'Nora can do it.', action: 'Do it', message: 'Do it.', sources: [] };
    const made = ['Plan the week', 'Send the notice'].map((title, rank) => ({ ...idea, ...words, title, rank }));
    await yana.db.db.insert(ideas).values(made);
    const service = yana.app.get(PhonesService);
    const told = [{ token: 'sealed', message: { kind: 'ideas', id: space, ids: { space } } }];

    service.tellIdeas(chat.userId, space);
    service.tellIdeas(chat.userId, space);
    await settled();
    expect(news()).toEqual(told);
    const path = `/api/phone/ideas/${space}`;
    expect((await yana.browser().get(path, headers)).json).toEqual({
      kind: 'ideas',
      name: 'Errands',
      text: 'Plan the week',
      path: `/s/${space}/ideas`,
      count: 2,
      form: 'other',
    });
    expect((await yana.browser().get(path, theirs)).status).toBe(404);

    await owner.put('/api/me/notifications', { off: ['ideas'] });
    service.tellIdeas(chat.userId, space);
    await settled();
    await owner.put('/api/me/notifications', { off: [] });
    await yana.db.db.update(ideas).set({ state: 'seen' });
    service.tellIdeas(chat.userId, space);
    await settled();
    expect(news()).toEqual(told);
    expect((await yana.browser().get(path, headers)).status).toBe(404);
  });

  it('forgets a phone that signs out, goes to another server or no longer has the app', async () => {
    const signed = yana.browser();
    await signed.post('/api/auth/sign-in/email', { email: 'sam@example.com', password: 'correct horse 1' });
    const first = await register(signed);
    // The app opened again: the same phone, with a new secret.
    const phone = await register(signed);
    expect(await yana.db.db.select().from(phones)).toHaveLength(1);
    const id = '00000000-0000-4000-8000-000000000000';
    expect((await yana.browser().get(`/api/phone/news/${id}`, first)).status).toBe(401);
    expect((await yana.browser().get(`/api/phone/news/${id}`, phone)).status).toBe(404);
    await signed.post('/api/auth/sign-out');
    expect((await yana.browser().get(`/api/phone/news/${id}`, phone)).status).toBe(401);

    const leaving = await register(owner);
    expect((await yana.browser().raw('DELETE', '/api/phone', undefined, leaving)).status).toBe(204);
    expect(await yana.db.db.select().from(phones)).toEqual([]);

    await register(owner);
    answer = 410;
    await reply({ status: 'complete', text: 'Hi' });
    await vi.waitFor(async () => expect(await yana.db.db.select().from(phones)).toEqual([]), 15_000);
    // The reply's push or the number on the icon came first and removed the phone; the other must not reach the next test.
    await settled();
  }, 40_000);
});

describe('a captured note', () => {
  const capture = (headers: Record<string, string>, body: object) =>
    yana.browser().post('/api/phone/capture', body, headers);
  // As when the assistant still writes: the message waits, and there is no new reply.
  const sending = () =>
    vi.spyOn(yana.app.get(ChatService), 'send').mockResolvedValue({ message: {}, reply: null } as never);

  it('goes to the main assistant of the first space, or to the assistant it names', async () => {
    const phone = await register(owner);
    const send = sending();
    await owner.post('/api/spaces', { name: 'Work', assistantName: 'Omar' });
    const lina = await owner.post(`/api/spaces/${space}/assistants`, {
      name: 'Lina',
      personality: 'calm',
      kite: null,
      instructions: '',
      about: '',
    });
    const first = await capture(phone, { text: ' Remember the passport ' });
    expect([first.status, first.json]).toEqual([200, { name: 'Nora' }]);
    expect(send).toHaveBeenLastCalledWith(chat.userId, chat.id, 'Remember the passport', [], undefined, {
      spokenAt: expect.any(Date),
    });

    // Its chat was never opened.
    const named = await capture(phone, { text: 'Check the price', assistantId: lina.json.id });
    expect([named.status, named.json]).toEqual([200, { name: 'Lina' }]);
    const [hers] = await yana.db.db.select().from(chats).where(eq(chats.assistantId, lina.json.id));
    expect(send).toHaveBeenLastCalledWith(chat.userId, hers?.id, 'Check the price', [], undefined, {
      spokenAt: expect.any(Date),
    });
    send.mockRestore();
  });

  it('is refused without words, without the phone’s secret and for another person’s assistant', async () => {
    const phone = await register(owner);
    const others = await register(other, 'other');
    const send = sending();
    expect((await capture(phone, { text: '   ' })).status).toBe(400);
    expect((await capture({}, { text: 'Hello' })).status).toBe(401);
    expect((await capture(others, { text: 'Hello', assistantId: assistant })).status).toBe(404);
    // Mira has no space yet.
    expect((await capture(others, { text: 'Hello' })).status).toBe(404);
    expect(send).not.toHaveBeenCalled();
    send.mockRestore();
  });

  it('goes to whom its button names, else to whom the person chose for all, while they are there', async () => {
    const phone = await register(owner);
    const send = sending();
    const work = (await owner.post('/api/spaces', { name: 'Office', assistantName: 'Dana' })).json;
    const made = (name: string) =>
      owner.post(`/api/spaces/${work.id}/assistants`, {
        name,
        personality: 'calm',
        kite: null,
        instructions: '',
        about: '',
      });
    const tariq = (await made('Tariq')).json.id;
    const to = async (body: object = {}) => (await capture(phone, { text: 'Hello', ...body })).json.name;
    const choose = (id: string | null) => owner.put('/api/phone/quick-notes', { to: id });
    expect(await to()).toBe('Nora');
    expect(await to({ spaceId: work.id })).toBe('Dana');
    expect((await choose(tariq)).json).toMatchObject({ to: tariq });
    expect(await to()).toBe('Tariq');
    expect(await to({ spaceId: work.id })).toBe('Dana');
    expect(await to({ assistantId: assistant })).toBe('Nora');
    const { json } = await yana.browser().get('/api/phone/targets', phone);
    expect(json.spaces[0]).toMatchObject({
      id: space,
      assistants: [{ name: 'Nora' }, ...json.spaces[0].assistants.slice(1)],
    });
    expect(json.spaces.at(-1)).toMatchObject({ name: 'Office', assistants: [{ name: 'Dana' }, { name: 'Tariq' }] });
    // Another person's.
    expect((await other.put('/api/phone/quick-notes', { to: tariq })).status).toBe(404);
    // Deleted: the button's falls back to the person's choice, and that to the first space's.
    await yana.db.db.delete(assistants).where(eq(assistants.id, tariq));
    expect(await to({ assistantId: tariq })).toBe('Nora');
    expect((await owner.get('/api/phone/quick-notes')).json.to).toBeNull();
    send.mockRestore();
  });

  it('that waited on the phone arrives once, with the time it was spoken', async () => {
    const phone = await register(owner);
    const note = crypto.randomUUID();
    const keep = async (_user: string, chatId: string, text: string, spoken?: { id?: string; spokenAt: Date }) => {
      await yana.db.db.insert(messages).values({ chatId, role: 'user', text, ...spoken });
      return { message: {}, reply: null } as never;
    };
    const send = vi
      .spyOn(yana.app.get(ChatService), 'send')
      .mockImplementation((user, chatId, text, _files, _reply, spoken) => keep(user, chatId, text, spoken));
    const at = '2026-12-01T08:00:00.000Z';
    for (const _ of [1, 2])
      expect(await capture(phone, { text: 'In an hour', id: note, at })).toMatchObject({
        status: 200,
        json: { name: 'Nora' },
      });
    const kept = await yana.db.db.select().from(messages).where(eq(messages.chatId, chat.id));
    expect(kept).toMatchObject([{ id: note, text: 'In an hour', spokenAt: new Date(at) }]);
    // A phone's clock that is ahead.
    await capture(phone, { text: 'Later', id: crypto.randomUUID(), at: '2099-01-01T00:00:00.000Z' });
    expect(send.mock.lastCall?.[5]?.spokenAt.getTime()).toBeLessThanOrEqual(Date.now());
    send.mockRestore();
  });

  it('is answered without a sound, unless the assistant needs the person or could not finish', async () => {
    const phone = await register(owner);
    const say = (spokenAt: Date | null) =>
      yana.db.db.insert(messages).values({ chatId: chat.id, role: 'user', text: 'Milk', spokenAt });
    const quiet = async (end: Parameters<typeof reply>[0]) => {
      const { id } = await reply(end);
      return (await yana.browser().get(`/api/phone/news/${id}`, phone)).json.quiet;
    };
    await say(new Date());
    expect(await quiet({ status: 'complete', text: 'Added.' })).toBe(true);
    expect(await quiet({ status: 'failed' })).toBeUndefined();
    expect(await quiet({ status: 'streaming', tools: [{ id: 'a', status: 'waiting' }] })).toBeUndefined();
    await yana.db.db.delete(messages);
    await say(new Date());
    await say(null);
    expect(await quiet({ status: 'complete', text: 'Done.' })).toBeUndefined();
  });
});

describe('places that changed elsewhere', () => {
  const place = (name: string) => owner.post('/api/places', { name, lat: 1, lng: 2, radiusM: 150, address: null });

  it('asks the person to open the app on the phone that watches their places, once for several changes', async () => {
    const old = await register(owner, 'old');
    await yana.browser().get('/api/phone/places', old);
    const second = yana.browser();
    await second.post('/api/auth/sign-in/email', { email: 'sam@example.com', password: 'correct horse 1' });
    const phone = await register(second, 'newest');
    await yana.browser().get('/api/phone/places', phone);
    await register(other, 'theirs');
    expect((await place('Pharmacy')).status).toBe(201);
    expect((await place('Gym')).status).toBe(201);
    await vi.waitFor(() => expect(news()).toHaveLength(1), 15_000);
    await settled();
    expect(news()).toEqual([{ token: 'newest', message: { kind: 'places_changed', id: expect.any(String) } }]);
  });

  it('stays quiet when the open app has read them, and for a phone that watches no places', async () => {
    const phone = await register(owner);
    await place('Library');
    await settled();
    expect(news()).toEqual([]);
    await yana.browser().get('/api/phone/places', phone);
    await place('Office');
    await yana.browser().get('/api/phone/places', phone);
    await settled();
    expect(news()).toEqual([]);
  });
});
