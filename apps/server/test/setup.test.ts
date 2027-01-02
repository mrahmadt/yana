import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RemoteAccessService } from '../src/remote/remote.service';
import { SettingsStore } from '../src/settings/settings-store';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

let yana: Yana;
let db: Yana['db'];
const browser = () => yana.browser();

beforeAll(async () => {
  yana = await startYana({ BACKUP_DIR: '/mnt/server-backups' });
  db = yana.db;
});

afterAll(async () => {
  await yana?.close();
});

const ADMIN = { name: 'Admin', email: 'admin@example.com', password: 'correct horse 1' };

describe('setup', () => {
  it('keeps the setup link open for three days', async () => {
    const link = await createSetupLink(db.db, PUBLIC_URL);
    const token = new URL(link ?? '').searchParams.get('token') ?? '';
    const checks = async () => (await browser().get('/api/setup/checks', { 'x-setup-token': token })).status;
    const age = (time: string) =>
      db.pool.query('update setup_links set expires_at = expires_at - $1::interval', [time]);

    await age('2 days 23 hours 59 minutes');
    expect(await checks()).toBe(200);
    await age('1 minute');
    expect(await checks()).toBe(403);
  });

  it('lets only the holder of the setup link create the admin, then walks setup to the end', async () => {
    const link = await createSetupLink(db.db, PUBLIC_URL);
    const token = new URL(link ?? '').searchParams.get('token') ?? '';
    const stranger = browser();
    expect((await stranger.get('/api/setup/status')).json).toEqual({ state: 'needs-admin', serverName: 'Test Yana' });
    expect((await stranger.get('/api/setup/checks')).status).toBe(403);
    expect((await stranger.post('/api/auth/sign-up/email', ADMIN)).status).toBe(403);
    expect((await stranger.post('/api/auth/sign-up/email', ADMIN, { 'x-setup-token': 'wrong' })).status).toBe(403);

    const admin = browser();
    expect((await admin.get('/api/setup/progress', { 'x-setup-token': token })).status).toBe(401);
    const checks = await admin.get('/api/setup/checks', { 'x-setup-token': token });
    expect(checks.json.find((check: { id: string }) => check.id === 'database').status).toBe('passed');
    const signUp = await admin.post('/api/auth/sign-up/email', ADMIN, { 'x-setup-token': token });
    expect(signUp.status).toBe(200);
    expect(signUp.json.user.role).toBe('admin');

    // The link worked once.
    expect(
      (await stranger.post('/api/auth/sign-up/email', { ...ADMIN, email: 'b@example.com' }, { 'x-setup-token': token }))
        .status,
    ).toBe(403);
    expect(await createSetupLink(db.db, PUBLIC_URL)).toBeNull();
    expect((await stranger.get('/api/setup/progress')).status).toBe(401);

    expect((await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Not/AZone' })).status).toBe(400);
    expect((await admin.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' })).status).toBe(204);
    expect((await admin.post('/api/setup/later', { step: 'ai' })).status).toBe(204);
    // Mem0 is not one of the options.
    expect(
      (await admin.put('/api/settings/memory', { mode: 'mem0', url: 'http://mem0.test', namespace: 'yana' })).status,
    ).toBe(400);
    expect((await admin.put('/api/settings/memory', { mode: 'basic' })).status).toBe(204);
    expect(
      (
        await admin.put('/api/settings/search', {
          engine: 'brave',
          backupEngine: null,
          searxngUrl: null,
          keys: {},
          useModelSearch: false,
        })
      ).status,
    ).toBe(400);
    expect(
      (await admin.put('/api/remote', { mode: 'custom', customUrl: 'https://yana.example.com/path' })).json,
    ).toMatchObject({
      mode: 'custom',
      customUrl: 'https://yana.example.com',
    });
    const assistant = { name: 'Sam', personality: 'warm', kite: 'delta-sky', instructions: 'Plan.', about: 'Plans' };
    expect((await admin.post('/api/setup/assistant', { ...assistant, kite: 'diamond-red' })).status).toBe(400);
    // Two pages that ask at once get the same assistant, and so does one that asks with another later.
    const made = await Promise.all([
      admin.post('/api/setup/assistant', assistant),
      admin.post('/api/setup/assistant', { ...assistant, name: 'Ada' }),
    ]);
    const first = made[0]?.json;
    expect(first).toEqual({ id: expect.any(String), name: expect.any(String), kite: 'delta-sky', photo: null });
    expect(['Sam', 'Ada']).toContain(first.name);
    expect(made.map(({ status, json }) => [status, json.id])).toEqual([
      [200, first.id],
      [200, first.id],
    ]);
    expect((await admin.post('/api/setup/assistant', { ...assistant, name: 'Zoe' })).json).toEqual(first);
    // One that was made in an earlier version, where the person chose, keeps its look.
    const photo = `data:image/png;base64,${Buffer.from('a photo').toString('base64')}`;
    await db.pool.query('update assistants set kite = null, photo = $1 where id = $2', [photo, first.id]);
    expect((await admin.post('/api/setup/assistant', assistant)).json).toEqual({
      ...first,
      kite: expect.any(String),
      photo,
    });
    // Writing help needs a default model.
    expect((await admin.post('/api/assistants/draft', { mode: 'about', goal: 'Plan trips' })).status).toBe(400);

    const progress = await admin.get('/api/setup/progress');
    expect(progress.json).toMatchObject({
      serverName: 'Home',
      publicUrl: PUBLIC_URL,
      backupDir: '/mnt/server-backups',
      timeZone: 'Asia/Riyadh',
      finished: false,
      steps: { server: 'done', ai: 'later', memory: 'done', remote: 'done' },
    });

    // Nobody chose a search engine: the default ones are on from the end of the setup.
    expect((await admin.get('/api/settings/search')).json.settings).toBeNull();
    expect((await admin.post('/api/setup/finish')).status).toBe(204);
    expect((await admin.get('/api/settings/search')).json.settings).toMatchObject({
      engine: 'keenable',
      backupEngine: 'parallel',
    });
    expect((await stranger.get('/api/setup/status')).json.state).toBe('finished');
    // The early reads can arrive first. Leave a due renewal to the session endpoint, which
    // sends the updated cookie back to the browser along with the new expiry.
    await db.pool.query("update session set expires_at = now() + interval '1 hour' where user_id = $1", [
      signUp.json.user.id,
    ]);
    expect((await admin.get('/api/me', { 'profile-prefetch': '1' })).status).toBe(200);
    const [own] = (await admin.get('/api/me', { 'profile-prefetch': '1' })).json.spaces;
    const listed = await admin.get(`/api/spaces/${own.id}/assistants`, { 'profile-prefetch': '1' });
    expect(listed.status).toBe(200);
    const verified = await admin.raw('GET', '/api/auth/get-session');
    expect(verified.status).toBe(200);
    expect(Boolean(verified.headers['set-cookie'])).toBe(true);
    const me = await admin.get('/api/me');
    expect(me.json).toMatchObject({
      serverName: 'Home',
      setupFinished: true,
      user: { email: ADMIN.email, role: 'admin' },
    });
    expect(me.json.spaces).toMatchObject([{ name: 'Personal' }]);
    const assistants = await admin.get(`/api/spaces/${me.json.spaces[0].id}/assistants`);
    expect(assistants.json).toMatchObject([{ id: first.id, personality: 'warm', isMain: true, about: 'Plans' }]);

    // A custom address is trusted for sign-in.
    const outside = await browser().post(
      '/api/auth/sign-in/email',
      { email: ADMIN.email, password: ADMIN.password },
      { origin: 'https://yana.example.com' },
    );
    expect(outside.status).toBe(200);
  });

  it('keeps the server address during a Cloud suspension and forgets it only on removal', async () => {
    const settings = yana.app.get(SettingsStore);
    const remote = yana.app.get(RemoteAccessService);
    const id = crypto.randomUUID();
    const publicUrl = `https://connect-${id}.example.com`;
    const cloud = { installationId: id, publicUrl, tunnelUrl: 'https://connect.example.com' };
    await settings.update({ remote: { mode: 'cloud', cloud } });
    await settings.setSecret('cloud.credential', 'linked-server');
    const api = vi.spyOn(globalThis, 'fetch');
    try {
      api.mockResolvedValueOnce(Response.json({ error: { code: 'account_disabled' } }, { status: 403 }));
      expect(await remote.state()).toMatchObject({ mode: 'cloud', cloud: { publicUrl, status: 'suspended' } });

      const usage = { usedBytes: 10, limitBytes: 1_000, resetAt: '2027-01-01T00:00:00Z', paused: false };
      api.mockResolvedValueOnce(
        Response.json({
          installation: { id, publicUrl, name: 'Home', enabled: true, createdAt: '2026-12-01T00:00:00Z' },
          usage,
        }),
      );
      expect(await remote.state()).toMatchObject({ mode: 'cloud', cloud: { publicUrl, usage } });

      api.mockResolvedValueOnce(Response.json({ error: { code: 'invalid_credential' } }, { status: 401 }));
      expect(await remote.state()).toMatchObject({ mode: 'local', cloud: null });
      expect(await settings.secret('cloud.credential')).toBeNull();
    } finally {
      api.mockRestore();
    }
  });

  it('starts one connector when two switches to Yana Cloud overlap', async () => {
    // A stand-in for the gateway: it counts the control connections that are open and answers none.
    let dials = 0;
    let open = 0;
    const gateway = createServer();
    gateway.on('upgrade', (_request, socket) => {
      dials++;
      open++;
      socket.on('error', () => {});
      socket.on('end', () => socket.end());
      socket.on('close', () => open--);
      socket.resume();
    });
    // On IPv4 and IPv6: connect.localhost can be either, and another program may hold the port on the other one.
    await new Promise<void>((resolve) => gateway.listen(0, resolve));
    const { port } = gateway.address() as AddressInfo;
    const settings = yana.app.get(SettingsStore);
    const remote = yana.app.get(RemoteAccessService);
    const id = crypto.randomUUID();
    const publicUrl = `http://connect-${id}.localhost:${port}`;
    const cloud = { installationId: id, publicUrl, tunnelUrl: `http://connect.localhost:${port}` };
    await settings.update({ remote: { mode: 'local', cloud } });
    await settings.setSecret('cloud.credential', 'linked-server');
    const api = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({
        installation: { id, publicUrl, name: 'Home', enabled: true, createdAt: '2026-12-01T00:00:00Z' },
        usage: { usedBytes: 10, limitBytes: 1_000, resetAt: '2027-01-01T00:00:00Z', paused: false },
      }),
    );
    // A slow read keeps the first switch busy until the second one begins.
    const secret = settings.secret.bind(settings);
    const slow = vi.spyOn(settings, 'secret').mockImplementation(async (name) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return secret(name);
    });
    try {
      await Promise.all([remote.useCloud(), remote.useCloud()]);
      await vi.waitFor(() => expect(dials).toBeGreaterThan(0), { timeout: 5_000 });
      // The second switch closes the first one's connector, which may have dialed already. One that was left running
      // would keep its connection open.
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(open).toBe(1);
    } finally {
      await remote.disconnectCloud();
      slow.mockRestore();
      api.mockRestore();
      gateway.closeAllConnections();
      gateway.close();
    }
  });
});

describe('Cloud approval', () => {
  const remote = () => yana.app.get(RemoteAccessService);
  const begin = async () => {
    const state = await remote().startCloudLink();
    if (!state.link) throw new Error('Expected a pending approval');
    return { ...state, link: state.link };
  };
  const start = () =>
    Response.json({
      deviceCode: crypto.randomUUID(),
      userCode: crypto.randomUUID(),
      verificationUrl: 'http://cloud.invalid/connect',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      pollAfterMs: 5000,
    });
  const approved = (id: string) =>
    Response.json({
      status: 'approved',
      installation: {
        id,
        publicUrl: `http://connect-${id}.localhost:1`,
        name: 'Home',
        enabled: true,
        createdAt: new Date().toISOString(),
      },
      credential: 'test-installation',
      tunnelUrl: 'http://connect.localhost:1',
    });

  it('does not revive a slow start after a later attempt has been canceled', async () => {
    const started = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<Response>();
    const api = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(() => {
        started.resolve();
        return reply.promise;
      })
      .mockResolvedValueOnce(start())
      .mockImplementation(async () => Response.json({}));
    try {
      const earlier = remote().startCloudLink();
      await started.promise;
      const latest = await begin();
      await remote().cancelCloudLink(latest.link.userCode);
      reply.resolve(start());
      expect((await earlier).link).toBeNull();
      expect((await remote().state()).link).toBeNull();
    } finally {
      const link = (await remote().state()).link;
      if (link) await remote().cancelCloudLink(link.userCode);
      api.mockRestore();
    }
  });

  it('only cancels the approval that the tab displayed', async () => {
    const api = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(start())
      .mockResolvedValueOnce(start())
      .mockImplementation(async () => Response.json({}));
    try {
      const first = await begin();
      const next = await begin();
      expect(next.link.userCode).not.toBe(first.link.userCode);
      expect((await remote().cancelCloudLink(first.link.userCode)).link).toEqual(next.link);
      expect((await remote().cancelCloudLink(next.link.userCode)).link).toBeNull();
    } finally {
      api.mockRestore();
    }
  });

  it('keeps an address picked in another tab when an older approval arrives late', async () => {
    const reply = Promise.withResolvers<Response>();
    const api = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(start())
      .mockReturnValueOnce(reply.promise)
      .mockImplementation(async () => Response.json({}));
    try {
      await remote().startCloudLink();
      const polling = remote().pollCloudLink();
      const saved = await remote().useCustom('https://office.example.com');
      reply.resolve(approved(crypto.randomUUID()));
      const after = await polling;
      expect(saved).toMatchObject({ mode: 'custom', customUrl: 'https://office.example.com', link: null });
      expect(after).toEqual(saved);
      expect((await remote().state()).cloud).toBeNull();
    } finally {
      if (await yana.app.get(SettingsStore).secret('cloud.credential')) await remote().disconnectCloud();
      api.mockRestore();
    }
  });

  it('keeps a cancellation when the approval reply arrives afterwards', async () => {
    const api = vi.spyOn(globalThis, 'fetch');
    const reply = Promise.withResolvers<Response>();
    const id = crypto.randomUUID();
    const settings = yana.app.get(SettingsStore);
    try {
      api
        .mockResolvedValueOnce(start())
        .mockReturnValueOnce(reply.promise)
        .mockImplementation(async () => Response.json({}));
      const before = await begin();
      const polling = remote().pollCloudLink();
      expect(await remote().cancelCloudLink(before.link.userCode)).toMatchObject({
        mode: before.mode,
        cloud: null,
        link: null,
      });
      reply.resolve(approved(id));
      expect(await polling).toMatchObject({ mode: before.mode, cloud: null, link: null });
      expect(await settings.secret('cloud.credential')).toBeNull();
      expect((await remote().state()).cloud).toBeNull();
    } finally {
      if (await settings.secret('cloud.credential')) await remote().disconnectCloud();
      api.mockRestore();
    }
  });

  it('returns the saved connection if cancellation comes after saving has begun', async () => {
    const id = crypto.randomUUID();
    const api = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(start())
      .mockResolvedValueOnce(approved(id))
      .mockImplementation(async () => Response.json({}));
    const settings = yana.app.get(SettingsStore);
    const save = settings.setSecret.bind(settings);
    const saving = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const delay = vi.spyOn(settings, 'setSecret').mockImplementationOnce(async (...args) => {
      saving.resolve();
      await finish.promise;
      await save(...args);
    });
    try {
      const before = await begin();
      const polling = remote().pollCloudLink();
      await saving.promise;
      const cancel = remote().cancelCloudLink(before.link.userCode);
      finish.resolve();
      expect(await cancel).toMatchObject({
        mode: 'cloud',
        link: null,
        cloud: { publicUrl: `http://connect-${id}.localhost:1` },
      });
      expect(await polling).toEqual(await cancel);
    } finally {
      finish.resolve();
      delay.mockRestore();
      await remote().disconnectCloud();
      api.mockRestore();
    }
  });

  it('shares the same collection between two tabs and ignores an old expiry after cancellation', async () => {
    const api = vi.spyOn(globalThis, 'fetch');
    const reply = Promise.withResolvers<Response>();
    try {
      api
        .mockResolvedValueOnce(start())
        .mockReturnValueOnce(reply.promise)
        .mockImplementation(async () => Response.json({}, { status: 410 }));
      const first = await begin();
      const twoTabs = Promise.all([remote().pollCloudLink(), remote().pollCloudLink()]);
      reply.resolve(Response.json({ status: 'pending' }));
      expect((await twoTabs).map((view) => view.link)).toEqual([first.link, first.link]);
      expect(first.link).toMatchObject({ pollAfterMs: 5000 });

      const old = Promise.withResolvers<Response>();
      api.mockReturnValueOnce(old.promise).mockImplementation(async () => Response.json({}));
      const polling = remote().pollCloudLink();
      await remote().cancelCloudLink(first.link.userCode);
      api.mockResolvedValueOnce(start());
      const next = await remote().startCloudLink();
      old.resolve(Response.json({}, { status: 410 }));
      expect((await polling).link).toEqual(next.link);
      expect((await remote().state()).link).toEqual(next.link);
    } finally {
      const { link } = await remote().state();
      if (link) await remote().cancelCloudLink(link.userCode);
      api.mockRestore();
    }
  });
});

describe('web search', () => {
  it('stays off once it is turned off, and keeps its key', async () => {
    const admin = browser();
    await admin.post('/api/auth/sign-in/email', { email: ADMIN.email, password: ADMIN.password });
    const brave = { engine: 'brave', backupEngine: null, searxngUrl: null, useModelSearch: true };
    expect((await admin.put('/api/settings/search', { ...brave, keys: { brave: 'a-key' } })).status).toBe(204);
    expect((await admin.request('DELETE', '/api/settings/search')).status).toBe(204);
    expect((await admin.get('/api/settings/search')).json.settings).toBeNull();
    // Finishing again does not turn it on.
    expect((await admin.post('/api/setup/finish')).status).toBe(204);
    expect((await admin.get('/api/settings/search')).json.settings).toBeNull();
    expect((await admin.put('/api/settings/search', { ...brave, keys: {} })).status).toBe(204);
    expect((await admin.request('DELETE', '/api/settings/search')).status).toBe(204);
  });
});

describe('people and spaces', () => {
  it('lets the admin add people, who see only their own spaces and assistants', async () => {
    const admin = browser();
    expect((await admin.post('/api/auth/sign-in/email', { email: ADMIN.email, password: ADMIN.password })).status).toBe(
      200,
    );
    const sara = { name: 'Sara', email: 'Sara@Example.com', password: 'sara password 1' };
    expect((await admin.post('/api/people', sara)).status).toBe(204);
    expect((await admin.post('/api/people', sara)).status).toBe(400);
    const people = (await admin.get('/api/people')).json as { id: string; email: string; role: string }[];
    const saraRow = people.find((person) => person.email === 'sara@example.com');
    expect(saraRow?.role).toBe('user');

    // The admin plugin's own routes are closed.
    expect((await admin.post('/api/auth/admin/impersonate-user', { userId: saraRow?.id })).status).toBe(404);

    const user = browser();
    expect(
      (await user.post('/api/auth/sign-in/email', { email: 'sara@example.com', password: sara.password })).status,
    ).toBe(200);
    expect((await user.get('/api/me')).json.spaces).toEqual([]);
    expect((await user.get('/api/setup/progress')).status).toBe(403);
    expect((await user.get('/api/people')).status).toBe(403);

    // A person's photo: set, kept when left out, shown to the admin, kept out of the session, and removed.
    const photo = 'data:image/jpeg;base64,/9j/4AAQ';
    const profile = { name: 'Sara', timeZone: null };
    expect((await user.put('/api/me/profile', { ...profile, photo })).status).toBe(204);
    expect((await user.put('/api/me/profile', profile)).status).toBe(204);
    expect((await user.get('/api/me')).json.user.photo).toBe(photo);
    expect(
      (await admin.get('/api/people')).json.find((person: { id: string }) => person.id === saraRow?.id).photo,
    ).toBe(photo);
    expect(JSON.stringify((await user.get('/api/auth/get-session')).json)).not.toContain(photo);
    expect((await user.put('/api/me/profile', { ...profile, photo: 'https://example.com/me.png' })).status).toBe(400);
    expect((await user.put('/api/me/profile', { ...profile, photo: null })).status).toBe(204);
    expect((await user.get('/api/me')).json.user.photo).toBeNull();

    // The language: unknown at first, set once by the first use, then only by the person; left out, it stays.
    expect((await user.get('/api/me')).json.user.language).toBeNull();
    expect((await user.post('/api/me/first-language', { language: 'fr' })).status).toBe(400);
    expect((await user.post('/api/me/first-language', { language: 'ar' })).json).toEqual({ language: 'ar' });
    expect((await user.post('/api/me/first-language', { language: 'es' })).json).toEqual({ language: 'ar' });
    expect((await user.put('/api/me/profile', profile)).status).toBe(204);
    expect((await user.get('/api/me')).json.user.language).toBe('ar');
    expect((await user.put('/api/me/profile', { ...profile, language: 'fr' })).status).toBe(400);
    expect((await user.put('/api/me/profile', { ...profile, language: 'es' })).status).toBe(204);
    expect((await user.get('/api/me')).json.user.language).toBe('es');
    expect((await admin.get('/api/me')).json.user.language).toBeNull();

    // The look: Yana's own at first, then the person's choice, for them alone; left out, it stays.
    expect((await user.get('/api/me')).json.user.look).toBe('navy');
    expect((await user.put('/api/me/profile', { ...profile, look: 'gone' })).status).toBe(400);
    expect((await user.put('/api/me/profile', { ...profile, look: 'sky' })).status).toBe(204);
    expect((await user.put('/api/me/profile', profile)).status).toBe(204);
    expect((await user.get('/api/me')).json.user.look).toBe('sky');
    expect((await admin.get('/api/me')).json.user.look).toBe('navy');
    // The Enter key in chats, in the same way.
    expect((await user.get('/api/me')).json.user.enterSends).toBe(true);
    expect((await user.put('/api/me/profile', { ...profile, enterSends: false })).status).toBe(204);
    expect((await user.put('/api/me/profile', profile)).status).toBe(204);
    expect((await user.get('/api/me')).json.user.enterSends).toBe(false);
    expect((await admin.get('/api/me')).json.user.enterSends).toBe(true);

    // Notifications: all on at first; what the person turns off is kept, and an unknown kind is refused.
    expect((await user.get('/api/me')).json.user.notificationsOff).toEqual([]);
    expect((await user.put('/api/me/notifications', { off: ['replied', 'replied', 'waiting'] })).status).toBe(204);
    expect((await user.get('/api/me')).json.user.notificationsOff).toEqual(['replied', 'waiting']);
    expect((await user.put('/api/me/notifications', { off: ['email'] })).status).toBe(400);
    expect((await user.put('/api/me/notifications', { off: [] })).status).toBe(204);
    expect((await user.get('/api/me')).json.user.notificationsOff).toEqual([]);
    const work = await user.post('/api/spaces', { name: 'Work', assistantName: 'Nora' });
    expect(work.json.name).toBe('Work');
    const listed = (await user.get(`/api/spaces/${work.json.id}/assistants`)).json;
    expect(listed).toMatchObject([{ name: 'Nora', isMain: true }]);
    const second = await user.post(`/api/spaces/${work.json.id}/assistants`, {
      name: 'Budget',
      personality: 'calm',
      kite: null,
      instructions: 'Track bills.',
      about: 'Tracks bills.',
    });
    expect(second.json.isMain).toBe(false);
    // The main assistant cannot be deleted; another one can.
    expect((await user.request('DELETE', `/api/assistants/${listed[0].id}`)).status).toBe(400);
    expect((await user.post(`/api/assistants/${second.json.id}/main`)).status).toBe(204);
    expect((await user.request('DELETE', `/api/assistants/${listed[0].id}`)).status).toBe(204);
    // The last space stays.
    expect((await user.request('DELETE', `/api/spaces/${work.json.id}`)).status).toBe(400);

    // A request that fails in the database is answered 500, and what the person wrote stays out of the log.
    const printed: string[] = [];
    const write = process.stdout.write.bind(process.stdout);
    const writeError = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: string | Uint8Array) => printed.push(String(chunk)) > 0) as typeof write;
    process.stderr.write = ((chunk: string | Uint8Array) => printed.push(String(chunk)) > 0) as typeof writeError;
    try {
      // PostgreSQL refuses a text with a NUL character.
      expect((await user.put('/api/me/about-you', { aboutYou: 'my secret diary\u0000' })).status).toBe(500);
    } finally {
      process.stdout.write = write;
      process.stderr.write = writeError;
    }
    expect(printed.join('')).toContain('A request failed: 22021');
    expect(printed.join('')).not.toContain('secret diary');

    // A space has its own About you, next to the account's.
    expect(
      (await user.put(`/api/spaces/${work.json.id}/about-you`, { aboutYou: 'I lead a team of six.' })).status,
    ).toBe(204);
    expect((await user.get(`/api/spaces/${work.json.id}/about-you`)).json.aboutYou).toBe('I lead a team of six.');
    expect((await user.get('/api/me/about-you')).json.aboutYou).toBe('');
    expect((await admin.get(`/api/spaces/${work.json.id}/about-you`)).status).toBe(404);

    // Nobody else reaches them, the admin neither.
    const adminSpace = (await admin.get('/api/me')).json.spaces[0].id;
    expect((await admin.get(`/api/spaces/${work.json.id}/assistants`)).status).toBe(404);
    expect((await admin.get(`/api/assistants/${second.json.id}`)).status).toBe(404);
    expect((await user.get(`/api/spaces/${adminSpace}/assistants`)).status).toBe(404);

    // A new password signs Sara out.
    expect((await admin.post(`/api/people/${saraRow?.id}/password`, { password: 'new password 22' })).status).toBe(204);
    expect((await user.get('/api/me')).status).toBe(401);
    expect((await admin.patch(`/api/people/${saraRow?.id}`, { name: 'Sara A', email: ADMIN.email })).status).toBe(400);

    // Requiring two-step sign-in needs the admin's own first; once required, a person without it can only reach
    // their account.
    expect((await admin.put('/api/settings/server', { name: 'Home', timeZone: 'UTC', mfaRequired: true })).status).toBe(
      400,
    );
    await db.pool.query('update server_settings set mfa_required = true');
    const again = browser();
    await again.post('/api/auth/sign-in/email', { email: 'sara@example.com', password: 'new password 22' });
    expect((await again.get('/api/me')).json.mfaRequired).toBe(true);
    expect((await again.post('/api/spaces', { name: 'X', assistantName: 'Y' })).status).toBe(403);
    await db.pool.query('update server_settings set mfa_required = false');

    // Effort keeps only the numbers that differ from Yana's.
    const effort = (await admin.get('/api/settings/effort')).json;
    expect(effort).toMatchObject({
      defaultLevel: 'balanced',
      highestLevel: 'thorough',
      levels: { quick: { turns: 8 } },
    });
    expect(
      (await admin.put('/api/settings/effort', { ...effort, defaultLevel: 'thorough', highestLevel: 'quick' })).status,
    ).toBe(400);
    const changed = { ...effort, levels: { ...effort.levels, quick: { ...effort.levels.quick, turns: 12 } } };
    expect((await admin.put('/api/settings/effort', changed)).status).toBe(204);
    const stored = await db.pool.query('select effort from server_settings');
    expect(stored.rows[0].effort.overrides).toEqual({ quick: { turns: 12 } });
    expect((await user.get('/api/settings/effort')).status).toBe(401);

    // Computer settings refuse a size the server cannot hold. Fields of an older release are gone.
    await db.pool.query(
      `update server_settings set computers = '{"size":"standard","custom":{"cpus":2,"memoryGb":4,"diskGb":20},"sleepAfterMinutes":10,"browserProtection":true}'`,
    );
    const computers = (await admin.get('/api/settings/computers')).json;
    expect(computers).toMatchObject({ size: 'standard', sleepAfterMinutes: 10, custom: { cpus: 2, memoryGb: 4 } });
    expect(computers).not.toHaveProperty('browserProtection');
    expect(computers.network).toBeNull();
    expect(computers.custom).not.toHaveProperty('diskGb');
    const { machine: _machine, network: _network, ...base } = computers;
    expect((await admin.put('/api/settings/computers', { ...base, size: 'small', sleepAfterMinutes: 30 })).status).toBe(
      204,
    );
    expect((await admin.put('/api/settings/computers', { ...base, sleepAfterMinutes: 90 })).status).toBe(400);
    const huge = { ...base, size: 'custom', custom: { cpus: 16, memoryGb: 64 } };
    expect([204, 400]).toContain((await admin.put('/api/settings/computers', huge)).status);

    // Deleting Sara deletes her spaces.
    expect((await admin.request('DELETE', `/api/people/${saraRow?.id}`)).status).toBe(204);
    const left = await db.pool.query('select count(*)::int as n from spaces where id = $1', [work.json.id]);
    expect(left.rows[0].n).toBe(0);
  });
});
