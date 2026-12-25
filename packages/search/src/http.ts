import { type Said, say } from '@app/text';
import { engineInfo, type SearchEngineId } from './settings';

export type SearchResult = { title: string; url: string; snippet: string };

// The message is short plain English that is safe to show: it never holds a key or a response body.
export class SearchError extends Error {
  readonly engine: SearchEngineId;
  // The message with its key, for a common failure.
  readonly said: Said;

  constructor(engine: SearchEngineId, said: Said | string) {
    super(typeof said === 'string' ? said : said.message);
    this.said = typeof said === 'string' ? { message: said } : said;
    this.name = 'SearchError';
    this.engine = engine;
  }
}

// Not "bot", which DuckDuckGo answers with a challenge, and not "Mozilla/5.0", which Cloudflare refuses from a non-browser.
export const USER_AGENT = 'self-hosted-assistant/1.0 (reads web pages when a person asks)';
export const SEARCH_TIMEOUT_MS = 15_000;
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_SNIPPET_CHARS = 1000;

// What the statuses of an engine's answers mean, besides success.
export type Statuses = { busy: number[]; keyRefused: number[]; noCredit: number[] };
export const API_STATUSES: Statuses = { busy: [429], keyRefused: [401, 403], noCredit: [402] };

export const label = (engine: SearchEngineId) => engineInfo(engine).label;

export const failed = (engine: SearchEngineId) =>
  new SearchError(engine, `${label(engine)} gave an answer that could not be read.`);

export function statusError(engine: SearchEngineId, status: number, statuses: Statuses, keySent: boolean): SearchError {
  const name = label(engine);
  if (statuses.busy.includes(status)) {
    return new SearchError(engine, say('search.busy', { engine: name }));
  }
  if (keySent && statuses.keyRefused.includes(status)) {
    return new SearchError(engine, `${name} refused the API key.`);
  }
  if (statuses.noCredit.includes(status)) {
    return new SearchError(engine, `${name} says the account has no credit left.`);
  }
  return new SearchError(engine, `${name} answered with an error (HTTP ${status}).`);
}

export type Call = { engine: SearchEngineId; fetch: typeof fetch; signal: AbortSignal };

// Sends one request and reads its body as text. A request with a key follows no redirect, which would carry the key
// elsewhere.
export async function send(
  call: Call,
  url: string,
  init: RequestInit & { headers: Record<string, string> },
  opts: { statuses: Statuses; keySent: boolean },
): Promise<{ text: string; headers: Headers }> {
  const response = await call.fetch(url, {
    ...init,
    headers: { 'user-agent': USER_AGENT, ...init.headers },
    signal: call.signal,
    redirect: opts.keySent ? 'manual' : 'follow',
  });
  if (!response.ok || opts.statuses.busy.includes(response.status)) {
    await response.body?.cancel().catch(() => undefined);
    throw statusError(call.engine, response.status, opts.statuses, opts.keySent);
  }
  return { text: await readText(call.engine, response), headers: response.headers };
}

async function readText(engine: SearchEngineId, response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    return '';
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    size += chunk.value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw failed(engine);
    }
    chunks.push(chunk.value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks, size));
}

export function parseJson(engine: SearchEngineId, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw failed(engine);
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The objects of the list at `path` in a JSON answer, or null when no list is there.
export function recordsAt(answer: unknown, ...path: string[]): Record<string, unknown>[] | null {
  let value = answer;
  for (const key of path) {
    value = isRecord(value) ? value[key] : undefined;
  }
  return Array.isArray(value) ? value.filter(isRecord) : null;
}

const textOf = (value: unknown) => (typeof value === 'string' ? value : '');
const collapsed = (text: string) => text.replace(/\s+/g, ' ').trim();

function snippetOf(text: string): string {
  const snippet = collapsed(text);
  if (snippet.length <= MAX_SNIPPET_CHARS) {
    return snippet;
  }
  // Never cut between the two halves of a surrogate pair.
  const last = snippet.charCodeAt(MAX_SNIPPET_CHARS - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? MAX_SNIPPET_CHARS - 1 : MAX_SNIPPET_CHARS;
  return `${snippet.slice(0, end)}…`;
}

// Keeps http(s) results only, each address once, with whitespace collapsed and long snippets cut.
export function keptResults(found: Iterable<{ title?: unknown; url?: unknown; snippet?: unknown }>): SearchResult[] {
  const kept = new Map<string, SearchResult>();
  for (const result of found) {
    const url = URL.parse(textOf(result.url));
    if (url !== null && (url.protocol === 'http:' || url.protocol === 'https:') && !kept.has(url.href)) {
      kept.set(url.href, {
        title: collapsed(textOf(result.title)),
        url: url.href,
        snippet: snippetOf(textOf(result.snippet)),
      });
    }
  }
  return [...kept.values()];
}
