import { randomUUID } from 'node:crypto';
import { AiError } from '@app/ai';
import { SPEECH_SERVICE } from '@app/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  aiConnections,
  managedPlugins,
  pluginAccounts,
  plugins,
  speechGrants,
  speechJobs,
  speechOutbox,
} from '../src/db/schema';
import { ServiceClient } from '../src/plugins/service-client';
import { SpeechProvider, SpeechService } from '../src/plugins/service-grants';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

let yana: Yana;
let admin: ReturnType<Yana['browser']>;
let owner: typeof admin;
const settings = '/api/ai/plugin-speech';
beforeAll(async () => {
  yana = await startYana();
  admin = yana.browser();
  const token = new URL((await createSetupLink(yana.db.db, PUBLIC_URL)) ?? '').searchParams.get('token');
  await admin.post(
    '/api/auth/sign-up/email',
    { name: 'Admin', email: 'admin@example.com', password: 'correct horse 1' },
    { 'x-setup-token': token ?? '' },
  );
  await admin.put('/api/setup/server', { name: 'Home', timeZone: 'UTC' });
  await admin.post('/api/people', { name: 'Sara', email: 'sara@example.com', password: 'sara password 1' });
  owner = yana.browser();
  await owner.post('/api/auth/sign-in/email', { email: 'sara@example.com', password: 'sara password 1' });
}, 180000);
afterAll(async () => await yana?.close());

it('starts off and needs the admin to choose a dictation model', async () => {
  expect((await admin.get(settings)).json).toMatchObject({ enabled: false, model: null, usedMs: 0 });
  expect((await owner.get(settings)).status).toBe(403);
  expect((await admin.put(settings, { enabled: true, minutes: 60, version: null })).status).toBe(409);
  expect((await owner.get(`/api/plugins/managed/${randomUUID()}/accounts/${randomUUID()}/speech`)).status).toBe(404);
});

it('sends a recording only through the model that was allowed', async () => {
  const { db } = yana.db;
  const model = { id: 'whisper', name: 'Whisper', contextWindow: null, efforts: [] };
  const [row] = await db
    .insert(aiConnections)
    .values({
      provider: 'openai-compatible',
      label: 'Office',
      baseUrl: 'http://speech.invalid:9000/v1',
      credential: yana.app.get(SpeechService).box.sealJson({
        provider: 'openai-compatible',
        baseUrl: 'http://speech.invalid:9000/v1',
      }),
      models: [],
      transcriptionModels: [model],
    })
    .returning();
  const dictation = { kind: 'model', model: { connectionId: row?.id, model: model.id } };
  await yana.db.pool.query('update server_settings set ai_defaults = $1', [JSON.stringify({ dictation })]);
  const provider = yana.app.get(SpeechProvider);
  const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ text: 'Hello.' }));
  try {
    const allowed = await provider.model();
    if (!allowed) throw new Error('No speech model');
    expect(allowed).toEqual({ id: `${row?.id}:whisper`, name: 'Whisper', destination: 'speech.invalid:9000' });
    const to = () => send.mock.calls.filter(([url]) => String(url).startsWith('http://speech.invalid')).length;
    const signal = AbortSignal.timeout(5000);
    await expect(
      provider.transcribe({ ...allowed, id: `${row?.id}:other` }, Buffer.from('x'), signal),
    ).rejects.toThrow();
    expect(to()).toBe(0);
    expect(await provider.transcribe(allowed, Buffer.from('x'), signal)).toBe('Hello.');
    expect(to()).toBe(1);
  } finally {
    send.mockRestore();
    await db.delete(aiConnections);
    await yana.db.pool.query("update server_settings set ai_defaults = '{}'");
  }
});

it('uses a fresh baseline, scopes a worker, reserves once and retries only the saved result', async () => {
  const db = yana.db.db;
  const user = (await owner.get('/api/me')).json.user.id;
  const installation = randomUUID(),
    account = randomUUID(),
    image = `ghcr.io/example/notes@sha256:${'a'.repeat(64)}`;
  await db.insert(managedPlugins).values({
    id: installation,
    userId: user,
    owner: user,
    plugin: 'notes',
    image,
    state: 'running',
    policy: { access: 'linked', hostServices: { optional: [SPEECH_SERVICE] } },
  });
  await db.insert(plugins).values({
    id: installation,
    userId: user,
    kind: 'server',
    source: `managed:${installation}`,
    name: 'Notes',
    slug: 'notes',
  });
  await db.insert(pluginAccounts).values({ id: account, pluginId: installation, signIn: 'private' });
  const path = `/api/plugins/managed/${installation}/accounts/${account}/speech`;
  const service = yana.app.get(SpeechService),
    provider = yana.app.get(SpeechProvider),
    peer = yana.app.get(ServiceClient);
  const model = { id: 'local', name: 'Office speech', destination: 'local test' };
  const chosen = vi.spyOn(provider, 'model').mockResolvedValue(model);
  const transcribe = vi.spyOn(provider, 'transcribe').mockResolvedValue('private transcript');
  vi.spyOn(peer, 'supports').mockResolvedValue(true);
  const issue = vi.spyOn(peer, 'issue').mockResolvedValue({
    access_token: 'private-token',
    generation: 'token-generation',
    token_type: 'Bearer',
    scope: SPEECH_SERVICE,
  });
  const revoke = vi.spyOn(peer, 'revoke').mockResolvedValue(undefined);
  const cancel = vi.spyOn(peer, 'cancel').mockResolvedValue(undefined);
  const finish = vi
    .spyOn(peer, 'finish')
    .mockRejectedValueOnce(new Error('lost acknowledgement'))
    .mockResolvedValue(true);
  const pending = vi.spyOn(peer, 'pending').mockResolvedValue({ jobs: [], hasMore: false });
  const audio = vi.spyOn(peer, 'audio').mockResolvedValue(Buffer.from('synthetic'));
  expect((await admin.get(path)).status).toBe(404);
  expect((await owner.get(path)).json.available).toBe(false);
  const input = { enabled: true, minutes: 1, version: null };
  expect((await admin.put(settings, input)).status).toBe(200);
  const state = (await owner.get(path)).json;
  const consent = {
    revision: 0,
    version: state.version,
    generation: null,
    selection: { mode: 'selected', rooms: ['a'] },
  };
  expect((await owner.put(path, consent)).status).toBe(200);
  expect((await owner.put(path, consent)).status).toBe(409);
  expect(issue).toHaveBeenCalledTimes(1);
  const job = {
    id: '1',
    sourceId: '1',
    conversationId: 'a',
    service: SPEECH_SERVICE,
    revision: '1',
    sentAt: Date.now(),
    durationMs: 60000,
  } as const;
  pending.mockResolvedValue({
    jobs: [{ ...job, conversationId: 'b', id: 'b' }, { ...job, sentAt: 1, id: 'old' }, job],
    hasMore: false,
  });
  const other = new SpeechService(db, service.box, service.managed, peer, provider);
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  audio.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return Buffer.from('synthetic');
  });
  const first = service.sweep();
  await started.promise;
  try {
    await other.sweep();
  } finally {
    release.resolve();
    await first;
    await other.onApplicationShutdown();
  }
  expect(transcribe).toHaveBeenCalledTimes(1);
  expect(audio).toHaveBeenCalledTimes(1);
  expect(await db.select().from(speechOutbox)).toHaveLength(1);
  expect(JSON.stringify(await db.select().from(speechOutbox))).not.toContain('private transcript');
  // The peer already committed and no longer offers the item after losing the acknowledgement.
  pending.mockResolvedValue({ jobs: [], hasMore: false });
  await service.sweep();
  expect(finish).toHaveBeenCalledTimes(2);
  expect(await db.select().from(speechOutbox)).toHaveLength(0);
  expect(await db.select().from(speechJobs)).toMatchObject([{ state: 'done', durationMs: 60000 }]);
  pending.mockResolvedValue({ jobs: [{ ...job, id: '2', sourceId: '2' }], hasMore: true });
  await service.sweep();
  await service.sweep();
  expect(pending).toHaveBeenLastCalledWith(expect.anything(), '2');
  expect(transcribe).toHaveBeenCalledTimes(1);
  expect(audio).toHaveBeenCalledTimes(1);
  const current = (await owner.get(path)).json;
  expect(current.usedMs).toBe(60000);
  expect(JSON.stringify(current)).not.toContain('private-token');
  // The limit is reached, which the Usage page shows. A new limit and a plugin update keep what the person allowed.
  expect((await admin.get('/api/settings/usage?period=today')).json.voice).toEqual({
    dictationMs: 0,
    readAloudCharacters: 0,
    plugins: { ms: 60000, monthMs: 60000, minutes: 1 },
  });
  const raised = (await admin.put(settings, { ...input, version: state.version, minutes: 2 })).json;
  expect(raised).toMatchObject({ version: state.version, minutes: 2 });
  await db
    .update(managedPlugins)
    .set({ image: image.replace('aaaa', 'bbbb') })
    .where(eq(managedPlugins.id, installation));
  await service.sweep();
  expect(transcribe).toHaveBeenCalledTimes(2);
  expect((await owner.get(path)).json).toMatchObject({ mode: 'selected', generation: current.generation });
  // Another model stops it at once: the person allowed the audio to go to the first one only.
  chosen.mockResolvedValue({ ...model, id: 'other', destination: 'elsewhere' });
  pending.mockResolvedValue({ jobs: [{ ...job, id: '3', sourceId: '3' }], hasMore: false });
  expect((await owner.get(path)).json.available).toBe(false);
  await service.sweep();
  expect(transcribe).toHaveBeenCalledTimes(2);
  chosen.mockResolvedValue(model);
  revoke.mockRejectedValueOnce(new Error('offline'));
  expect(
    (await owner.put(path, { ...consent, generation: current.generation, selection: { mode: 'off' } })).status,
  ).toBe(200);
  expect((await owner.get(path)).json.mode).toBe('off');
  await service.sweep();
  expect(await db.select().from(speechGrants).where(eq(speechGrants.account, account))).toHaveLength(0);
  // Turning it off ends what the person allows again meanwhile, also after it is back on.
  expect((await owner.put(path, consent)).status).toBe(200);
  const off = (await admin.put(settings, { ...input, enabled: false, version: state.version })).json;
  expect(off.version).not.toBe(state.version);
  expect((await owner.get(path)).json.mode).toBe('off');
  await service.sweep();
  expect(await db.select().from(speechGrants)).toHaveLength(0);
  const updated = (await admin.put(settings, { ...input, version: off.version, minutes: 60 })).json;
  const manual = async (id: string) => {
    pending.mockResolvedValue({ jobs: [{ ...job, id, sourceId: id }], hasMore: false });
    expect(
      (
        await owner.put(path, {
          ...consent,
          version: updated.version,
          selection: { mode: 'manual', sourceId: id, revision: '1', durationMs: 60000 },
        })
      ).status,
    ).toBe(200);
    await service.sweep();
    expect((await owner.get(path)).json.mode).toBe('off');
  };
  // A refused key takes no minutes, stops further calls for a while and then the same note is tried again.
  const before = (await admin.get(settings)).json;
  const calls = transcribe.mock.calls.length;
  transcribe.mockRejectedValueOnce(new AiError('auth', 'Refused.'));
  pending.mockResolvedValue({ jobs: [{ ...job, id: 'later', sourceId: 'later' }], hasMore: false });
  const note = { mode: 'manual', sourceId: 'later', revision: '1', durationMs: 60000 };
  await owner.put(path, { ...consent, version: updated.version, selection: note });
  await service.sweep();
  await service.sweep();
  expect(transcribe).toHaveBeenCalledTimes(calls + 1);
  expect((await admin.get(settings)).json).toMatchObject({ usedMs: before.usedMs, uncertain: before.uncertain });
  service.pausedUntil = 0;
  await service.sweep();
  expect(transcribe).toHaveBeenCalledTimes(calls + 2);
  expect((await admin.get(settings)).json.usedMs).toBe(before.usedMs + 60000);
  audio.mockResolvedValueOnce('unavailable');
  await manual('gone');
  expect(finish).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'unavailable');
  finish.mockResolvedValueOnce(false);
  await manual('withdrawn');
  expect(await db.select().from(speechOutbox)).toHaveLength(0);
  transcribe.mockRejectedValueOnce(new Error('timeout'));
  await manual('timeout');
  expect((await admin.get(settings)).json.uncertain).toBe(1);
  expect(finish).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'uncertain');
  const dispatched = Promise.withResolvers<AbortSignal>();
  transcribe.mockImplementationOnce(async (_model, _input, signal) => {
    dispatched.resolve(signal);
    return new Promise<string>((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    );
  });
  pending.mockResolvedValue({
    jobs: [{ ...job, id: 'abort', sourceId: 'abort', sentAt: Date.now() + 1000 }],
    hasMore: false,
  });
  const active = (await owner.put(path, { ...consent, version: updated.version })).json;
  const processing = service.sweep();
  const signal = await dispatched.promise;
  expect(
    (
      await owner.put(path, {
        ...consent,
        version: updated.version,
        generation: active.generation,
        selection: { mode: 'off' },
      })
    ).status,
  ).toBe(200);
  expect(signal.aborted).toBe(true);
  await processing;
  expect(await db.select().from(speechOutbox)).toHaveLength(0);
  expect((await admin.get(settings)).json.uncertain).toBe(2);
  issue.mockRejectedValueOnce(new Error('lost after commit'));
  expect((await owner.put(path, { ...consent, version: updated.version })).status).toBe(409);
  expect((await owner.get(path)).json.mode).toBe('off');
  await service.sweep();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect((await owner.get(path)).json.generation).toBeNull();
});
