import { afterEach, expect, it, vi } from 'vitest';
import { lastChat, openLastChat } from './start';

const CHAT = '/s/30802dac-9877-4a4b-b1f4-2958594dad82/a/47649849-b74b-49d2-bb48-8a06400b89b9';

function page(address: string, phone = true) {
  const kept = new Map<string, string>();
  const replaceState = vi.fn();
  vi.stubGlobal('window', phone ? { yanaPhone: {} } : {});
  vi.stubGlobal('location', new URL(address, 'http://yana.test'));
  vi.stubGlobal('history', { replaceState });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
    removeItem: (key: string) => kept.delete(key),
  });
  return replaceState;
}
afterEach(() => vi.unstubAllGlobals());

it('starts the phone app on the chat that was open last', () => {
  const opened = page('/');
  lastChat.see(CHAT);
  lastChat.see(`${CHAT}/files`);
  lastChat.see('/settings');
  openLastChat();
  expect(opened).toHaveBeenCalledExactlyOnceWith(null, '', CHAT);
});

it('leaves an address that the app was told to open, and a chat that is gone', () => {
  const led = page('/sign-in?code=1');
  lastChat.see(CHAT);
  openLastChat();
  expect(led).not.toHaveBeenCalled();
  const gone = page('/');
  lastChat.see(CHAT);
  lastChat.forget(CHAT);
  openLastChat();
  expect(gone).not.toHaveBeenCalled();
});

it('changes nothing in a browser', () => {
  const opened = page('/', false);
  lastChat.see(CHAT);
  openLastChat();
  expect(opened).not.toHaveBeenCalled();
});
