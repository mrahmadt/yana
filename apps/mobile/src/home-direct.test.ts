import { beforeEach, expect, it, vi } from 'vitest';
import { acceptHome } from './home-direct';

const native = vi.hoisted(() => ({ setPin: vi.fn(async () => {}), clearPin: vi.fn(async () => {}) }));
vi.mock('expo', () => ({ requireNativeModule: () => native }));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

const KEY = 'ab'.repeat(32);

beforeEach(() => vi.clearAllMocks());

it('answers once the web view accepts the certificate', async () => {
  let done = () => {};
  native.setPin.mockReturnValueOnce(new Promise<void>((resolve) => (done = resolve)));
  const answered = vi.fn();
  const answer = acceptHome({ url: 'https://192.168.1.10:3443', key: KEY }).then(answered);
  await new Promise((resolve) => setTimeout(resolve));
  expect(native.setPin).toHaveBeenCalledWith('192.168.1.10', 3443, KEY);
  expect(answered).not.toHaveBeenCalled();
  done();
  await answer;
  expect(answered).toHaveBeenCalledWith(null);
  expect(native.clearPin).not.toHaveBeenCalled();
});

it('clears the certificate for none and for one that it refuses, and answers all the same', async () => {
  for (const args of [null, undefined, 'x', { url: 'https://8.8.8.8:3443', key: KEY }]) {
    native.clearPin.mockClear();
    expect(await acceptHome(args)).toBeNull();
    expect(native.clearPin).toHaveBeenCalledOnce();
  }
  expect(native.setPin).not.toHaveBeenCalled();
});
