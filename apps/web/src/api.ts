// Calls to Yana Server. Errors carry the server's message, which is written for people, in their language.
import type { Said } from '@app/text';
import { directWay, fetchDirect } from './direct';
import { i18n } from './i18n';
import { saidText } from './i18n/said';
import { askAi } from './phone/ai-ask';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    // What the server calls this refusal, where the page does more than show its words.
    readonly code?: string,
  ) {
    super(message);
  }
}

// Only a monthly pause has a Retry-After. With a zero allowance an admin must restore access first.
export function remotePause(response: Response, code: unknown) {
  if (response.status !== 503 || code !== 'remote_access_paused') return null;
  const seconds = Number(response.headers.get('retry-after'));
  const retryMs = seconds > 0 && Number.isFinite(seconds) ? seconds * 1000 : null;
  const message = retryMs ? i18n.t('setup.remote.connected.paused') : i18n.t('setup.remote.connected.noAllowance');
  return { message, retryMs };
}

const SETUP_TOKEN_KEY = 'yana.setupToken';

// The token of the one-time setup link, kept for this browser tab until the admin account exists.
export const setupToken = {
  get: () => sessionStorage.getItem(SETUP_TOKEN_KEY),
  set: (token: string) => sessionStorage.setItem(SETUP_TOKEN_KEY, token),
  clear: () => sessionStorage.removeItem(SETUP_TOKEN_KEY),
};

// Yana Cloud closes a remote channel six minutes after its last request, and the next request waits for a new one.
// A small read as the person begins a message opens one before Send. On the local network it costs one short answer, and
// a message that goes straight to the server at home needs none.
const QUIET_MS = 5 * 60_000;
let lastRequest = Date.now();

export function warmUp() {
  if (directWay('/api/chats') || Date.now() - lastRequest < QUIET_MS) return;
  lastRequest = Date.now();
  void fetch('/api/setup/status', { credentials: 'same-origin' }).catch(() => {});
}

// Stops what would go to an AI company that the person has not allowed.
export async function aiOrStop() {
  if ((await askAi()) === false) throw new ApiError(i18n.t('mobile.ai.refused'), 0);
}

// What sends the person's words to an AI at once, apart from a message (chat-view.tsx), a recording (voice-typing.tsx)
// and a file (files.tsx): writing with AI, a reply tried again or continued, and an answer to an assistant's question.
const TO_AI =
  /^\/api\/(assistants\/draft|me\/about-you\/help|chats\/[^/]+\/messages\/[^/]+\/(retry|continue)|approvals\/[^/]+\/question)$/;

// `body`: sent as JSON, or as it is when it is a file (with `headers` saying what it is).
async function request(
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  if (TO_AI.test(path)) await aiOrStop();
  const raw = body instanceof Blob;
  const headers: Record<string, string> = { ...extraHeaders };
  if (body !== undefined && !raw) headers['content-type'] = 'application/json';
  const token = setupToken.get();
  if (token) headers['x-setup-token'] = token;
  const init = { method, headers, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) };
  let response: Response | null;
  try {
    // The setup link's token goes only to the page's own address.
    const way = token ? null : directWay(path);
    response = way && (await fetchDirect(way, path, init));
    if (!response) {
      lastRequest = Date.now();
      response = await fetch(path, { ...init, credentials: 'same-origin' });
    }
  } catch {
    throw new ApiError(i18n.t('api.unreachable'), 0);
  }
  if (!response.ok) {
    let message: string = i18n.t('common.failed');
    let code: string | undefined;
    try {
      const data = (await response.json()) as Omit<Said, 'message'> & { message?: string | string[]; error?: unknown };
      if (typeof data.error === 'string') code = data.error;
      const text = Array.isArray(data.message) ? data.message[0] : data.message;
      // The server's own words for a fault it did not expect say nothing to a person.
      const known = text === 'Internal server error' ? undefined : text;
      message = remotePause(response, data.error)?.message ?? (known ? saidText({ ...data, message: known }) : message);
    } catch {}
    throw new ApiError(message, response.status, code);
  }
  return response;
}

export async function api<T = void>(
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const response = await request(method, path, body, extraHeaders);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

// Keep the revision with the actual successful result. An older response, a cancelled load or a
// locally edited list cannot stamp a different cache entry. No data is retained by this map.
const revisions = new WeakMap<object, string>();

export async function chatSnapshot<T extends object>(
  path: string,
  prepare?: (data: T) => T,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const response = await request('GET', path, undefined, { 'chat-revision': '1', ...extraHeaders });
  const data = (await response.json()) as T;
  const result = prepare ? prepare(data) : data;
  const revision = response.headers.get('chat-revision');
  if (revision) revisions.set(result, revision);
  return result;
}

export function snapshotRevision(data: unknown) {
  return data && typeof data === 'object' ? revisions.get(data) : undefined;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : i18n.t('common.failed');
}
