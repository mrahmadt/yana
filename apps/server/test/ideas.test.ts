import { IDEAS_DEFAULTS, type IdeasPage } from '@app/contracts';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { aiConnections, assistants, ideaRounds, ideas, spaces } from '../src/db/schema';
import { SettingsStore } from '../src/settings/settings-store';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const DAY_MS = 24 * 60 * 60 * 1000;
let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let mira: ReturnType<Yana['browser']>;
// Mira's two spaces, and the admin's one.
const space = { home: '', work: '', admins: '' };
const assistant = { home: '', work: '', admins: '' };
let miraId = '';
let adminId = '';
let connectionId = '';

// The settings of Mira's Home space for its ideas.
let SET = '';
const page = async (browser: ReturnType<Yana['browser']>, spaceId: string) =>
  (await browser.get(`/api/spaces/${spaceId}/ideas`)).json as IdeasPage;
const fresh = async (browser: ReturnType<Yana['browser']>, spaceId: string) =>
  ((await browser.get(`/api/spaces/${spaceId}/ideas/fresh`)).json as { count: number }).count;
const titles = async (browser: ReturnType<Yana['browser']>, spaceId: string) =>
  (await page(browser, spaceId)).ideas.map((idea) => idea.title);

// An idea as a round would save it.
async function idea(where: keyof typeof space, title: string, values: Partial<typeof ideas.$inferInsert> = {}) {
  const [row] = await yana.db.db
    .insert(ideas)
    .values({
      userId: where === 'admins' ? adminId : miraId,
      spaceId: space[where],
      assistantId: assistant[where],
      picture: 'home',
      title,
      text: 'The lease needs notice by 1 March. Nora can draft it.',
      linked: { start: 4, end: 9, link: { kind: 'file', fileId: '11111111-1111-4111-8111-111111111111' } },
      action: 'Draft the notice',
      message: 'Draft the notice and show it to me first.',
      ...values,
    })
    .returning();
  return row?.id ?? '';
}

beforeAll(async () => {
  yana = await startYana();
  admin = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Sam', email: 'sam@example.com', password: 'correct horse 1' },
    { 'x-setup-token': new URL(link ?? '').searchParams.get('token') ?? '' },
  );
  await admin.post('/api/people', { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' });
  mira = yana.browser();
  await mira.post('/api/auth/sign-in/email', { email: 'mira@example.com', password: 'correct horse 2' });
  space.admins = (await admin.post('/api/spaces', { name: 'Admin', assistantName: 'Ada' })).json.id;
  space.home = (await mira.post('/api/spaces', { name: 'Home', assistantName: 'Nora' })).json.id;
  space.work = (await mira.post('/api/spaces', { name: 'Work', assistantName: 'Leo' })).json.id;
  SET = `/api/spaces/${space.home}/ideas/settings`;
  adminId = ((await admin.get('/api/me')).json as { user: { id: string } }).user.id;
  miraId = ((await mira.get('/api/me')).json as { user: { id: string } }).user.id;
  for (const key of ['home', 'work', 'admins'] as const) {
    const [row] = await yana.db.db
      .select({ id: assistants.id })
      .from(assistants)
      .where(eq(assistants.spaceId, space[key]));
    assistant[key] = row?.id ?? '';
  }
  const [connection] = await yana.db.db
    .insert(aiConnections)
    .values({
      provider: 'openai-compatible',
      label: 'Test',
      credential: 'none',
      models: [
        { id: 'test-model', name: 'Test', reasoningEffortLevels: ['low', 'high'] },
        { id: 'plain-model', name: 'Plain' },
      ],
    })
    .returning();
  connectionId = connection?.id ?? '';
}, 180_000);
afterAll(() => yana.close());
beforeEach(async () => {
  await yana.db.db.delete(ideas);
  await yana.db.db.delete(ideaRounds);
  await yana.db.db.update(spaces).set({ ideas: null });
  await yana.db.db.update(aiConnections).set({ disabledModels: [] });
  await yana.app
    .get(SettingsStore)
    .update({ ideas: null, aiDefaults: { assistantModel: { connectionId, model: 'test-model' } } });
});

it('shows a person the ideas of one space, the newest round first and each round in its order', async () => {
  const old = new Date(Date.now() - 3 * DAY_MS);
  await idea('home', 'Older, first', { createdAt: old, rank: 0, state: 'seen' });
  // The ideas of one round are saved together, at one time.
  const round = new Date();
  await idea('home', 'Newer, second', { createdAt: round, rank: 1 });
  await idea('home', 'Newer, first', { createdAt: round, rank: 0 });
  await idea('work', 'In the other space');
  await idea('admins', 'Of another person');

  const home = await page(mira, space.home);
  expect(home.state).toBe('ready');
  expect(home.ideas.map(({ title, fresh }) => [title, fresh])).toEqual([
    ['Newer, first', true],
    ['Newer, second', true],
    ['Older, first', false],
  ]);
  expect(home.ideas[0]).toMatchObject({
    assistantId: assistant.home,
    picture: 'home',
    action: 'Draft the notice',
    message: 'Draft the notice and show it to me first.',
    linked: { start: 4, end: 9, link: { kind: 'file' } },
  });
  expect(await titles(mira, space.work)).toEqual(['In the other space']);
  expect(await fresh(mira, space.home)).toBe(2);
  expect(await fresh(mira, space.work)).toBe(1);
});

it('keeps another person out of a space and its ideas', async () => {
  const id = await idea('home', 'Mira’s');
  expect((await admin.get(`/api/spaces/${space.home}/ideas`)).status).toBe(404);
  expect((await admin.get(`/api/spaces/${space.home}/ideas/fresh`)).status).toBe(404);
  expect((await admin.post(`/api/spaces/${space.home}/ideas/seen`, { ids: [id] })).status).toBe(404);
  expect((await admin.post(`/api/spaces/${space.home}/ideas/${id}/refuse`)).status).toBe(404);
  // Nor through a space of their own.
  expect((await admin.post(`/api/spaces/${space.admins}/ideas/${id}/refuse`)).status).toBe(404);
  await admin.post(`/api/spaces/${space.admins}/ideas/seen`, { ids: [id] });
  expect(await fresh(mira, space.home)).toBe(1);
  expect((await yana.browser().get(`/api/spaces/${space.home}/ideas`)).status).toBe(401);
});

it('leaves out an idea that ended or is older than two weeks, and shows five at most', async () => {
  await idea('home', 'Done', { state: 'done' });
  await idea('home', 'Refused', { state: 'refused' });
  await idea('home', 'Gone', { state: 'gone' });
  const old = await idea('home', 'Too old', { createdAt: new Date(Date.now() - 15 * DAY_MS) });
  await idea('home', 'Thirteen days', { createdAt: new Date(Date.now() - 13 * DAY_MS) });
  expect(await titles(mira, space.home)).toEqual(['Thirteen days']);
  expect(await fresh(mira, space.home)).toBe(1);
  // An old page in another tab cannot act on an idea that left.
  expect((await mira.post(`/api/spaces/${space.home}/ideas/${old}/refuse`)).status).toBe(404);
  await mira.post(`/api/spaces/${space.home}/ideas/seen`, { ids: [old] });
  expect((await yana.db.db.select().from(ideas).where(eq(ideas.id, old)))[0]?.state).toBe('new');
  const round = new Date();
  for (let rank = 5; rank >= 0; rank -= 1) await idea('home', `New ${rank}`, { createdAt: round, rank });
  expect(await titles(mira, space.home)).toEqual(['New 0', 'New 1', 'New 2', 'New 3', 'New 4']);
  // The number counts only the five on the page: the sixth waits unseen behind them.
  const second = (await page(mira, space.home)).ideas[1]?.id;
  await mira.post(`/api/spaces/${space.home}/ideas/seen`, { ids: [second] });
  expect(await fresh(mira, space.home)).toBe(4);
});

it('counts an idea as seen once the person opened the page, in that space only', async () => {
  const first = await idea('home', 'First');
  await idea('home', 'Second');
  const other = await idea('work', 'Other space');
  expect((await mira.post(`/api/spaces/${space.home}/ideas/seen`, { ids: [first, other] })).status).toBe(204);
  expect(await fresh(mira, space.home)).toBe(1);
  expect(await fresh(mira, space.work)).toBe(1);
  expect((await page(mira, space.home)).ideas.map(({ title, fresh: isNew }) => [title, isNew])).toEqual(
    expect.arrayContaining([
      ['First', false],
      ['Second', true],
    ]),
  );
  const [round] = await yana.db.db
    .select()
    .from(ideaRounds)
    .where(and(eq(ideaRounds.userId, miraId), eq(ideaRounds.spaceId, space.home)));
  expect(round?.openedAt).toBeInstanceOf(Date);
  expect(round?.ranAt).toBeNull();
});

it('notes that the page was opened without any idea, and again later', async () => {
  expect((await mira.post(`/api/spaces/${space.work}/ideas/seen`, { ids: [] })).status).toBe(204);
  const opened = async () =>
    (await yana.db.db.select().from(ideaRounds).where(eq(ideaRounds.spaceId, space.work)))[0]?.openedAt?.getTime() ?? 0;
  const before = await opened();
  expect(before).toBeGreaterThan(0);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await mira.post(`/api/spaces/${space.work}/ideas/seen`, { ids: [] });
  expect(await opened()).toBeGreaterThan(before);
  expect((await mira.post(`/api/spaces/${space.work}/ideas/seen`, { ids: ['no'] })).status).toBe(400);
});

it('removes an idea for good with Not for me, once', async () => {
  const id = await idea('home', 'Not for me');
  await idea('home', 'Stays');
  expect((await mira.post(`/api/spaces/${space.home}/ideas/${id}/refuse`)).status).toBe(204);
  expect(await titles(mira, space.home)).toEqual(['Stays']);
  const [row] = await yana.db.db.select().from(ideas).where(eq(ideas.id, id));
  expect(row).toMatchObject({ state: 'refused', title: 'Not for me' });
  expect(row?.endedAt).toBeInstanceOf(Date);
  expect((await mira.post(`/api/spaces/${space.home}/ideas/${id}/refuse`)).status).toBe(404);
  // Not through the person's other space.
  const stays = (await page(mira, space.home)).ideas[0]?.id;
  expect((await mira.post(`/api/spaces/${space.work}/ideas/${stays}/refuse`)).status).toBe(404);
});

it('gives Yana’s settings for a space until the person changes them, and keeps theirs for that space', async () => {
  // What the page shows beside the settings: the space's assistants, their plugins, and the last round.
  const beside = {
    allowed: true,
    plugins: [],
    assistants: [{ id: assistant.home, name: 'Nora' }],
    webSearch: false,
    noTools: false,
    round: { running: false, since: null, at: null, outcome: null },
  };
  expect((await mira.get(SET)).json).toEqual({ ...IDEAS_DEFAULTS, ...beside });
  expect(IDEAS_DEFAULTS).toEqual({
    every: 'weekly',
    model: null,
    readingCalls: 15,
    range: 'twoWeeks',
    sourcesOff: [],
    pluginsOff: [],
    assistantsOff: [],
  });
  const plugin = '22222222-2222-4222-8222-222222222222';
  const chosen = {
    every: 'daily',
    model: { connectionId, model: 'test-model', effort: 'high' },
    readingCalls: 30,
    range: 'month',
    sourcesOff: ['files', 'files', 'plugins', 'web'],
    pluginsOff: [plugin],
    assistantsOff: [assistant.home, assistant.home],
  };
  expect((await mira.put(SET, chosen)).status).toBe(204);
  expect((await mira.get(SET)).json).toEqual({
    ...chosen,
    sourcesOff: ['files', 'plugins', 'web'],
    assistantsOff: [assistant.home],
    ...beside,
  });
  // The person's other space keeps Yana's own.
  expect((await mira.get(`/api/spaces/${space.work}/ideas/settings`)).json).toMatchObject(IDEAS_DEFAULTS);
  expect((await mira.put(SET, { ...chosen, every: 'hourly' })).status).toBe(400);
  expect((await mira.put(SET, { ...chosen, sourcesOff: ['vault'] })).status).toBe(400);
  expect((await mira.put(SET, { ...chosen, readingCalls: 0 })).status).toBe(400);
  expect((await mira.put(SET, { ...chosen, readingCalls: 51 })).status).toBe(400);
  expect((await mira.put(SET, { ...chosen, range: 'year' })).status).toBe(400);
  // Not another person's space, and nobody who is not signed in.
  expect((await mira.get(`/api/spaces/${space.admins}/ideas/settings`)).status).toBe(404);
  expect((await mira.put(`/api/spaces/${space.admins}/ideas/settings`, chosen)).status).toBe(404);
  expect((await yana.browser().get(SET)).status).toBe(401);
  // The last round, as the page tells it.
  await yana.db.db
    .insert(ideaRounds)
    .values({ userId: miraId, spaceId: space.home, ranAt: new Date(), outcome: 'failedAgain', noTools: true });
  expect((await mira.get(SET)).json).toMatchObject({ noTools: true, round: { running: false, outcome: 'failed' } });
  await yana.db.db.update(ideaRounds).set({ outcome: null });
  expect((await mira.get(SET)).json.round).toEqual({
    running: true,
    since: expect.any(String),
    at: null,
    outcome: null,
  });
  // A round that was started long ago and never ended is not being made any more.
  await yana.db.db.update(ideaRounds).set({ ranAt: new Date(Date.now() - 13 * 60_000) });
  expect((await mira.get(SET)).json.round.running).toBe(false);
});

it('takes only a model that a connection offers, with an effort that the model has', async () => {
  const gone = await mira.put(SET, { ...IDEAS_DEFAULTS, model: { connectionId, model: 'gone-model' } });
  expect([gone.status, gone.json.message]).toEqual([400, 'Choose an available model']);
  for (const model of [
    { connectionId, model: 'test-model', effort: 'max' },
    { connectionId, model: 'plain-model', effort: 'high' },
  ]) {
    const answer = await mira.put(SET, { ...IDEAS_DEFAULTS, model });
    expect([answer.status, answer.json.message]).toEqual([400, 'This model does not offer that reasoning effort']);
  }
  expect((await mira.get(SET)).json.model).toBeNull();
  const plain = { ...IDEAS_DEFAULTS, model: { connectionId, model: 'plain-model' } };
  expect((await mira.put(SET, plain)).status).toBe(204);
});

it('pauses when the chosen model is gone, without moving to another, and still lets the person change the rest', async () => {
  await idea('home', 'Made before');
  const chosen = { ...IDEAS_DEFAULTS, model: { connectionId, model: 'plain-model' } };
  await mira.put(SET, chosen);
  expect((await page(mira, space.home)).state).toBe('ready');
  // The server's own model still works.
  await yana.db.db.update(aiConnections).set({ disabledModels: ['plain-model'] });
  expect(await page(mira, space.home)).toMatchObject({ state: 'modelGone', ideas: [{ title: 'Made before' }] });
  // The choice that is gone may stay while something else changes.
  expect((await mira.put(SET, { ...chosen, sourcesOff: ['routines'] })).status).toBe(204);
  expect((await mira.put(SET, { ...chosen, every: 'off' })).status).toBe(204);
  expect((await page(mira, space.home)).state).toBe('off');
  await mira.put(SET, { ...chosen, every: 'weekly', model: null });
  expect((await page(mira, space.home)).state).toBe('ready');
  // But it cannot be chosen again.
  expect((await mira.put(SET, chosen)).status).toBe(400);
});

it('takes off the page of the space, for good, the ideas of what the person turns off there', async () => {
  const file = { sources: [{ kind: 'file' as const, id: '11111111-1111-4111-8111-111111111111' }] };
  const mail = '33333333-3333-4333-8333-333333333333';
  await idea('home', 'From a file', file);
  await idea('work', 'From a file, other space', file);
  await idea('home', 'From a chat and a file', {
    sources: [
      { kind: 'message', id: 'm' },
      { kind: 'file', id: 'f' },
    ],
  });
  await idea('home', 'From something else');
  await idea('home', 'About the space', { sources: [{ kind: 'spaceAbout', id: 'about' }] });
  await idea('home', 'From a mail', { sources: [{ kind: 'plugin', id: mail }] });
  await idea('home', 'From another plugin', {
    sources: [{ kind: 'plugin', id: '44444444-4444-4444-8444-444444444444' }],
  });
  await idea('admins', 'Of another person');
  const ended = async () =>
    (await yana.db.db.select({ title: ideas.title }).from(ideas).where(eq(ideas.state, 'gone')))
      .map((row) => row.title)
      .sort();
  // A source, in this space only.
  await mira.put(SET, { ...IDEAS_DEFAULTS, sourcesOff: ['files', 'aboutYou'] });
  expect(await ended()).toEqual(['About the space', 'From a chat and a file', 'From a file']);
  // One plugin.
  await mira.put(SET, { ...IDEAS_DEFAULTS, sourcesOff: ['files', 'aboutYou'], pluginsOff: [mail] });
  expect(await ended()).toEqual(['About the space', 'From a chat and a file', 'From a file', 'From a mail']);
  expect(await titles(admin, space.admins)).toEqual(['Of another person']);
  // Turned on again, what left stays away.
  expect((await mira.put(SET, IDEAS_DEFAULTS)).status).toBe(204);
  expect(await ended()).toEqual(['About the space', 'From a chat and a file', 'From a file', 'From a mail']);
  expect(await titles(mira, space.home)).toEqual(['From something else']);
  // An assistant that is left out: its ideas leave.
  await mira.put(SET, { ...IDEAS_DEFAULTS, assistantsOff: [assistant.home] });
  expect(await titles(mira, space.home)).toEqual([]);
  // The person's other space keeps its own.
  const [other] = await yana.db.db.select().from(ideas).where(eq(ideas.title, 'From a file, other space'));
  expect(other?.state).toBe('new');
});

it('says when the last try to make ideas failed', async () => {
  await idea('home', 'Made before');
  await yana.db.db
    .insert(ideaRounds)
    .values({ userId: miraId, spaceId: space.home, ranAt: new Date(), outcome: 'failed' });
  expect(await page(mira, space.home)).toMatchObject({ state: 'failed', ideas: [{ title: 'Made before' }] });
  expect((await page(mira, space.work)).state).toBe('ready');
  await yana.db.db.update(ideaRounds).set({ outcome: 'none' });
  expect((await page(mira, space.home)).state).toBe('ready');
});

it('shows no ideas and no number while the person turned ideas off', async () => {
  await idea('home', 'Waiting');
  await mira.put(SET, { ...IDEAS_DEFAULTS, every: 'off' });
  expect(await page(mira, space.home)).toEqual({ state: 'off', ideas: [] });
  expect(await fresh(mira, space.home)).toBe(0);
  await mira.put(SET, { ...IDEAS_DEFAULTS, every: 'threeDays' });
  expect(await titles(mira, space.home)).toEqual(['Waiting']);
});

it('lets only an admin turn ideas off for everyone', async () => {
  await idea('home', 'Waiting');
  expect((await mira.get('/api/settings/ideas')).status).toBe(403);
  expect((await mira.put('/api/settings/ideas', { off: true })).status).toBe(403);
  expect((await admin.get('/api/settings/ideas')).json).toEqual({ off: false });
  expect((await admin.put('/api/settings/ideas', { off: true })).status).toBe(204);
  expect((await admin.get('/api/settings/ideas')).json).toEqual({ off: true });
  expect(await page(mira, space.home)).toEqual({ state: 'notAllowed', ideas: [] });
  // The side menu hides the page.
  expect((await mira.get('/api/me')).json.ideas).toBe(false);
  expect(await fresh(mira, space.home)).toBe(0);
  expect((await mira.get(SET)).json).toMatchObject({ allowed: false, every: 'weekly' });
  await admin.put('/api/settings/ideas', { off: false });
  expect((await page(mira, space.home)).state).toBe('ready');
  expect((await mira.get('/api/me')).json.ideas).toBe(true);
  expect((await admin.put('/api/settings/ideas', { off: 'yes' })).status).toBe(400);
});

it('says that no AI is connected, and still shows the ideas made before', async () => {
  await idea('home', 'Made before');
  await yana.app.get(SettingsStore).update({ aiDefaults: {} });
  expect(await page(mira, space.home)).toMatchObject({ state: 'noAi', ideas: [{ title: 'Made before' }] });
  // The person's own model is enough.
  await mira.put(SET, { ...IDEAS_DEFAULTS, model: { connectionId, model: 'plain-model' } });
  expect((await page(mira, space.home)).state).toBe('ready');
  await mira.put(SET, IDEAS_DEFAULTS);
  // The server's model is still named, but its connection no longer offers it.
  await yana.app.get(SettingsStore).update({ aiDefaults: { assistantModel: { connectionId, model: 'test-model' } } });
  await yana.db.db.update(aiConnections).set({ disabledModels: ['test-model'] });
  expect((await page(mira, space.home)).state).toBe('noAi');
});

it('takes an idea off the page with its assistant, and keeps a refused one', async () => {
  const created = await mira.post(`/api/spaces/${space.home}/assistants`, {
    name: 'Maya',
    personality: 'calm',
    kite: null,
    instructions: '',
    about: '',
  });
  const maya = created.json.id as string;
  await idea('home', 'Maya’s, waiting', { assistantId: maya });
  const refused = await idea('home', 'Maya’s, refused', { assistantId: maya });
  await idea('home', 'Nora’s');
  await mira.post(`/api/spaces/${space.home}/ideas/${refused}/refuse`);
  expect((await mira.request('DELETE', `/api/assistants/${maya}`)).status).toBe(204);
  expect(await titles(mira, space.home)).toEqual(['Nora’s']);
  expect(await fresh(mira, space.home)).toBe(1);
  const kept = await yana.db.db.select().from(ideas).where(eq(ideas.id, refused));
  expect(kept[0]).toMatchObject({ state: 'refused', assistantId: null, title: 'Maya’s, refused' });
});

it('takes the ideas away with their space', async () => {
  await idea('work', 'Of the work space');
  await mira.post(`/api/spaces/${space.work}/ideas/seen`, { ids: [] });
  expect((await mira.request('DELETE', `/api/spaces/${space.work}`)).status).toBeLessThan(300);
  expect(await yana.db.db.select().from(ideas).where(eq(ideas.spaceId, space.work))).toEqual([]);
  expect(await yana.db.db.select().from(ideaRounds).where(eq(ideaRounds.spaceId, space.work))).toEqual([]);
});
