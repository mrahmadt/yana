import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let sent: string[];

// The interface's text is not needed here, and loading it would take seconds of the first test's time.
vi.mock('./i18n', () => ({ i18n: { t: (key: string) => key } }));
vi.mock('./i18n/said', () => ({ saidText: ({ message }: { message: string }) => message }));

// Each test loads the module again, as a page that has just been opened.
async function open() {
  vi.resetModules();
  return import('./api');
}

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  vi.stubGlobal('fetch', async (path: string) => {
    sent.push(path);
    return Response.json({});
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('sends one small read when a message is begun after five quiet minutes', async () => {
  const { warmUp } = await open();
  vi.advanceTimersByTime(5 * 60_000);
  warmUp();
  warmUp();
  expect(sent).toEqual(['/api/setup/status']);
});

it('sends nothing when a request went out in the last five minutes', async () => {
  const { api, warmUp } = await open();
  vi.advanceTimersByTime(6 * 60_000);
  await api('GET', '/api/assistants');
  vi.advanceTimersByTime(5 * 60_000 - 1);
  warmUp();
  expect(sent).toEqual(['/api/assistants']);
});

it('leaves a small read that fails unreported', async () => {
  const { warmUp } = await open();
  vi.advanceTimersByTime(5 * 60_000);
  vi.stubGlobal('fetch', async (path: string) => {
    sent.push(path);
    throw new TypeError('Failed to fetch');
  });
  warmUp();
  // An unhandled rejection fails the run.
  await vi.runAllTimersAsync();
  expect(sent).toEqual(['/api/setup/status']);
});

it('says in plain words that the server failed, and keeps its own words for the rest', async () => {
  const { api } = await open();
  const answer = (status: number, message: string) =>
    vi.stubGlobal('fetch', async () => Response.json({ message }, { status }));
  answer(500, 'Internal server error');
  await expect(api('GET', '/api/files')).rejects.toThrow('common.failed');
  answer(404, 'This assistant no longer exists');
  await expect(api('GET', '/api/files')).rejects.toThrow('This assistant no longer exists');
});
