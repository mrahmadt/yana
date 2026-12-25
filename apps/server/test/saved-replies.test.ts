import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

let yana: Yana;
let owner: ReturnType<Yana['browser']>;
let other: ReturnType<Yana['browser']>;

beforeAll(async () => {
  yana = await startYana();
  owner = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
  const account = { name: 'Sam', email: 'sam@example.com', password: 'correct horse 1' };
  await owner.post('/api/auth/sign-up/email', account, { 'x-setup-token': token });
  await owner.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  const second = { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' };
  await owner.post('/api/people', second);
  other = yana.browser();
  await other.post('/api/auth/sign-in/email', { email: second.email, password: second.password });
});

afterAll(async () => yana?.close());

const space = async (name: string) => {
  const { json } = await owner.post('/api/spaces', { name, assistantName: 'Nora' });
  return { id: json.id, assistant: json.mainAssistantId, path: `/api/spaces/${json.id}/saved-replies` };
};

const sources = [{ title: 'Returns', url: 'https://example.com/returns' }];

// Already written replies: saving them should work even on a server without a model connection.
async function exchange(assistant: string, question: string, answer: string) {
  const chat = (await owner.get(`/api/assistants/${assistant}/chat`)).json.chatId;
  const { rows } = await yana.db.pool.query(
    `insert into messages (chat_id, role, text, sources) values
     ($1, 'user', $2, '[]'), ($1, 'assistant', $3, $4) returning id, role`,
    [chat, question, answer, JSON.stringify(sources)],
  );
  return { chat, questionId: rows[0].id, messageId: rows[1].id, attempt: 1 };
}

describe('saved replies', () => {
  it('never uses an unrelated question as a saved reminder title, even between a question and its reply', async () => {
    const work = await space('Errands');
    const chat = (await owner.get(`/api/assistants/${work.assistant}/chat`)).json.chatId;
    const { rows } = await yana.db.pool.query(
      `insert into messages (chat_id,role,text,routine) values
      ($1,'user','Personal medical question',null),($1,'assistant','Post the letter',$2),($1,'assistant','An answer',null) returning id`,
      [chat, { kind: 'reminder', dueAt: '2026-11-10T08:00Z', timeZone: 'UTC' }],
    );
    for (const row of rows.slice(1)) await owner.post(work.path, { messageId: row.id, attempt: 1 });
    expect((await owner.get(work.path)).json).toMatchObject([
      { title: 'Personal medical question' },
      { title: 'Post the letter' },
    ]);
  });

  it('saves the original text and links once, even on concurrent saves, and unsaves without losing the chat', async () => {
    const work = await space('Work');
    const text = 'Of course!\n\n## **Friday’s launch**\n\n1. Test **checkout**.\n2. Check refunds.';
    const reply = await exchange(work.assistant, 'What is left?', text);
    const save = () => owner.post(work.path, { ...reply, text: 'Not the answer', assistantName: 'Wrong' });
    const [first, retry] = await Promise.all([save(), save()]);
    expect(first.status).toBe(201);
    expect(retry.json.id).toBe(first.json.id);
    const mark = { id: first.json.id, assistantId: work.assistant, messageId: reply.messageId };
    expect((await owner.get(`${work.path}/marks`)).json).toEqual([mark]);
    const copy = (await owner.get(work.path)).json;
    expect(copy).toEqual([
      {
        ...mark,
        title: 'Friday’s launch',
        text,
        sources,
        assistantName: 'Nora',
        groupName: null,
        kite: expect.any(String),
        savedAt: expect.any(String),
      },
    ]);
    await owner.patch(`/api/assistants/${work.assistant}`, { name: 'New name' });
    await yana.db.pool.query("update messages set text = 'Continued', attempt = 2 where id = $1", [reply.messageId]);
    await owner.post(work.path, { messageId: reply.messageId, attempt: 2 });
    expect((await owner.get(work.path)).json).toEqual(copy);
    expect((await owner.request('DELETE', `${work.path}/${mark.id}`)).status).toBe(204);
    expect((await owner.get(`${work.path}/marks`)).json).toEqual([]);
    expect((await owner.get(`/api/assistants/${work.assistant}/chat`)).json.messages.at(-1).text).toBe('Continued');
    expect((await owner.post(work.path, { messageId: reply.messageId, attempt: 1 })).status).toBe(409);
    await owner.post(work.path, { messageId: reply.messageId, attempt: 2 });
    expect((await owner.get(work.path)).json[0]).toMatchObject({ text: 'Continued', assistantName: 'New name' });
  });

  it('keeps the assistant ID when names match, and the last copy after the assistant is deleted', async () => {
    const work = await space('Planning');
    const second = (
      await owner.post(`/api/spaces/${work.id}/assistants`, {
        name: 'Nora',
        kite: 'round-sky',
        personality: null,
        instructions: '',
        about: '',
      })
    ).json.id;
    const one = await exchange(work.assistant, 'What should I pack?', 'Take a jacket.');
    const two = await exchange(second, '', 'Sure!\n\nPack a hat. It will be hot.');
    await owner.post(work.path, one);
    const last = await owner.post(work.path, two);
    expect(last.status).toBe(201);
    expect((await owner.request('DELETE', `/api/assistants/${second}`)).status).toBe(204);
    const copies = (await owner.get(work.path)).json;
    expect(copies).toMatchObject([
      {
        title: 'Pack a hat.',
        text: 'Sure!\n\nPack a hat. It will be hot.',
        sources,
        assistantName: 'Nora',
        assistantId: second,
        messageId: null,
        kite: 'round-sky',
      },
      { title: 'What should I pack?', assistantName: 'Nora', assistantId: work.assistant, messageId: one.messageId },
    ]);
    expect((await owner.get(`${work.path}/marks`)).json).toContainEqual({ ...last.json, messageId: null });
    const remove = `${work.path}/${last.json.id}`;
    expect((await owner.request('DELETE', remove)).status).toBe(409);
    expect((await owner.get(work.path)).json).toEqual(copies);
    expect((await owner.request('DELETE', `${remove}?confirm=true`)).status).toBe(204);
    expect((await owner.get(work.path)).json).toEqual([copies[1]]);
  });

  it('keeps saved replies on chat reset and protects only the copies whose originals were removed', async () => {
    const work = await space('Travel');
    const old = await exchange(work.assistant, 'What should I pack?', 'Bring a **jacket**.');
    await yana.db.pool.query("update messages set created_at = now() - interval '25 hours' where chat_id = $1", [
      old.chat,
    ]);
    const recent = await exchange(work.assistant, 'When do we leave?', 'At noon.');
    const saved = await owner.post(work.path, old);
    const kept = await owner.post(work.path, recent);
    const reset = `/api/chats/${old.chat}/reset-messages`;
    const preview = await owner.get(reset);
    expect(preview.json).toMatchObject({ remove: 2, keep: 2 });
    expect((await owner.post(reset, { ...preview.json, confirm: true })).status).toBe(200);
    expect((await owner.get(work.path)).json).toMatchObject([
      { ...kept.json, text: 'At noon.' },
      { ...saved.json, messageId: null, text: 'Bring a **jacket**.', sources },
    ]);
    expect((await owner.request('DELETE', `${work.path}/${saved.json.id}`)).status).toBe(409);
    expect((await owner.request('DELETE', `${work.path}/${kept.json.id}`)).status).toBe(204);
    expect((await owner.get(`${work.path}/marks`)).json).toEqual([{ ...saved.json, messageId: null }]);
  });

  it('isolates both collections and writes by owner and space, and removes the copies with the space', async () => {
    const work = await space('Private');
    const home = await space('Personal');
    const reply = await exchange(work.assistant, 'Where?', 'The library.');
    const saved = await owner.post(work.path, reply);
    expect(saved.status).toBe(201);
    expect((await yana.browser().get(work.path)).status).toBe(401);
    expect((await other.get(work.path)).status).toBe(404);
    expect((await other.get(`${work.path}/marks`)).status).toBe(404);
    expect((await other.post(work.path, reply)).status).toBe(404);
    expect((await other.request('DELETE', `${work.path}/${saved.json.id}?confirm=true`)).status).toBe(404);
    expect((await owner.post(home.path, reply)).status).toBe(404);
    expect((await owner.get(home.path)).json).toEqual([]);
    expect((await owner.request('DELETE', `${home.path}/${saved.json.id}`)).status).toBe(404);
    expect((await owner.get(work.path)).json).toHaveLength(1);
    expect((await owner.request('DELETE', `/api/spaces/${work.id}`)).status).toBe(204);
    expect((await yana.db.pool.query('select id from saved_replies where space_id = $1', [work.id])).rows).toEqual([]);
  });

  it('only saves ended assistant replies with text', async () => {
    const work = await space('Chat');
    const reply = await exchange(work.assistant, 'Can I send a file?', '  ');
    expect((await owner.post(work.path, { messageId: reply.questionId, attempt: 1 })).status).toBe(404);
    expect((await owner.post(work.path, reply)).status).toBe(400);
    for (const status of ['streaming', 'failed', 'stopped']) {
      await yana.db.pool.query("update messages set status = $1, text = 'Part of an answer' where id = $2", [
        status,
        reply.messageId,
      ]);
      expect((await owner.post(work.path, reply)).status).toBe(status === 'stopped' ? 201 : 400);
    }
  });
});
