import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { deviceOf } from '@app/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { RemoteAccessService } from '../src/remote/remote.service';
import { SettingsStore } from '../src/settings/settings-store';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

// Signing in with the phone app: a phone approves a computer's sign-in, and a computer's QR code signs a phone in.

const SAM = { email: 'sam@example.com', password: 'correct horse 1' };
const CHROME = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/149.0 Safari/537.36',
};

let yana: Yana;
let relay: Server;
let pushes: { token: string; message: { kind: string; id?: string } }[] = [];
let app: ReturnType<Yana['browser']>;

beforeAll(async () => {
  relay = createServer((request, response) => {
    let body = '';
    request.on('data', (part) => {
      body += part;
    });
    request.on('end', () => {
      pushes.push(JSON.parse(body));
      response.writeHead(202).end('{}');
    });
  });
  await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
  yana = await startYana({ YANA_PUSH_URL: `http://127.0.0.1:${(relay.address() as AddressInfo).port}` });
  app = yana.browser();
  const token = new URL((await createSetupLink(yana.db.db, PUBLIC_URL)) ?? '').searchParams.get('token') ?? '';
  await app.post('/api/auth/sign-up/email', { name: 'Sam', ...SAM }, { 'x-setup-token': token });
  await app.put('/api/setup/server', { name: 'Home', timeZone: 'Asia/Riyadh' });
  const { totpURI } = (await app.post('/api/auth/two-factor/enable', { password: SAM.password })).json;
  const verified = await app.post('/api/auth/two-factor/verify-totp', {
    code: totp(new URL(totpURI).searchParams.get('secret') ?? ''),
  });
  expect(verified.status).toBe(200);
});

afterAll(async () => {
  relay.close();
  await yana.close();
});

afterEach(() => {
  vi.useRealTimers();
});

// The code that an authenticator app shows now.
function totp(secret: string): string {
  let bits = '';
  for (const char of secret) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char).toString(2).padStart(5, '0');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  const time = Buffer.alloc(8);
  time.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hash = createHmac('sha1', key).update(time).digest();
  const at = (hash.at(-1) ?? 0) & 15;
  return String((hash.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

const connectPhone = async () => {
  const { secret } = (await app.put('/api/phone', { platform: 'ios', relayToken: 'sealed' })).json;
  return { authorization: `Bearer ${secret}` };
};
const approves = (on: boolean, password = SAM.password) =>
  app.put('/api/phone/approvals', on ? { on, password } : { on });
// A browser after the password step, and what the server answered when it asked for the phone.
const passwordStep = async () => {
  const browser = yana.browser();
  const answer = await browser.post('/api/auth/sign-in/email', SAM);
  expect(answer.json.twoFactorRedirect).toBe(true);
  return browser;
};
const ask = async (browser: ReturnType<Yana['browser']>) =>
  (await browser.post('/api/sign-in/approval', {}, CHROME)).json.asked;
const check = (browser: ReturnType<Yana['browser']>, secret: string, trustDevice = false) =>
  browser.post('/api/sign-in/approval/check', { secret, trustDevice });
const signedIn = async (browser: ReturnType<Yana['browser']>) => (await browser.get('/api/me')).status === 200;

describe('a phone approves a sign-in', () => {
  it('asks no phone until the person turned it on there, with their password', async () => {
    const phone = await connectPhone();
    expect(await ask(await passwordStep())).toBeNull();
    expect((await approves(true, 'wrong horse 1')).status).toBe(400);
    expect((await app.get('/api/phone/approvals')).json).toEqual({ on: false });
    expect((await approves(true)).json).toEqual({ on: true });
    // It stays on when the app opens again and gets a new secret.
    const again = await connectPhone();
    expect((await app.get('/api/phone/approvals')).json).toEqual({ on: true });
    expect((await yana.browser().get('/api/phone/sign-in', phone)).status).toBe(401);
    expect((await yana.browser().get('/api/phone/sign-in', again)).json).toEqual({ ask: null });
  });

  it('signs the browser in after the right number, and only that browser', async () => {
    const phone = await connectPhone();
    await approves(true);
    pushes = [];
    const browser = await passwordStep();
    const asked = await ask(browser);
    const { ask: question } = (await yana.browser().get('/api/phone/sign-in', phone)).json;
    expect(question).toEqual({ id: expect.any(String), app: 'Chrome', system: 'Windows', address: '127.0.0.1' });
    // The push says neither whose sign-in it is nor the number.
    await vi.waitFor(() =>
      expect(pushes).toContainEqual({ token: 'sealed', message: { kind: 'sign_in', id: question.id } }),
    );
    expect((await check(browser, asked.secret)).json).toEqual({ state: 'waiting' });
    const answer = (number: string | null) =>
      yana.browser().post(`/api/phone/sign-in/${question.id}`, { number }, phone);
    expect((await answer('00')).json).toEqual({ result: 'wrong-number' });
    expect(await signedIn(browser)).toBe(false);
    expect((await answer(asked.number)).json).toEqual({ result: 'allowed' });
    expect((await check(browser, asked.secret)).json).toEqual({ state: 'allowed' });
    expect(await signedIn(browser)).toBe(true);
    // Once only.
    expect((await check(browser, asked.secret)).json).toEqual({ state: 'ended' });
    expect((await answer(asked.number)).json).toEqual({ result: 'ended' });
  });

  it('is no use to a browser that did not give the password', async () => {
    const phone = await connectPhone();
    await approves(true);
    expect((await yana.browser().post('/api/sign-in/approval')).status).toBe(401);
    const browser = await passwordStep();
    const asked = await ask(browser);
    const { ask: question } = (await yana.browser().get('/api/phone/sign-in', phone)).json;
    await yana.browser().post(`/api/phone/sign-in/${question.id}`, { number: asked.number }, phone);
    const thief = yana.browser();
    expect((await check(thief, asked.secret)).status).toBe(401);
    expect(await signedIn(thief)).toBe(false);
    // Two-step sign-in cannot be set up without an authenticator app.
    const enable = await app.post('/api/auth/two-factor/enable', { password: SAM.password, method: 'otp' });
    expect(enable.status).toBe(400);
    // Better Auth's own addresses for the one-time code are closed.
    expect((await browser.post('/api/auth/two-factor/send-otp')).status).toBe(404);
    expect((await browser.post('/api/auth/two-factor/verify-otp', { code: '123456' })).status).toBe(404);
  });

  it('does not ask again on a computer that is trusted', async () => {
    const phone = await connectPhone();
    await approves(true);
    const browser = await passwordStep();
    const asked = await ask(browser);
    const { ask: question } = (await yana.browser().get('/api/phone/sign-in', phone)).json;
    await yana.browser().post(`/api/phone/sign-in/${question.id}`, { number: asked.number }, phone);
    await check(browser, asked.secret, true);
    await browser.post('/api/auth/sign-out');
    expect(await signedIn(browser)).toBe(false);
    const again = await browser.post('/api/auth/sign-in/email', SAM);
    expect(again.json.twoFactorRedirect).toBeUndefined();
    expect(await signedIn(browser)).toBe(true);
  });

  it('refuses for good after "This wasn’t me", and leaves the phone alone for a while', async () => {
    const phone = await connectPhone();
    await approves(true);
    const browser = await passwordStep();
    const asked = await ask(browser);
    const { ask: question } = (await yana.browser().get('/api/phone/sign-in', phone)).json;
    const answered = await yana.browser().post(`/api/phone/sign-in/${question.id}`, { number: null }, phone);
    expect(answered.json).toEqual({ result: 'refused' });
    expect((await check(browser, asked.secret)).json).toEqual({ state: 'refused' });
    expect(await ask(await passwordStep())).toBeNull();
    expect(await signedIn(browser)).toBe(false);
  });
});

describe('a QR code signs a phone in', () => {
  const read = async (code: string) => {
    const phone = yana.browser();
    const answer = await phone.post('/api/sign-in/phone-link', { code }, { 'user-agent': 'Mozilla/5.0 (iPhone)' });
    return { phone, read: answer.json.read };
  };
  const linked = (phone: ReturnType<Yana['browser']>, secret: string) =>
    phone.post('/api/sign-in/phone-link/check', { secret });

  it('only when the computer that shows it allows the phone', async () => {
    expect((await yana.browser().post('/api/phone-links')).status).toBe(401);
    const { id, code, downloadUrl } = (await app.post('/api/phone-links')).json;
    expect(downloadUrl).toBe('https://yana-assistants.com/download');
    const { phone, read: mine } = await read(code);
    // Read once.
    expect((await read(code)).read).toBeNull();
    expect((await app.get(`/api/phone-links/${id}`)).json).toEqual({
      state: 'waiting',
      phone: { app: null, system: 'iPhone', number: mine.number },
    });
    expect((await linked(phone, mine.secret)).json).toEqual({ state: 'waiting' });
    expect(await signedIn(phone)).toBe(false);
    expect((await app.post(`/api/phone-links/${id}/answer`, { allow: true })).json).toEqual({ state: 'allowed' });
    expect((await linked(phone, mine.secret)).json).toEqual({ state: 'allowed' });
    expect(await signedIn(phone)).toBe(true);
    expect((await linked(yana.browser(), mine.secret)).json).toEqual({ state: 'ended' });
  });

  it('not when it is refused, too late, or of someone else', async () => {
    const refused = (await app.post('/api/phone-links')).json;
    const first = await read(refused.code);
    await app.post(`/api/phone-links/${refused.id}/answer`, { allow: false });
    expect((await linked(first.phone, first.read.secret)).json).toEqual({ state: 'refused' });
    expect(await signedIn(first.phone)).toBe(false);

    await app.post('/api/people', { name: 'Mira', email: 'mira@example.com', password: 'correct horse 2' });
    const mira = yana.browser();
    await mira.post('/api/auth/sign-in/email', { email: 'mira@example.com', password: 'correct horse 2' });
    const link = (await app.post('/api/phone-links')).json;
    const second = await read(link.code);
    await mira.post(`/api/phone-links/${link.id}/answer`, { allow: true });
    expect((await linked(second.phone, second.read.secret)).json).toEqual({ state: 'waiting' });

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 4 * 60_000 });
    await app.post(`/api/phone-links/${link.id}/answer`, { allow: true });
    expect((await linked(second.phone, second.read.secret)).json).toEqual({ state: 'ended' });
  });

  it('at the address that works from anywhere, when there is one that works now', async () => {
    const settings = yana.app.get(SettingsStore);
    const remote = yana.app.get(RemoteAccessService);
    const address = async () => (await app.post('/api/phone-links')).json.address;
    expect(await address()).toBeNull();

    await settings.update({ remote: { mode: 'custom', customUrl: 'https://yana.example.com' } });
    expect(await address()).toBe('https://yana.example.com');

    const id = crypto.randomUUID();
    const publicUrl = `https://connect-${id}.example.com`;
    const cloud = { installationId: id, publicUrl, tunnelUrl: 'https://connect.example.com' };
    await settings.update({ remote: { mode: 'cloud', cloud } });
    await settings.setSecret('cloud.credential', 'linked-server');
    // The tunnel is down.
    expect(await address()).toBeNull();

    Object.assign(remote, { status: { state: 'connected', installationId: id, publicUrl } });
    let enabled = true;
    let paused = false;
    const api = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({
        installation: { id, publicUrl, name: 'Home', enabled, createdAt: '2026-12-01T00:00:00Z' },
        usage: { usedBytes: 10, limitBytes: 1_000, resetAt: '2027-01-01T00:00:00Z', paused },
      }),
    );
    try {
      expect(await address()).toBe(publicUrl);
      paused = true;
      expect(await address()).toBeNull();
      paused = false;
      enabled = false;
      expect(await address()).toBeNull();
    } finally {
      api.mockRestore();
      Object.assign(remote, { status: { state: 'offline' } });
      await settings.setSecret('cloud.credential', null);
      await settings.update({ remote: null });
    }
  });
});

it('names a device by what it says of itself', () => {
  expect(deviceOf(CHROME['user-agent'])).toEqual({ app: 'Chrome', system: 'Windows' });
  expect(deviceOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/149 Electron/43 Safari/537')).toEqual({
    app: 'Yana Desktop',
    system: 'Mac',
  });
  expect(deviceOf('curl/8')).toEqual({ app: null, system: null });
});
