import { say } from '@app/text';
import {
  API_STATUSES,
  type Call,
  failed,
  isRecord,
  keptResults,
  parseJson,
  recordsAt,
  SearchError,
  type SearchResult,
  type Statuses,
  send,
  statusError,
} from './http';
import type { SearchEngineId, SearchSettings } from './settings';

type Found = Array<{ title?: unknown; url?: unknown; snippet?: unknown }>;

// An engine with a JSON API that takes one request per search.
type JsonEngine = {
  statuses: Statuses;
  request(
    query: string,
    limit: number,
    key: string | null,
  ): { url: string; headers: Record<string, string>; body?: unknown };
  results(answer: unknown): Found | null;
};

const withStatuses = (more: Partial<Statuses>): Statuses => ({
  busy: [...API_STATUSES.busy, ...(more.busy ?? [])],
  keyRefused: [...API_STATUSES.keyRefused, ...(more.keyRefused ?? [])],
  noCredit: [...API_STATUSES.noCredit, ...(more.noCredit ?? [])],
});

const bearer = (key: string | null) => ({ authorization: `Bearer ${key ?? ''}` });

const joined = (texts: unknown) =>
  Array.isArray(texts) ? texts.filter((text) => typeof text === 'string').join(' ') : undefined;

// Brave refuses a query of more than 400 characters or 50 words with 422.
export function braveQuery(query: string): string {
  const words = query.trim().split(/\s+/).slice(0, 50).join(' ');
  if (words.length <= 400) {
    return words;
  }
  const last = words.charCodeAt(399);
  return words.slice(0, last >= 0xd800 && last <= 0xdbff ? 399 : 400);
}

export const KEENABLE_URL = 'https://api.keenable.ai/v1/search';
export const BRAVE_URL = 'https://api.search.brave.com/res/v1/web/search';
export const EXA_URL = 'https://api.exa.ai/search';
export const TAVILY_URL = 'https://api.tavily.com/search';
export const PERPLEXITY_URL = 'https://api.perplexity.ai/search';
export const FIRECRAWL_URL = 'https://api.firecrawl.dev/v2/search';
export const SERPER_URL = 'https://google.serper.dev/search';
export const PARALLEL_URL = 'https://mcp.parallel.ai/mcp';
export const DUCKDUCKGO_URL = 'https://html.duckduckgo.com/html/';

const JSON_ENGINES: Partial<Record<SearchEngineId, JsonEngine>> = {
  // Without a key Keenable takes searches at /public, with the app's name in X-Keenable-Title.
  keenable: {
    statuses: API_STATUSES,
    request: (query, limit, key) => {
      const headers: Record<string, string> = key === null ? { 'x-keenable-title': 'Yana' } : { 'x-api-key': key };
      return {
        url: key === null ? `${KEENABLE_URL}/public` : KEENABLE_URL,
        headers,
        body: { query, max_results: limit },
      };
    },
    results: (answer) => recordsAt(answer, 'results'),
  },
  // Brave also answers a refused key with 422, and takes GET.
  brave: {
    statuses: withStatuses({ keyRefused: [422] }),
    request: (query, limit, key) => ({
      url: `${BRAVE_URL}?${new URLSearchParams({ q: braveQuery(query), count: String(limit) })}`,
      headers: { 'x-subscription-token': key ?? '' },
    }),
    results: (answer) =>
      recordsAt(answer, 'web', 'results')?.map(({ title, url, description }) => ({
        title,
        url,
        snippet: description,
      })) ?? null,
  },
  // Exa's cheapest search, with short matching excerpts rather than page text.
  exa: {
    statuses: API_STATUSES,
    request: (query, limit, key) => ({
      url: EXA_URL,
      headers: { 'x-api-key': key ?? '' },
      body: { query, numResults: limit, type: 'lite', contents: { highlights: true } },
    }),
    results: (answer) =>
      recordsAt(answer, 'results')?.map(({ title, url, highlights, text }) => ({
        title,
        url,
        snippet: joined(highlights) ?? text,
      })) ?? null,
  },
  // Tavily answers 432 and 433 when the plan's credits or the pay-as-you-go limit run out.
  tavily: {
    statuses: withStatuses({ noCredit: [432, 433] }),
    request: (query, limit, key) => ({
      url: TAVILY_URL,
      headers: bearer(key),
      body: { query, max_results: limit, search_depth: 'basic' },
    }),
    results: (answer) =>
      recordsAt(answer, 'results')?.map(({ title, url, content }) => ({ title, url, snippet: content })) ?? null,
  },
  perplexity: {
    statuses: API_STATUSES,
    request: (query, limit, key) => ({
      url: PERPLEXITY_URL,
      headers: bearer(key),
      body: { query, max_results: limit },
    }),
    results: (answer) => recordsAt(answer, 'results'),
  },
  firecrawl: {
    statuses: API_STATUSES,
    request: (query, limit, key) => ({ url: FIRECRAWL_URL, headers: bearer(key), body: { query, limit } }),
    results: (answer) =>
      recordsAt(answer, 'data', 'web')?.map(({ title, url, description }) => ({ title, url, snippet: description })) ??
      null,
  },
  serper: {
    statuses: API_STATUSES,
    request: (query, limit, key) => ({
      url: SERPER_URL,
      headers: { 'x-api-key': key ?? '' },
      body: { q: query, num: limit },
    }),
    results: (answer) =>
      recordsAt(answer, 'organic')?.map(({ title, link, snippet }) => ({ title, url: link, snippet })) ?? null,
  },
};

async function searchJson(call: Call, spec: JsonEngine, query: string, limit: number, key: string | null) {
  const request = spec.request(query, limit, key);
  const hasBody = request.body !== undefined;
  const { text } = await send(
    call,
    request.url,
    {
      method: hasBody ? 'POST' : 'GET',
      headers: {
        accept: 'application/json',
        ...(hasBody && { 'content-type': 'application/json' }),
        ...request.headers,
      },
      body: hasBody ? JSON.stringify(request.body) : undefined,
    },
    { statuses: spec.statuses, keySent: key !== null },
  );
  const results = spec.results(parseJson(call.engine, text));
  if (results === null) {
    throw failed(call.engine);
  }
  return results;
}

// SearXNG must have json in `search.formats`. Its 403 (json not enabled) is a settings mistake, not a refused key.
async function searchSearxng(call: Call, baseUrl: string | null, query: string): Promise<Found> {
  const url = URL.parse(baseUrl ?? '');
  if (url === null) {
    throw new SearchError(call.engine, say('search.noAddress'));
  }
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/search`;
  url.search = new URLSearchParams({ q: query, format: 'json' }).toString();
  url.hash = '';
  // No Accept header: SearXNG's limiter turns away a request whose Accept does not take text/html.
  const { text } = await send(
    call,
    url.href,
    { method: 'GET', headers: {} },
    { statuses: { busy: [429], keyRefused: [], noCredit: [] }, keySent: false },
  );
  const results = recordsAt(parseJson(call.engine, text), 'results');
  if (results === null) {
    throw failed(call.engine);
  }
  return results.map(({ title, url, content }) => ({ title, url, snippet: content }));
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeHtml(html: string): string {
  return html.replace(/<[^>]*>/g, '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name.startsWith('#')) {
      const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : entity;
    }
    return ENTITIES[name.toLowerCase()] ?? entity;
  });
}

// A result links to DuckDuckGo's redirect, //duckduckgo.com/l/?uddg=<address>, or to the address itself.
function duckDuckGoAddress(href: string): string {
  const link = URL.parse(href, DUCKDUCKGO_URL);
  const onDuckDuckGo =
    link !== null && (link.hostname === 'duckduckgo.com' || link.hostname.endsWith('.duckduckgo.com'));
  return (onDuckDuckGo && link.pathname === '/l/' ? link.searchParams.get('uddg') : null) ?? href;
}

const RESULT_BLOCK = /<div\b[^>]*\bclass="([^"]*\bresult\b[^"]*)"/gi;
const TITLE_LINK = /<a\b([^>]*\bclass="[^"]*\bresult__a\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/i;
const SNIPPET = /<[a-z]+\b[^>]*\bclass="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td|span)>/i;
const HREF = /\bhref="([^"]*)"/i;

// Reads DuckDuckGo's plain HTML page. 'busy' is its bot challenge (anomaly-modal). A page with neither a result block
// nor the results container is 'unknown': DuckDuckGo changed its page, and reading it as "no results" would mislead.
export function parseDuckDuckGo(html: string): Found | 'busy' | 'unknown' {
  if (html.includes('anomaly-modal')) {
    return 'busy';
  }
  const blocks = [...html.matchAll(RESULT_BLOCK)];
  if (blocks.length === 0 && !/\bid="links"|\bclass="results\b/.test(html)) {
    return 'unknown';
  }
  const found: Found = [];
  blocks.forEach((block, index) => {
    if (block[1]?.includes('result--ad')) {
      return;
    }
    const chunk = html.slice(block.index, blocks[index + 1]?.index ?? html.length);
    const link = TITLE_LINK.exec(chunk);
    const href = link?.[1] === undefined ? undefined : HREF.exec(link[1])?.[1];
    if (link === null || href === undefined) {
      return;
    }
    found.push({
      title: decodeHtml(link[2] ?? ''),
      url: duckDuckGoAddress(decodeHtml(href)),
      snippet: decodeHtml(SNIPPET.exec(chunk)?.[1] ?? ''),
    });
  });
  return found;
}

// DuckDuckGo answers 202 with a challenge when it takes the request for a bot's.
const DUCKDUCKGO_STATUSES: Statuses = { busy: [202], keyRefused: [], noCredit: [] };

async function searchDuckDuckGo(call: Call, query: string): Promise<Found> {
  const { text } = await send(
    call,
    DUCKDUCKGO_URL,
    {
      method: 'POST',
      headers: { accept: 'text/html', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ q: query }).toString(),
    },
    { statuses: DUCKDUCKGO_STATUSES, keySent: false },
  );
  const results = parseDuckDuckGo(text);
  if (results === 'busy') {
    throw statusError(call.engine, 202, DUCKDUCKGO_STATUSES, false);
  }
  if (results === 'unknown') {
    throw failed(call.engine);
  }
  return results;
}

export const MCP_PROTOCOL_VERSION = '2025-06-18';

// The JSON-RPC messages of an MCP answer: each `data:` event of an event stream, or the JSON body.
export function jsonRpcMessages(body: string, contentType: string | null): unknown[] {
  const parsed = (text: string) => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return undefined;
    }
  };
  if (contentType?.toLowerCase().includes('text/event-stream')) {
    return body
      .split(/\r?\n\r?\n/)
      .map((event) =>
        event
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice('data:'.length).replace(/^ /, ''))
          .join('\n'),
      )
      .map(parsed)
      .filter((message) => message !== undefined);
  }
  const answer = parsed(body);
  return answer === undefined ? [] : Array.isArray(answer) ? answer : [answer];
}

// Parallel's free web_search is a tool on its MCP server: open a session, say it is ready, then call the tool.
async function searchParallel(call: Call, query: string, key: string | null): Promise<Found> {
  const post = async (headers: Record<string, string>, message: unknown) => {
    const { text, headers: answerHeaders } = await send(
      call,
      PARALLEL_URL,
      { method: 'POST', headers, body: JSON.stringify(message) },
      { statuses: API_STATUSES, keySent: key !== null },
    );
    return {
      messages: jsonRpcMessages(text, answerHeaders.get('content-type')),
      session: answerHeaders.get('mcp-session-id'),
    };
  };
  const resultOf = (messages: unknown[], id: number) => {
    const response = messages.find((message) => isRecord(message) && message.id === id);
    if (!isRecord(response) || !isRecord(response.result)) {
      throw failed(call.engine);
    }
    return response.result;
  };
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...(key !== null && bearer(key)),
  };
  const opened = await post(headers, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'Yana', version: '1.0' } },
  });
  const { protocolVersion } = resultOf(opened.messages, 1);
  const session = {
    ...headers,
    ...(opened.session !== null && { 'mcp-session-id': opened.session }),
    'mcp-protocol-version': typeof protocolVersion === 'string' ? protocolVersion : MCP_PROTOCOL_VERSION,
  };
  await post(session, { jsonrpc: '2.0', method: 'notifications/initialized' });
  const called = await post(session, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'web_search', arguments: { objective: query, search_queries: [query] } },
  });
  const result = resultOf(called.messages, 2);
  let records = result.isError === true ? null : recordsAt(result.structuredContent, 'results');
  if (records === null && result.isError !== true && Array.isArray(result.content)) {
    const [first] = result.content;
    records =
      isRecord(first) && typeof first.text === 'string'
        ? recordsAt(parseJson(call.engine, first.text), 'results')
        : null;
  }
  if (records === null) {
    throw failed(call.engine);
  }
  return records.map(({ title, url, excerpts }) => ({ title, url, snippet: joined(excerpts) ?? '' }));
}

// Searches one engine. Settings are assumed valid (see SearchSettingsSchema).
export async function searchEngine(
  call: Call,
  settings: SearchSettings,
  query: string,
  limit: number,
): Promise<SearchResult[]> {
  const key = settings.keys[call.engine] || null;
  let found: Found;
  if (call.engine === 'duckduckgo') {
    found = await searchDuckDuckGo(call, query);
  } else if (call.engine === 'searxng') {
    found = await searchSearxng(call, settings.searxngUrl, query);
  } else if (call.engine === 'parallel') {
    found = await searchParallel(call, query, key);
  } else {
    const spec = JSON_ENGINES[call.engine];
    if (spec === undefined) {
      throw failed(call.engine);
    }
    found = await searchJson(call, spec, query, limit, key);
  }
  return keptResults(found).slice(0, limit);
}
