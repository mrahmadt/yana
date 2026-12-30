import { beforeEach, expect, it, vi } from 'vitest';
import { forgetWatch, watchBridge } from './watch-link';

const server = 'https://yana.example:8443';
const grant = {
  person: 'one',
  link: 'ec8c29e3-9aac-4313-bc50-7391c95ea3cc',
  token: 'watch-only',
  removalKey: 'r'.repeat(43),
};
const other = '0a8fb09a-7768-496d-a471-1180bd25eb52';
const { device, platform, app, kept, remove } = vi.hoisted(() => ({
  remove: vi.fn(async () => ({ status: 204 })),
  device: {
    state: vi.fn(async () => 'reachable'),
    pair: vi.fn(async () => true),
    clear: vi.fn(async () => {}),
    addListener: vi.fn((_event: string, _tell: () => void) => ({ remove() {} })),
  },
  platform: { OS: 'ios', isPad: false },
  app: {
    currentState: 'active',
    addEventListener: vi.fn((_event: string, _tell: (state: string) => void) => ({ remove() {} })),
  },
  kept: new Map<string, string>(),
}));
vi.mock('expo', () => ({ requireOptionalNativeModule: () => device }));
vi.mock('expo/fetch', () => ({ fetch: remove }));
vi.mock('react-native', () => ({ Platform: platform, AppState: app }));
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => kept.set(key, value),
}));
vi.mock('./language', () => ({ shownLanguage: () => 'ar' }));
vi.mock('./phone', () => ({ readPhone: async () => ({ server, secret: 'phone-only' }) }));

beforeEach(() => {
  vi.clearAllMocks();
  kept.clear();
  app.currentState = 'active';
  platform.OS = 'ios';
  platform.isPad = false;
  device.state.mockResolvedValue('reachable');
});

function phone(origin = server) {
  const watch = watchBridge(origin);
  if (!watch) throw new Error('Missing iPhone bridge');
  const notify = vi.fn();
  const close = watch.open(notify);
  watch.registered(grant.person);
  return { watch, notify, close };
}

it('offers setup only on a paired iPhone and refuses to send anything over an insecure address', async () => {
  platform.OS = 'android';
  expect(watchBridge(server)).toBeNull();
  platform.OS = 'ios';
  platform.isPad = true;
  expect(watchBridge(server)).toBeNull();
  platform.isPad = false;
  const insecure = phone('http://yana.example').watch;
  expect(await insecure.call('watch-status')).toBe('insecure');
  expect(await insecure.call('watch-pair', grant)).toBe(false);
  expect(await insecure.call('watch-link')).toBeNull();
  device.state.mockResolvedValue('none');
  const { watch } = phone();
  expect(await watch.call('watch-status')).toBe('unsupported');
  device.state.mockResolvedValue('paired');
  expect(await watch.call('watch-status')).toBe('available');
  expect(await watch.call('watch-pair', grant)).toBe(false);
  expect(device.pair).not.toHaveBeenCalled();
});

it('hands only this account’s Watch grant, configured origin and language to the Watch and waits for its reply', async () => {
  const { watch } = phone();
  for (const args of [
    null,
    { ...grant, link: 'x' },
    { ...grant, person: 'two' },
    { ...grant, token: 'phone-only' },
    { ...grant, removalKey: undefined },
    { ...grant, removalKey: 'phone-only' },
    { ...grant, token: 'bad token' },
  ]) {
    expect(await watch.call('watch-pair', args)).toBe(false);
  }
  expect(device.pair).not.toHaveBeenCalled();
  const ack = Promise.withResolvers<boolean>();
  device.pair.mockReturnValueOnce(ack.promise);
  const result = watch.call('watch-pair', {
    ...grant,
    server: 'https://other.example',
    language: 'es',
    secret: 'phone-only',
  });
  await vi.waitFor(() => expect(device.pair).toHaveBeenCalledWith(server, 'ar', grant.link, grant.token, grant.person));
  expect(await watch.call('watch-link', 'one')).toBeNull();
  ack.resolve(true);
  expect(await result).toBe(true);
  expect([...kept.values()].map((data) => JSON.parse(data))).toEqual([
    { server, person: 'one', link: grant.link, removalKey: grant.removalKey },
  ]);
  expect(await watch.call('watch-link', 'one')).toBe(grant.link);
  expect(await watch.call('watch-link', 'two')).toBeNull();
});

it('keeps a link through re-registration but clears only that link on disconnect, sign-out or a change of server', async () => {
  const { watch } = phone();
  await watch.call('watch-pair', grant);
  watch.registered('one');
  expect(await watch.call('watch-clear', { link: other, revoked: true })).toBeNull();
  expect(device.clear).not.toHaveBeenCalled();
  expect(await watch.call('watch-link', 'one')).toBe(grant.link);
  expect(await watch.call('watch-clear', { link: grant.link, revoked: true })).toBeNull();
  expect(remove).not.toHaveBeenCalled();
  expect(device.clear).toHaveBeenCalledWith(grant.link);
  expect(await watch.call('watch-link', 'one')).toBeNull();
  await watch.call('watch-pair', grant);
  watch.leave();
  expect(device.clear).toHaveBeenCalledTimes(2);
  expect(await watch.call('watch-pair', grant)).toBe(false);
  watch.registered('one');
  await watch.call('watch-pair', grant);
  forgetWatch();
  expect(device.clear).toHaveBeenCalledTimes(3);
  expect(await watch.call('watch-link', 'one')).toBeNull();
});

it('recovers only the same account’s link before registration, even with the Watch out of range', async () => {
  const first = phone();
  await first.watch.call('watch-pair', grant);
  first.close();
  device.state.mockResolvedValue('none');
  const { watch } = phone();
  watch.started();
  expect(await watch.call('watch-link', 'one')).toBe(grant.link);
  expect(await watch.call('watch-link', 'two')).toBeNull();
  watch.registered('two');
  expect(await watch.call('watch-link', 'one')).toBeNull();
  expect(device.clear).toHaveBeenCalledWith(grant.link);
  expect(remove).toHaveBeenCalledOnce();
  expect(await watch.call('watch-pair', grant)).toBe(false);
});

it('retries offline sign-out after restart only at the saved HTTPS origin without cookies or redirects', async () => {
  const first = phone();
  await first.watch.call('watch-pair', grant);
  remove.mockRejectedValueOnce(new Error('Offline'));
  first.watch.leave();
  first.close();
  await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce());
  expect(await first.watch.call('watch-link', 'one')).toBe(false);
  phone('https://new.example');
  await vi.waitFor(() => expect(remove).toHaveBeenCalledTimes(2));
  for (const call of remove.mock.calls)
    expect(call).toEqual([
      `${server}/api/phone/watch/${grant.link}`,
      expect.objectContaining({
        method: 'DELETE',
        credentials: 'omit',
        redirect: 'error',
        headers: { authorization: `Bearer ${grant.removalKey}` },
      }),
    ]);
  expect([...kept.values()].join('')).not.toContain(grant.removalKey);
});

it('keeps an unsuccessful Disconnect for retry without removing a later pairing', async () => {
  const { watch, close } = phone();
  await watch.call('watch-pair', grant);
  remove.mockResolvedValueOnce({ status: 503 });
  await watch.call('watch-clear', { link: grant.link, revoked: false });
  expect(await watch.call('watch-link', 'one')).toBeNull();
  expect(await watch.call('watch-pair', { ...grant, link: other, removalKey: 's'.repeat(43) })).toBe(true);
  close();
  const fresh = phone();
  expect(await fresh.watch.call('watch-link', 'one')).toBe(other);
  expect(remove).toHaveBeenCalledTimes(2);
  expect(remove).toHaveBeenLastCalledWith(`${server}/api/phone/watch/${grant.link}`, expect.anything());
  expect(device.clear).toHaveBeenCalledExactlyOnceWith(grant.link);
});

it('revokes the previous pairing by its own key when the iPhone receives a replacement', async () => {
  const { watch } = phone();
  await watch.call('watch-pair', grant);
  expect(await watch.call('watch-pair', { ...grant, link: other, removalKey: 's'.repeat(43) })).toBe(true);
  expect(remove).toHaveBeenCalledExactlyOnceWith(
    `${server}/api/phone/watch/${grant.link}`,
    expect.objectContaining({
      headers: { authorization: `Bearer ${grant.removalKey}` },
    }),
  );
  expect(await watch.call('watch-link', 'one')).toBe(other);
});

it('cannot restore a cancelled pairing with a late acknowledgement', async () => {
  const { watch } = phone();
  const ack = Promise.withResolvers<boolean>();
  device.pair.mockReturnValueOnce(ack.promise);
  const paired = watch.call('watch-pair', grant);
  await vi.waitFor(() => expect(device.pair).toHaveBeenCalledOnce());
  watch.leave();
  expect(device.clear).toHaveBeenCalledWith(grant.link);
  ack.resolve(true);
  expect(await paired).toBe(false);
  watch.registered('one');
  expect(await watch.call('watch-link', 'one')).toBeNull();
});

it('does not deliver a revoked grant even if the Watch becomes reachable after cancellation', async () => {
  const { watch } = phone();
  const state = Promise.withResolvers<string>();
  device.state.mockReturnValueOnce(state.promise);
  const pairing = watch.call('watch-pair', grant);
  await watch.call('watch-clear', { link: grant.link, revoked: true });
  state.resolve('reachable');
  expect(await pairing).toBe(false);
  expect(device.pair).not.toHaveBeenCalled();
});

it('can reconnect after a timeout without letting a late acknowledgement replace the next link', async () => {
  const { watch } = phone();
  const ack = Promise.withResolvers<boolean>();
  device.pair.mockReturnValueOnce(ack.promise);
  const first = watch.call('watch-pair', grant);
  await vi.waitFor(() => expect(device.pair).toHaveBeenCalledOnce());
  await watch.call('watch-clear', { link: grant.link, revoked: true });
  expect(await watch.call('watch-pair', { ...grant, link: other, token: 'new' })).toBe(true);
  ack.resolve(true);
  expect(await first).toBe(false);
  expect(await watch.call('watch-link', 'one')).toBe(other);
  expect(device.clear).toHaveBeenCalledExactlyOnceWith(grant.link);
});

it('allows the same account to recover management across reload and background without re-pairing', async () => {
  const { watch } = phone();
  await watch.call('watch-pair', grant);
  watch.started();
  expect(await watch.call('watch-pair', grant)).toBe(false);
  watch.registered('one');
  const change = app.addEventListener.mock.calls[0]?.[1];
  change?.('background');
  change?.('active');
  expect(await watch.call('watch-link', 'one')).toBe(grant.link);
  expect(device.pair).toHaveBeenCalledOnce();
  expect(remove).not.toHaveBeenCalled();
});

it('clears an uncertain delivery and never returns an error or a token to the page', async () => {
  const { watch } = phone();
  device.pair.mockRejectedValueOnce(new Error('Missing acknowledgement'));
  expect(await watch.call('watch-pair', grant)).toBe(false);
  expect(device.clear).toHaveBeenCalledWith(grant.link);
  expect(await watch.call('watch-link', 'one')).toBeNull();
  expect(await watch.call('watch-pair', grant)).toBe(true);
  expect(await watch.call('watch-link', 'one')).toBe(grant.link);
});

it('does not pair, return a link or notify under the lock or in the background, and tells the page on unlock', async () => {
  const { watch, notify, close } = phone();
  await watch.call('watch-pair', grant);
  const reachable = device.addListener.mock.calls[0]?.[1];
  notify.mockClear();
  app.currentState = 'background';
  reachable?.();
  expect(await watch.call('watch-pair', grant)).toBe(false);
  expect(await watch.call('watch-link', 'one')).toBe(false);
  close();
  app.currentState = 'active';
  reachable?.();
  expect(await watch.call('watch-pair', grant)).toBe(false);
  expect(await watch.call('watch-link', 'one')).toBe(false);
  expect(notify).not.toHaveBeenCalled();
  watch.open(notify);
  await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
  reachable?.();
  device.addListener.mock.calls.at(-1)?.[1]();
  expect(notify).toHaveBeenCalledTimes(2);
  expect(device.pair).toHaveBeenCalledOnce();
});

it('notifies an already open Settings page on unlock after missing registration, even out of range', async () => {
  const { watch, close } = phone();
  await watch.call('watch-pair', grant);
  close();
  device.state.mockResolvedValue('none');
  expect(await watch.call('watch-link', 'one')).toBe(false);
  const notify = vi.fn();
  watch.open(notify);
  await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
  expect(await watch.call('watch-link', 'one')).toBe(grant.link);
});
