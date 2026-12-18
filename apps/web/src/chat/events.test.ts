import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { startI18n } from '../i18n';
import { type AccessPause, listenToChats } from './events';

beforeAll(() => startI18n(['en']));
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const paused = (seconds?: number) =>
  Response.json(
    { error: 'remote_access_paused', resetAt: '2030-02-01T00:00:00.000Z' },
    { status: 503, headers: seconds ? { 'retry-after': String(seconds) } : {} },
  );

function listen(first: Response) {
  let requests = 0;
  let opens = 0;
  let pause: AccessPause | null = null;
  vi.stubGlobal('fetch', async () => {
    requests++;
    return requests === 1 ? first : new Response('data: {"type":"ping"}\n\n');
  });
  const stop = listenToChats({
    onOpen: () => {
      opens++;
    },
    onEvent: () => {},
    onPause: (state) => {
      pause = state;
    },
  });
  return {
    stop,
    requests: () => requests,
    opens: () => opens,
    notice: (): AccessPause | null => pause,
  };
}

describe('remote chat events', () => {
  it('waits until the advertised reset even when it is more than a timer can hold', async () => {
    const month = 30 * 24 * 60 * 60;
    const stream = listen(paused(month));
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(stream.requests()).toBe(1);
      expect(stream.notice()?.message).toMatch(/monthly allowance/i);
      await vi.advanceTimersByTimeAsync(month * 1000 - 10_001);
      expect(stream.requests()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(stream.opens()).toBe(1);
    } finally {
      stream.stop();
    }
  });

  it('offers a manual check at zero allowance without promising an automatic restart', async () => {
    const stream = listen(paused());
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(stream.requests()).toBe(1);
      expect(stream.notice()?.message).toContain('0 GB');
      stream.notice()?.retry();
      await vi.advanceTimersByTimeAsync(0);
      expect(stream.opens()).toBe(1);
    } finally {
      stream.stop();
    }
  });

  it('leaves no retry or stale action after the last listener goes away', async () => {
    const stream = listen(paused(10));
    await vi.advanceTimersByTimeAsync(0);
    const notice = stream.notice();
    stream.stop();
    expect(notice).not.toBeNull();
    notice?.retry();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(stream.requests()).toBe(1);
  });

  it('still reconnects after a temporary outage', async () => {
    const stream = listen(
      Response.json({ error: 'remote_access_unavailable' }, { status: 503, headers: { 'retry-after': '1' } }),
    );
    try {
      await vi.advanceTimersByTimeAsync(2000);
      expect(stream.opens()).toBe(1);
      expect(stream.notice()).toBeNull();
    } finally {
      stream.stop();
    }
  });

  it('explains a paused connection on ordinary API calls too', async () => {
    vi.stubGlobal('sessionStorage', { getItem: () => null });
    vi.stubGlobal('fetch', async () => paused(300));
    await expect(api('GET', '/api/me')).rejects.toThrow(/monthly allowance/i);
  });
});
