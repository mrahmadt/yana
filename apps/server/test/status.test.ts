import type { ServerStatusView } from '@app/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ComputerServiceError } from '../src/computers/client';
import { ComputersService } from '../src/computers/computers.service';
import { assistants, computers } from '../src/db/schema';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

const API = '/api/settings/status';
const GONE = '0f8e4a52-1b8c-4c55-9a7e-2f1d3c4b5a69';
let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let person: ReturnType<Yana['browser']>;
let scout: string;
let service: ComputersService;

beforeAll(async () => {
  yana = await startYana();
  service = yana.app.get(ComputersService);
  admin = yana.browser();
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Sam', email: 'sam@example.com', password: 'correct horse 1' },
    { 'x-setup-token': new URL(link ?? '').searchParams.get('token') ?? '' },
  );
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  await admin.post('/api/people', { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' });
  person = yana.browser();
  await person.post('/api/auth/sign-in/email', { email: 'mira@example.com', password: 'correct horse 2' });
  scout = (await person.post('/api/spaces', { name: 'Private plans', assistantName: 'Scout' })).json.mainAssistantId;
  await yana.db.db.update(assistants).set({ instructions: 'Secret instructions' }).where(eq(assistants.id, scout));
});
afterAll(() => yana.close());
beforeEach(() => vi.restoreAllMocks());

const use = { cpus: 1.5, memory: 100, cpuLimit: 2, memoryLimit: 200 };

it('is only for an admin', async () => {
  for (const path of [API, `${API}/storage`]) {
    expect((await person.get(path)).status).toBe(403);
    expect((await yana.browser().get(path)).status).toBe(401);
  }
});

it('gives the totals of the server also when it has no computers', async () => {
  const { json } = await admin.get(API);
  const view = json as ServerStatusView;
  expect(view).toMatchObject({ off: 'not-set-up', computers: [], parts: [] });
  expect(view.cpus.total).toBeGreaterThan(0);
  for (const each of [view.cpus, view.memory, view.storage]) {
    expect(each?.used).toBeGreaterThanOrEqual(0);
    expect(each?.used).toBeLessThanOrEqual(each?.total ?? 0);
  }
  expect((await admin.get(`${API}/storage`)).status).toBe(503);
});

it('names each computer and its person, and tells nothing else about it', async () => {
  vi.spyOn(service, 'usage').mockResolvedValue({
    computers: [
      { assistantId: scout, running: true, ...use },
      { assistantId: GONE, running: true, ...use },
    ],
    parts: [{ part: 'database', cpus: 0.1, memory: 50 }],
  });
  const answer = await admin.get(API);
  expect(answer.json).toMatchObject({ off: null, parts: [{ part: 'database', cpus: 0.1, memory: 50 }] });
  expect(answer.json.computers).toEqual([
    { assistantId: scout, name: 'Scout', person: 'Mira', kite: null, state: 'awake', ...use },
  ]);
  for (const secret of ['Private plans', 'Secret instructions', 'mira@example.com'])
    expect(JSON.stringify(answer.json)).not.toContain(secret);
});

it('says when a computer sleeps or has a problem', async () => {
  vi.spyOn(service, 'usage').mockResolvedValue({
    computers: [{ assistantId: scout, running: false, ...use }],
    parts: [],
  });
  const state = async () => (await admin.get(API)).json.computers[0].state;
  expect(await state()).toBe('asleep');
  await yana.db.db.insert(computers).values({ assistantId: scout, state: 'problem' });
  expect(await state()).toBe('problem');
});

it('says why there is no table when the computer service or Docker does not answer', async () => {
  const usage = vi.spyOn(service, 'usage');
  for (const [code, off] of [
    ['unreachable', 'unreachable'],
    ['docker', 'docker'],
  ] as const) {
    usage.mockRejectedValue(new ComputerServiceError(code, 'No answer'));
    expect((await admin.get(API)).json).toMatchObject({ off, computers: [], parts: [] });
  }
});
