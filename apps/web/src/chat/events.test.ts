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

function listen(first: Response, check?: Response | Error) {
  let requests = 0;
  let opens = 0;
  let authRequired = false;
  let pause: AccessPause | null = null;
  vi.stubGlobal('fetch', async () => {
    requests++;
    if (requests === 2 && check) {
      if (check instanceof Error) throw check;
      return check;
    }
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
    onAuthRequired: () => {
      authRequired = true;
    },
  });
  return {
    stop,
    requests: () => requests,
    opens: () => opens,
    authRequired: () => authRequired,
    notice: (): AccessPause | null => pause,
  };
}

describe('remote chat events', () => {
  it('opens at the subscribed revision and falls back to a full refresh on an older server', async () => {
    const log: string[] = [];
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
      requests.push(new Headers(options.headers).get('chat-revision') ?? '');
      const message = 'data: {"type":"notices","assistantId":"a"}\n\n';
      return requests.length === 1
        ? new Response(`data: {"type":"ping","revision":"start"}\n\n${message}`, {
            headers: { 'chat-revision': 'ping' },
          })
        : new Response(message);
    });
    const stop = listenToChats({
      onOpen: (revision) => log.push(revision ?? 'refresh'),
      onEvent: (event) => log.push(event.type),
    });
    try {
      await vi.advanceTimersByTimeAsync(250);
      expect(log).toEqual(['start', 'notices', 'refresh', 'notices']);
      expect(requests).toEqual(['1', '1']);
    } finally {
      stop();
    }
  });

  it('marks a stream as renewed only after one of the same subscription was open, and still refreshes', async () => {
    const hints: string[] = [];
    const revisions: string[] = [];
    let opens = 0;
    let authRequired = 0;
    const answers = [
      () => new Response(null, { status: 503 }),
      () => new Response('data: {"type":"ping"}\n\n'),
      () => new Response(null, { status: 401 }),
      () => new Response('data: {"type":"ping"}\n\n'),
    ];
    vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
      const headers = new Headers(options.headers);
      hints.push(headers.get('chat-reconnect') ?? '');
      revisions.push(headers.get('chat-revision') ?? '');
      return answers[hints.length - 1]?.() ?? new Response('data: {"type":"ping"}\n\n');
    });
    const listener = {
      onOpen: () => {
        opens++;
      },
      onEvent: () => {},
      onAuthRequired: () => {
        authRequired++;
      },
    };
    const stop = listenToChats(listener);
    try {
      // An outage before the first stream opened does not count.
      await vi.advanceTimersByTimeAsync(2000);
      expect(hints).toEqual(['', '']);
      expect(opens).toBe(1);
      // The renewal is still checked: a lost sign-in ends this subscription.
      await vi.advanceTimersByTimeAsync(10_000);
      expect(hints).toEqual(['', '', '1']);
      expect(authRequired).toBe(1);
    } finally {
      stop();
    }
    const again = listenToChats(listener);
    try {
      await vi.advanceTimersByTimeAsync(250);
      expect(hints).toEqual(['', '', '1', '', '1']);
      expect(revisions).toEqual(['1', '1', '1', '1', '1']);
      expect(opens).toBe(3);
    } finally {
      again();
    }
  });

  it('keeps a pause on a renewed stream and renews again when it lifts', async () => {
    const hints: string[] = [];
    let pause: AccessPause | null = null;
    let opens = 0;
    vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
      hints.push(new Headers(options.headers).get('chat-reconnect') ?? '');
      return hints.length === 2 ? paused(10) : new Response('data: {"type":"ping"}\n\n');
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
    try {
      await vi.advanceTimersByTimeAsync(250);
      expect(hints).toEqual(['', '1']);
      expect(pause).not.toBeNull();
      expect(opens).toBe(1);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(hints).toEqual(['', '1', '1']);
      expect(opens).toBe(2);
    } finally {
      stop();
    }
  });

  it('refreshes before applying live data that overtook the opening ping', async () => {
    const log: string[] = [];
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response('data: {"type":"notices","assistantId":"a"}\n\ndata: {"type":"ping","revision":"late"}\n\n', {
          headers: { 'chat-revision': 'ping' },
        }),
    );
    const stop = listenToChats({
      onOpen: (revision) => log.push(revision ?? 'refresh'),
      onEvent: (event) => log.push(event.type),
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(log).toEqual(['refresh', 'notices']);
    } finally {
      stop();
    }
  });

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

  it('keeps the original reset deadline when a manual check fails offline', async () => {
    const stream = listen(paused(60), new Error('offline'));
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      stream.notice()?.retry();
      await vi.advanceTimersByTimeAsync(49_999);
      expect(stream.requests()).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(stream.opens()).toBe(1);
    } finally {
      stream.stop();
    }
  });

  it('allows another manual check after a temporary outage at zero allowance', async () => {
    const stream = listen(paused(), new Response(null, { status: 503 }));
    try {
      await vi.advanceTimersByTimeAsync(0);
      stream.notice()?.retry();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(stream.requests()).toBe(2);
      stream.notice()?.retry();
      await vi.advanceTimersByTimeAsync(0);
      expect(stream.opens()).toBe(1);
    } finally {
      stream.stop();
    }
  });

  it.each([401, 403])('rechecks sign-in if the resumed stream returns %i', async (status) => {
    const stream = listen(paused(10), new Response(null, { status }));
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(stream.authRequired()).toBe(true);
      expect(stream.opens()).toBe(0);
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
