import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseDuckDuckGo } from './engines';
import { SearchError, type SearchSettings, search, testSearch } from './index';

type Sent = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
  redirect: string;
};

// A fetch that records each request and answers with the next of `answers`.
function stubFetch(...answers: Array<Response | (() => Response | Promise<Response>)>) {
  const sent: Sent[] = [];
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === 'string' ? init.body : undefined,
      redirect: init?.redirect ?? 'follow',
    });
    const answer = answers.shift();
    if (answer === undefined) {
      throw new Error('unexpected request');
    }
    return typeof answer === 'function' ? answer() : answer;
  }) as unknown as typeof globalThis.fetch;
  return { fetch, sent };
}

const json = (body: unknown, init?: ResponseInit) =>
  new Response(JSON.stringify(body), { ...init, headers: { 'content-type': 'application/json' } });

const settings = (more: Partial<SearchSettings>): SearchSettings => ({
  engine: 'duckduckgo',
  backupEngine: null,
  searxngUrl: null,
  keys: {},
  useModelSearch: false,
  ...more,
});

const DDG_PAGE = `<html><body><div id="links" class="results">
<div class="result results_links results_links_deep result--ad"><h2 class="result__title">
<a class="result__a" href="https://ads.example/">An ad</a></h2></div>
<div class="result results_links results_links_deep web-result ">
  <div class="links_main links_deep result__body">
    <h2 class="result__title"><a rel="nofollow" class="result__a"
      href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fyana.example%2Fdocs&amp;rut=abc">Yana <b>assistant</b> docs</a></h2>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=x">Your company&#x27;s   <b>assistant</b> &amp; more</a>
  </div>
</div>
<div class="result results_links web-result "><h2 class="result__title">
<a class="result__a" href="https://second.example/page">Second</a></h2></div>
</div></body></html>`;

afterEach(() => {
  vi.useRealTimers();
});

describe('DuckDuckGo', () => {
  it('posts the query as a form and reads the results, skipping ads', async () => {
    const { fetch, sent } = stubFetch(new Response(DDG_PAGE, { headers: { 'content-type': 'text/html' } }));
    const found = await search(settings({}), 'yana assistant', { fetch });
    expect(sent[0]).toMatchObject({
      url: 'https://html.duckduckgo.com/html/',
      method: 'POST',
      body: 'q=yana+assistant',
    });
    expect(sent[0]?.headers['user-agent']).not.toMatch(/bot|Mozilla/i);
    expect(found).toEqual({
      engine: 'duckduckgo',
      usedBackup: false,
      results: [
        { title: 'Yana assistant docs', url: 'https://yana.example/docs', snippet: "Your company's assistant & more" },
        { title: 'Second', url: 'https://second.example/page', snippet: '' },
      ],
    });
  });

  it('treats the bot challenge as busy and an unknown page as a failure', async () => {
    expect(parseDuckDuckGo('<div class="anomaly-modal__title">x</div>')).toBe('busy');
    expect(parseDuckDuckGo('<html><body>Something else</body></html>')).toBe('unknown');
    expect(parseDuckDuckGo('<div id="links" class="results"></div>')).toEqual([]);
    const { fetch } = stubFetch(new Response('<div class="anomaly-modal">'));
    await expect(search(settings({}), 'q', { fetch })).rejects.toThrow('DuckDuckGo is busy or over its limit.');
  });
});

describe('SearXNG', () => {
  it('asks <url>/search in JSON and reads its results', async () => {
    const { fetch, sent } = stubFetch(
      json({
        results: [
          { title: 'One', url: 'https://one.example/', content: 'first' },
          { title: 'Dup', url: 'https://one.example/', content: 'again' },
          { title: 'Bad', url: 'javascript:alert(1)', content: 'no' },
        ],
      }),
    );
    const found = await search(settings({ engine: 'searxng', searxngUrl: 'http://search.lan:8080/sx/' }), 'cats', {
      fetch,
    });
    expect(sent[0]?.url).toBe('http://search.lan:8080/sx/search?q=cats&format=json');
    expect(found.results).toEqual([{ title: 'One', url: 'https://one.example/', snippet: 'first' }]);
  });

  it('fails plainly on an answer that is not JSON', async () => {
    const { fetch } = stubFetch(new Response('<html>'));
    await expect(search(settings({ engine: 'searxng', searxngUrl: 'http://s.lan' }), 'q', { fetch })).rejects.toThrow(
      'SearXNG gave an answer that could not be read.',
    );
  });
});

describe('Brave', () => {
  it('sends the key in its header, follows no redirect and reads web.results', async () => {
    const { fetch, sent } = stubFetch(
      json({ web: { results: [{ title: 'B', url: 'https://b.example/', description: 'desc' }] } }),
    );
    const found = await search(settings({ engine: 'brave', keys: { brave: 'secret-key' } }), 'dogs', {
      fetch,
      limit: 3,
    });
    expect(sent[0]).toMatchObject({
      url: 'https://api.search.brave.com/res/v1/web/search?q=dogs&count=3',
      method: 'GET',
      redirect: 'manual',
    });
    expect(sent[0]?.headers['x-subscription-token']).toBe('secret-key');
    expect(found.results).toEqual([{ title: 'B', url: 'https://b.example/', snippet: 'desc' }]);
  });

  it('reports a refused key without the key or the body', async () => {
    const { fetch } = stubFetch(json({ error: 'secret-key is invalid' }, { status: 422 }));
    const error = await search(settings({ engine: 'brave', keys: { brave: 'secret-key' } }), 'q', { fetch }).catch(
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(SearchError);
    expect(error).toMatchObject({ engine: 'brave', message: 'Brave Search refused the API key.' });
  });
});

describe('Tavily', () => {
  it('posts JSON with a bearer key and reads results', async () => {
    const { fetch, sent } = stubFetch(json({ results: [{ title: 'T', url: 'https://t.example/', content: 'c' }] }));
    const found = await search(settings({ engine: 'tavily', keys: { tavily: 'tvly-1' } }), 'q', { fetch, limit: 5 });
    expect(sent[0]).toMatchObject({ url: 'https://api.tavily.com/search', method: 'POST' });
    expect(sent[0]?.headers.authorization).toBe('Bearer tvly-1');
    expect(sent[0]?.headers['content-type']).toBe('application/json');
    expect(JSON.parse(sent[0]?.body ?? '')).toEqual({ query: 'q', max_results: 5, search_depth: 'basic' });
    expect(found.results).toEqual([{ title: 'T', url: 'https://t.example/', snippet: 'c' }]);
  });

  it('treats 432 as no credit left', async () => {
    const { fetch } = stubFetch(new Response('', { status: 432 }));
    await expect(search(settings({ engine: 'tavily', keys: { tavily: 'k' } }), 'q', { fetch })).rejects.toThrow(
      'Tavily says the account has no credit left.',
    );
  });
});

describe('Keenable', () => {
  it('uses the public endpoint without a key', async () => {
    const { fetch, sent } = stubFetch(json({ results: [{ title: 'K', url: 'https://k.example/', snippet: 's' }] }));
    const found = await search(settings({ engine: 'keenable' }), 'q', { fetch });
    expect(sent[0]?.url).toBe('https://api.keenable.ai/v1/search/public');
    expect(sent[0]?.headers['x-keenable-title']).toBe('Yana');
    expect(sent[0]?.redirect).toBe('follow');
    expect(found.results).toHaveLength(1);
  });
});

describe('Parallel', () => {
  it('opens an MCP session and calls web_search', async () => {
    const stream = (body: unknown) =>
      new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, {
        headers: { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' },
      });
    const { fetch, sent } = stubFetch(
      stream({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18' } }),
      new Response(null, { status: 202 }),
      stream({
        jsonrpc: '2.0',
        id: 2,
        result: { structuredContent: { results: [{ title: 'P', url: 'https://p.example/', excerpts: ['a', 'b'] }] } },
      }),
    );
    const found = await search(settings({ engine: 'parallel' }), 'q', { fetch });
    expect(sent.map((request) => JSON.parse(request.body ?? '').method)).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/call',
    ]);
    expect(sent[2]?.headers['mcp-session-id']).toBe('sess-1');
    expect(found.results).toEqual([{ title: 'P', url: 'https://p.example/', snippet: 'a b' }]);
  });
});

describe('fallback', () => {
  const withBackup = settings({ engine: 'brave', backupEngine: 'duckduckgo', keys: { brave: 'k' } });

  it('uses the backup when the main engine fails', async () => {
    const { fetch, sent } = stubFetch(new Response('', { status: 429 }), new Response(DDG_PAGE));
    const found = await search(withBackup, 'q', { fetch });
    expect(sent).toHaveLength(2);
    expect(found).toMatchObject({ engine: 'duckduckgo', usedBackup: true, mainError: expect.stringContaining('busy') });
    expect(found.results).toHaveLength(2);
  });

  it('uses the backup when the main engine cannot be reached', async () => {
    const { fetch } = stubFetch(() => Promise.reject(new TypeError('fetch failed')), new Response(DDG_PAGE));
    expect((await search(withBackup, 'q', { fetch })).usedBackup).toBe(true);
  });

  it('does not use the backup when the main engine finds nothing', async () => {
    const { fetch, sent } = stubFetch(json({ web: { results: [] } }));
    expect(await search(withBackup, 'q', { fetch })).toEqual({ engine: 'brave', usedBackup: false, results: [] });
    expect(sent).toHaveLength(1);
  });

  it('reports both failures when both engines fail', async () => {
    const { fetch } = stubFetch(new Response('', { status: 401 }), new Response('', { status: 500 }));
    await expect(search(withBackup, 'q', { fetch })).rejects.toThrow(
      'Brave Search refused the API key. Backup: DuckDuckGo answered with an error (HTTP 500).',
    );
  });

  it('times out an engine that does not answer, then tries the backup', async () => {
    vi.useFakeTimers();
    const hanging = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const { fetch: answering } = stubFetch(new Response(DDG_PAGE));
    let calls = 0;
    const fetch = ((input: string, init?: RequestInit) =>
      calls++ === 0 ? hanging(input, init) : answering(input, init)) as typeof globalThis.fetch;
    const pending = search(withBackup, 'q', { fetch });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await pending).toMatchObject({ usedBackup: true, mainError: 'Brave Search did not answer in time.' });
  });

  it('stops without the backup when the caller aborts', async () => {
    const controller = new AbortController();
    const { fetch, sent } = stubFetch(() => {
      controller.abort(new Error('stopped'));
      throw new DOMException('aborted', 'AbortError');
    });
    await expect(search(withBackup, 'q', { fetch, signal: controller.signal })).rejects.toThrow('stopped');
    expect(sent).toHaveLength(1);
  });
});

describe('testSearch', () => {
  it('reports invalid settings without searching', async () => {
    const { fetch, sent } = stubFetch();
    expect(await testSearch(settings({ engine: 'serper' }), { fetch })).toMatchObject({
      ok: false,
      message: 'Serper needs an API key.',
    });
    expect(sent).toHaveLength(0);
  });

  it('runs one search and counts the results', async () => {
    const { fetch, sent } = stubFetch(new Response(DDG_PAGE));
    expect(await testSearch(settings({}), { fetch })).toEqual({
      ok: true,
      engine: 'duckduckgo',
      usedBackup: false,
      count: 2,
    });
    expect(sent[0]?.body).toBe('q=Yana+assistant');
  });

  it('returns the error message when the search fails', async () => {
    const { fetch } = stubFetch(new Response('', { status: 503 }));
    expect(await testSearch(settings({}), { fetch })).toMatchObject({
      ok: false,
      message: 'DuckDuckGo answered with an error (HTTP 503).',
    });
  });
});
