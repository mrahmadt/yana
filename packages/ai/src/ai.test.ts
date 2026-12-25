import { anthropic } from '@ai-sdk/anthropic';
import { google } from '@ai-sdk/google';
import { openai } from '@ai-sdk/openai';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  embedTexts,
  fitted,
  generateReply,
  imageTokens,
  isStuck,
  limitImages,
  messageSize,
  ownSearchTools,
  streamReply,
  takesToolImages,
  testEmbedding,
  testModel,
} from './ai';
import { PROVIDERS } from './providers';
import { type Call, chunk, json, sse, stubFetch } from './test-helpers';

const TOOL_CALL = sse([
  chunk({
    role: 'assistant',
    tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'get_time', arguments: '{}' } }],
  }),
  chunk({}, 'tool_calls'),
]);

function textReply(text: string): Response {
  return sse([chunk({ role: 'assistant', content: text }), chunk({}, 'stop')]);
}

function bodyOf(call: Call | undefined): Record<string, unknown> {
  return JSON.parse(call?.body ?? '{}');
}

describe('PROVIDERS', () => {
  it('lists the providers in order', () => {
    expect(PROVIDERS.map(({ id }) => id)).toEqual([
      'openai',
      'anthropic',
      'google',
      'openrouter',
      'groq',
      'mistral',
      'xai',
      'deepseek',
      'together',
      'fireworks',
      'cerebras',
      'openai-compatible',
      'chatgpt',
      'github-copilot',
    ]);
    expect(PROVIDERS.find(({ id }) => id === 'openai-compatible')).toEqual({
      id: 'openai-compatible',
      label: 'Your own server',
      labelKey: 'ai.ownServer',
      kind: 'server',
    });
  });

  it('names the page to get a key for every provider that needs one', () => {
    for (const { id, kind, keyUrl } of PROVIDERS) expect(Boolean(keyUrl), id).toBe(kind === 'api_key');
  });
});

describe('testModel', () => {
  it('reports a tool call and the reply from an OpenAI-compatible server', async () => {
    const { fetch, calls } = stubFetch(() => (calls.length === 1 ? TOOL_CALL : textReply('It is 12:00.')));
    const result = await testModel(
      { provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:8000/v1' },
      'test-model',
      { fetch },
    );
    expect(result).toMatchObject({ ok: true, reply: 'It is 12:00.', toolUse: true });
    expect(calls[0]?.url).toBe('http://127.0.0.1:8000/v1/chat/completions');
    const first = bodyOf(calls[0]);
    expect(first.tools).toEqual([expect.objectContaining({ function: expect.objectContaining({ name: 'get_time' }) })]);
    // The tool's answer went back in the second request.
    expect(JSON.stringify(bodyOf(calls[1]).messages)).toContain('"role":"tool"');
  });

  it('reports a model that answers without calling the tool', async () => {
    const { fetch } = stubFetch(() => textReply('Hello.'));
    const result = await testModel({ provider: 'groq', apiKey: 'k' }, 'llama', { fetch });
    expect(result).toMatchObject({ ok: true, reply: 'Hello.', toolUse: false });
  });

  it('tries again without tools when the model refuses them', async () => {
    const { fetch, calls } = stubFetch(() =>
      calls.length === 1
        ? json({ error: { message: 'registry.ollama.ai/library/gemma does not support tools' } }, 400)
        : textReply('Hi.'),
    );
    const result = await testModel({ provider: 'openai-compatible', baseUrl: 'http://h/v1' }, 'gemma', { fetch });
    expect(result).toMatchObject({ ok: true, reply: 'Hi.', toolUse: false });
    expect(bodyOf(calls[1]).tools).toBeUndefined();
  });

  it('returns a safe message when the key is rejected', async () => {
    const { fetch } = stubFetch(() => json({ error: { message: 'Invalid key sk-secret' } }, 401));
    const result = await testModel({ provider: 'xai', apiKey: 'sk-secret' }, 'grok', { fetch });
    expect(result).toMatchObject({
      ok: false,
      message: 'xAI did not accept the credentials. Check the API key, or sign in again.',
    });
  });

  it('applies the provider quirks', async () => {
    const { fetch, calls } = stubFetch(() => textReply('Ok.'));
    await testModel({ provider: 'deepseek', apiKey: 'k' }, 'deepseek-chat', { fetch });
    expect(bodyOf(calls[0]).thinking).toEqual({ type: 'disabled' });
    await testModel({ provider: 'mistral', apiKey: 'k' }, 'mistral-small', { fetch });
    expect(bodyOf(calls[1]).stream_options).toBeUndefined();
    await testModel({ provider: 'together', apiKey: 'k' }, 'llama', { fetch });
    expect(bodyOf(calls[2]).stream_options).toEqual({ include_usage: true });
  });

  it('asks for caching where a provider caches only when asked', async () => {
    const { fetch, calls } = stubFetch(() => json({ error: { message: 'stop here' } }, 500));
    await testModel({ provider: 'anthropic', apiKey: 'k' }, 'claude-sonnet-5', { fetch });
    expect(calls[0]?.url).toBe('https://api.anthropic.com/v1/messages');
    expect(bodyOf(calls[0]).cache_control).toEqual({ type: 'ephemeral' });
    // With an effort too: neither option takes the other's place.
    await testModel({ provider: 'anthropic', apiKey: 'k' }, 'claude-sonnet-5', { fetch, reasoningEffort: 'high' });
    expect(bodyOf(calls[1]).cache_control).toEqual({ type: 'ephemeral' });
    expect(bodyOf(calls[1]).output_config).toEqual({ effort: 'high' });
    // Through OpenRouter, for Claude models only.
    await testModel({ provider: 'openrouter', apiKey: 'k' }, 'anthropic/claude-sonnet-5', { fetch });
    expect(bodyOf(calls[2]).cache_control).toEqual({ type: 'ephemeral' });
    await testModel({ provider: 'openrouter', apiKey: 'k' }, 'openai/gpt-5.1', { fetch, reasoningEffort: 'low' });
    expect(bodyOf(calls[3]).cache_control).toBeUndefined();
    expect(bodyOf(calls[3]).reasoning).toEqual({ effort: 'low' });
  });

  it('asks OpenAI not to store the request', async () => {
    const { fetch, calls } = stubFetch(() => json({ error: { message: 'stop here' } }, 500));
    const result = await testModel({ provider: 'openai', apiKey: 'k' }, 'gpt-5.1', { fetch });
    expect(result).toMatchObject({ ok: false, message: 'OpenAI returned an error (HTTP 500).' });
    expect(calls[0]?.url).toBe('https://api.openai.com/v1/responses');
    expect(bodyOf(calls[0]).store).toBe(false);
  });
});

describe('testEmbedding', () => {
  it('reports the dimensions of an embedding', async () => {
    const { fetch, calls } = stubFetch(() =>
      json({
        object: 'list',
        data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2, 0.3] }],
        usage: { prompt_tokens: 3, total_tokens: 3 },
      }),
    );
    const result = await testEmbedding({ provider: 'openai', apiKey: 'k' }, 'text-embedding-3-small', { fetch });
    expect(result).toEqual({ ok: true, dimensions: 3 });
    expect(calls[0]?.url).toBe('https://api.openai.com/v1/embeddings');
  });

  it('embeds texts in their order, and says plainly when it cannot', async () => {
    const { fetch } = stubFetch(({ body }) => {
      const inputs = JSON.parse(body).input as string[];
      return json({
        object: 'list',
        data: inputs.map((_, index) => ({ object: 'embedding', index, embedding: [index, 1] })),
        usage: { prompt_tokens: 3, total_tokens: 3 },
      });
    });
    const key = { provider: 'openai', apiKey: 'k' };
    expect(await embedTexts(key, 'text-embedding-3-small', ['a', 'b'], { fetch })).toEqual({
      embeddings: [
        [0, 1],
        [1, 1],
      ],
      tokens: 3,
    });
    expect(await embedTexts(key, 'text-embedding-3-small', [], { fetch })).toEqual({ embeddings: [], tokens: null });
    const failing = stubFetch(() => json({ error: { message: 'secret text' } }, 401));
    await expect(embedTexts(key, 'text-embedding-3-small', ['a'], { fetch: failing.fetch })).rejects.toThrow(
      'OpenAI did not accept the credentials',
    );
  });

  it('says when a provider has no embeddings', async () => {
    const result = await testEmbedding({ provider: 'anthropic', apiKey: 'k' }, 'claude');
    expect(result).toMatchObject({ ok: false, message: 'Anthropic has no embedding models that Yana can use.' });
  });
});

describe('streamReply', () => {
  const server = { provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:8000/v1' };

  it('gives the pieces of a reply to a conversation', async () => {
    const { fetch, calls } = stubFetch(() =>
      sse([chunk({ role: 'assistant', content: 'Hel' }), chunk({ content: 'lo' }), chunk({}, 'stop')]),
    );
    const pieces: string[] = [];
    const request = {
      system: 'You are Kite.',
      messages: [
        { role: 'user' as const, content: 'Hi' },
        { role: 'assistant' as const, content: 'Hello' },
        { role: 'user' as const, content: 'Again' },
      ],
    };
    for await (const piece of streamReply(server, 'test-model', request, { fetch }))
      pieces.push(piece.type === 'text' ? piece.text : piece.type);
    // After the model's call, what it took (this server reports nothing).
    expect(pieces).toEqual(['Hel', 'lo', 'usage']);
    expect(bodyOf(calls[0]).messages).toEqual([
      { role: 'system', content: 'You are Kite.' },
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello' },
      { role: 'user', content: 'Again' },
    ]);
  });

  it('throws a safe error when the provider fails, and prints nothing', async () => {
    const printed: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => printed.push(args);
    try {
      const { fetch } = stubFetch(() => json({ error: { message: 'the secret request' } }, 500));
      const request = { system: '', messages: [{ role: 'user' as const, content: 'Hi' }] };
      const run = async () => {
        for await (const _ of streamReply(server, 'test-model', request, { fetch })) {
        }
      };
      await expect(run()).rejects.toThrow('The server returned an error (HTTP 500).');
    } finally {
      console.error = original;
    }
    expect(printed).toEqual([]);
  });

  it('says what each model call took, and keeps a reply within its output limit', async () => {
    const { fetch, calls } = stubFetch(() =>
      sse([
        chunk({ role: 'assistant', content: 'Hi' }),
        chunk({}, 'stop'),
        {
          ...chunk({}),
          choices: [],
          usage: { prompt_tokens: 1200, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 1000 } },
        },
      ]),
    );
    const parts = [];
    const request = { system: '', messages: [{ role: 'user' as const, content: 'Hi' }], maxOutputTokens: 500 };
    for await (const part of streamReply(server, 'test-model', request, { fetch })) parts.push(part);
    expect(parts.at(-1)).toEqual({
      type: 'usage',
      step: 0,
      usage: { input: 1200, output: 7, cacheRead: 1000, cacheWrite: null, reasoning: null },
    });
    expect(bodyOf(calls[0]).max_tokens).toBe(500);
    const reply = await generateReply(server, 'test-model', { system: '', prompt: 'Hi' }, { fetch });
    expect(reply).toMatchObject({ text: 'Hi', finishReason: 'stop', usage: { input: 1200 } });
  });

  it('throws when the answer breaks off, after the pieces that came', async () => {
    // Anthropic's stream, ended before the event that says the message is complete.
    const event = (type: string, data: Record<string, unknown>) =>
      `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const { fetch } = stubFetch(
      () =>
        new Response(
          [
            event('message_start', {
              message: {
                id: 'msg_1',
                type: 'message',
                role: 'assistant',
                model: 'claude-test',
                content: [],
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 1, output_tokens: 0 },
              },
            }),
            event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
            event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Half a re' } }),
          ].join(''),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    const pieces: string[] = [];
    const request = { system: '', messages: [{ role: 'user' as const, content: 'Hi' }] };
    const run = async () => {
      for await (const piece of streamReply({ provider: 'anthropic', apiKey: 'key' }, 'claude-test', request, {
        fetch,
      }))
        if (piece.type !== 'usage') pieces.push(piece.type === 'text' ? piece.text : piece.type);
    };
    await expect(run()).rejects.toThrow('Anthropic stopped before the reply was finished.');
    expect(pieces).toEqual(['Half a re']);
  });

  it('prints nothing when a reply for writing help or a model test fails', async () => {
    const printed: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => printed.push(args);
    try {
      const { fetch } = stubFetch(() => json({ error: { message: 'the secret request' } }, 500));
      await expect(generateReply(server, 'test-model', { system: '', prompt: 'my notes' }, { fetch })).rejects.toThrow(
        'The server returned an error (HTTP 500).',
      );
      expect(await testModel(server, 'test-model', { fetch })).toMatchObject({ ok: false });
    } finally {
      console.error = original;
    }
    expect(printed).toEqual([]);
  });

  it('keeps the last turn for an answer without tools, and gives back the steps to go on from', async () => {
    const { fetch, calls } = stubFetch(() =>
      calls.length === 1
        ? sse([
            chunk({
              role: 'assistant',
              tool_calls: [
                { index: 0, id: 'call_1', type: 'function', function: { name: 'look', arguments: '{"q":"a"}' } },
              ],
            }),
            chunk({}, 'tool_calls'),
          ])
        : textReply('Here is what I found; press Keep going for more.'),
    );
    const tools = {
      look: { description: 'Look', input: z.object({ q: z.string() }), run: async () => ({ found: 'something' }) },
    };
    const effort = {
      turns: 2,
      callsPerTurn: 5,
      stuckRepeats: 3,
      stuckFailedTurns: 3,
      lastLine: 'LAST STEP.',
      failed: () => false,
    };
    const parts = [];
    const request = { system: 'Base.', messages: [{ role: 'user' as const, content: 'Find it' }], tools, effort };
    for await (const part of streamReply(server, 'test-model', request, { fetch }))
      if (part.type !== 'usage') parts.push(part);
    // The second call is the last: no tool calls, and the line that says so.
    const second = bodyOf(calls[1]);
    expect(second.tool_choice).toBe('none');
    // The instructions stay the same; the line comes as the last message.
    expect(second.messages).toEqual(expect.arrayContaining([{ role: 'system', content: 'Base.' }]));
    expect(JSON.stringify((second.messages as unknown[]).at(-1))).toContain('LAST STEP.');
    expect(parts.at(-1)).toEqual({
      type: 'paused',
      steps: [
        { text: '', calls: [{ id: 'call_1', name: 'look', input: { q: 'a' }, output: { found: 'something' } }] },
        { text: 'Here is what I found; press Keep going for more.', calls: [] },
      ],
    });
  });

  it('never leaves out a message marked to keep when a later call is fitted', async () => {
    const { fetch, calls } = stubFetch(() =>
      calls.length === 1
        ? sse([
            chunk({
              role: 'assistant',
              tool_calls: [
                { index: 0, id: 'call_1', type: 'function', function: { name: 'look', arguments: '{"q":"a"}' } },
              ],
            }),
            chunk({}, 'tool_calls'),
          ])
        : textReply('Done.'),
    );
    const tools = {
      look: { description: 'Look', input: z.object({ q: z.string() }), run: async () => ({ ok: true }) },
    };
    const messages = [
      { role: 'user' as const, content: 'THE TASK', keep: true },
      { role: 'assistant' as const, content: 'z'.repeat(4000) },
      { role: 'user' as const, content: 'A CHANGE', keep: true },
    ];
    const request = { system: 'S', messages, tools, fit: { room: 400, size: (text: string) => text.length } };
    for await (const _ of streamReply(server, 'test-model', request, { fetch })) void _;
    const second = JSON.stringify(bodyOf(calls[1]).messages);
    expect(second).toContain('THE TASK');
    expect(second).toContain('A CHANGE');
    expect(second).not.toContain('zzzz');
  });

  it('runs the tools that the reply calls, and goes on with what they gave back', async () => {
    const { fetch, calls } = stubFetch(() =>
      calls.length === 1
        ? sse([
            chunk({
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'remember', arguments: '{"content":"x"}' },
                },
              ],
            }),
            chunk({}, 'tool_calls'),
          ])
        : textReply('Saved.'),
    );
    const seen: unknown[] = [];
    const tools = {
      remember: {
        description: 'Save a note.',
        input: z.object({ content: z.string() }),
        run: async (input: unknown) => {
          seen.push(input);
          return { change: 'added' };
        },
      },
    };
    const parts = [];
    const request = { system: '', messages: [{ role: 'user' as const, content: 'Remember x' }], tools };
    for await (const part of streamReply(server, 'test-model', request, { fetch }))
      if (part.type !== 'usage') parts.push(part);
    expect(seen).toEqual([{ content: 'x' }]);
    expect(parts).toEqual([
      { type: 'tool-call', id: 'call_1', name: 'remember', input: { content: 'x' } },
      { type: 'tool-result', id: 'call_1', output: { change: 'added' } },
      { type: 'text', text: 'Saved.' },
    ]);
    expect(bodyOf(calls[0]).tools).toEqual([
      expect.objectContaining({ function: expect.objectContaining({ name: 'remember' }) }),
    ]);
    // What the tool gave back went to the model in the second request.
    expect(JSON.stringify(bodyOf(calls[1]).messages)).toContain('added');
  });

  it('gives the model a plain failure when a tool throws, and asks again without tools when they are refused', async () => {
    const failing = {
      remember: {
        description: 'Save a note.',
        input: z.object({ content: z.string() }),
        run: async () => {
          throw new Error('Failed query: insert … params: my secret');
        },
      },
    };
    const call = sse([
      chunk({
        role: 'assistant',
        tool_calls: [
          { index: 0, id: 'call_1', type: 'function', function: { name: 'remember', arguments: '{"content":"x"}' } },
        ],
      }),
      chunk({}, 'tool_calls'),
    ]);
    const first = stubFetch(() => (first.calls.length === 1 ? call : textReply('It failed.')));
    const parts = [];
    const request = { system: '', messages: [{ role: 'user' as const, content: 'Hi' }], tools: failing };
    for await (const part of streamReply(server, 'test-model', request, { fetch: first.fetch }))
      if (part.type !== 'usage') parts.push(part.type);
    expect(parts).toEqual(['tool-call', 'tool-error', 'text']);
    expect(first.calls[1]?.body).not.toContain('my secret');
    expect(first.calls[1]?.body).toContain('The tool failed.');

    const refusing = stubFetch(({ body }) =>
      body.includes('"tools"') ? json({ error: { message: 'model does not support tools' } }, 400) : textReply('Hi.'),
    );
    const texts = [];
    const fallback = { ...request, system: 'Use remember.', systemWithoutTools: 'You cannot save notes now.' };
    for await (const part of streamReply(server, 'test-model', fallback, { fetch: refusing.fetch }))
      if (part.type === 'text') texts.push(part.text);
    expect(texts).toEqual(['Hi.']);
    expect(refusing.calls).toHaveLength(2);
    expect(bodyOf(refusing.calls[1]).messages).toContainEqual({
      role: 'system',
      content: 'You cannot save notes now.',
    });
  });

  it('marks the provider’s own search as its own, with what it searched for, and gives its sources', async () => {
    const events = [
      {
        type: 'message_start',
        message: {
          id: 'm1',
          type: 'message',
          role: 'assistant',
          model: 'claude-haiku-5-5',
          content: [],
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      },
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'server_tool_use', id: 'srv_1', name: 'web_search', input: {} },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '{"query":"node lts"}' },
      },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'content_block_start',
        index: 1,
        content_block: {
          type: 'web_search_tool_result',
          tool_use_id: 'srv_1',
          content: [
            {
              type: 'web_search_result',
              url: 'https://nodejs.org/en/blog',
              title: 'Node blog',
              encrypted_content: 'x',
              page_age: null,
            },
          ],
        },
      },
      { type: 'content_block_stop', index: 1 },
      { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'Node 26.' } },
      { type: 'content_block_stop', index: 2 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
      { type: 'message_stop' },
    ];
    const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
    const { fetch } = stubFetch(() => new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
    const tools = {
      web_search: { description: 'Search the web', input: z.object({ query: z.string() }), run: async () => ({}) },
    };
    const request = {
      system: '',
      messages: [{ role: 'user' as const, content: 'Newest Node?' }],
      tools,
      ownSearch: {
        tools: { web_search: anthropic.tools.webSearch_20250305({ maxUses: 3 }) },
        replaces: ['web_search'],
      },
    };
    const parts = [];
    const credential = { provider: 'anthropic', apiKey: 'k' };
    for await (const part of streamReply(credential, 'claude-haiku-5-5', request, { fetch }))
      if (part.type !== 'usage') parts.push(part);
    expect(parts).toContainEqual({
      type: 'tool-call',
      id: 'srv_1',
      name: 'web_search',
      own: true,
      queries: ['node lts'],
    });
    expect(parts).toContainEqual(expect.objectContaining({ type: 'tool-result', id: 'srv_1', own: true }));
    expect(parts).toContainEqual({ type: 'source', url: 'https://nodejs.org/en/blog', title: 'Node blog' });
    expect(parts.at(-1)).toEqual({ type: 'text', text: 'Node 26.' });
  });

  it.each([
    { action: { type: 'search', query: 'node lts' }, expected: { action: 'search', queries: ['node lts'] } },
    {
      action: { type: 'search', query: 'node lts', queries: ['node lts', 'node releases'] },
      expected: { action: 'search', queries: ['node lts', 'node releases'] },
    },
    { action: { type: 'open_page', url: 'https://example.org' }, expected: { action: 'openPage' } },
    {
      action: { type: 'find_in_page', url: 'https://example.org', pattern: 'version' },
      expected: { action: 'findInPage', queries: ['version'] },
    },
  ])('reports OpenAI web activity received with the result: $action', async ({ action, expected }) => {
    const item = { type: 'web_search_call', id: 'ws_1', status: 'completed', action };
    const message = { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [] };
    const events = [
      { type: 'response.created', response: { id: 'resp_1', created_at: 0, model: 'gpt-6.3-astra' } },
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { ...item, status: 'in_progress', action: undefined },
      },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.output_item.added', output_index: 1, item: message },
      { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 1, content_index: 0, delta: 'Node 26.' },
      { type: 'response.output_item.done', output_index: 1, item: message },
      {
        type: 'response.completed',
        response: { id: 'resp_1', status: 'completed', usage: { input_tokens: 5, output_tokens: 2 } },
      },
    ];
    const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
    const { fetch } = stubFetch(() => new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
    const request = {
      system: '',
      messages: [{ role: 'user' as const, content: 'Newest Node?' }],
      tools: {
        web_search: { description: 'Search the web', input: z.object({ query: z.string() }), run: async () => ({}) },
      },
      ownSearch: { tools: { web_search: openai.tools.webSearch({}) }, replaces: ['web_search'] },
    };
    const parts = [];
    for await (const part of streamReply({ provider: 'openai', apiKey: 'k' }, 'gpt-6.3-astra', request, { fetch }))
      if (part.type !== 'usage') parts.push(part);
    expect(parts).toContainEqual(expect.objectContaining({ type: 'tool-result', id: 'ws_1', own: true, ...expected }));
  });

  it.each([false, true])(
    'reports Google searches once, including metadata-only ones (tool call: %s)',
    async (called) => {
      const tools = called
        ? [
            { toolCall: { toolType: 'GOOGLE_SEARCH', id: 'a', args: { queries: ['node lts'] } } },
            { toolResponse: { toolType: 'GOOGLE_SEARCH', id: 'a', response: {} } },
          ]
        : [];
      const candidate = {
        content: { role: 'model', parts: [...tools, { text: 'Node 26.' }] },
        finishReason: 'STOP',
        groundingMetadata: { webSearchQueries: ['node lts', 'node versions'] },
      };
      const { fetch } = stubFetch(() => sse([{ candidates: [candidate] }]));
      const request = {
        system: '',
        messages: [{ role: 'user' as const, content: 'Newest Node?' }],
        ownSearch: { tools: { google_search: google.tools.googleSearch({}) }, replaces: ['web_search'] },
      };
      const parts = [];
      for await (const part of streamReply({ provider: 'google', apiKey: 'k' }, 'gemini-3-pro', request, { fetch }))
        if (part.type !== 'usage') parts.push(part);
      expect(parts.flatMap((part) => ('queries' in part ? (part.queries ?? []) : []))).toEqual([
        'node lts',
        'node versions',
      ]);
    },
  );

  it('goes on with the engines’ search in the same reply when the provider refuses its own', async () => {
    const { fetch, calls } = stubFetch(() =>
      calls.length === 1
        ? json({ error: { message: 'The use of the web search tool is not supported.' } }, 400)
        : textReply('Found it.'),
    );
    const tools = {
      web_search: { description: 'Search the web', input: z.object({ query: z.string() }), run: async () => ({}) },
      web_fetch: { description: 'Read a page', input: z.object({ url: z.string() }), run: async () => ({}) },
    };
    const request = {
      system: '',
      messages: [{ role: 'user' as const, content: 'News?' }],
      tools,
      ownSearch: { tools: { web_search: openai.tools.webSearch({}) }, replaces: ['web_search'] },
    };
    const parts = [];
    for await (const part of streamReply(server, 'test-model', request, { fetch }))
      if (part.type !== 'usage') parts.push(part);
    expect(parts).toEqual([{ type: 'own-search-refused' }, { type: 'text', text: 'Found it.' }]);
    // The first ask held back the engines' search; the second has it.
    const names = (call: Call | undefined) =>
      ((bodyOf(call).tools as { function: { name: string } }[] | undefined) ?? []).map((each) => each.function.name);
    expect(names(calls[0])).toEqual(['web_fetch']);
    expect(names(calls[1])).toEqual(['web_search', 'web_fetch']);
  });

  it('tells earlier tool calls in words when tools are offered, and leaves them out when not', async () => {
    const { fetch, calls } = stubFetch(() => textReply('Yes.'));
    const messages = [
      { role: 'user' as const, content: 'Remember x' },
      {
        role: 'assistant' as const,
        content: 'Saved.',
        tools: [
          { id: 'c1', name: 'remember', result: 'Saved to memory: x' },
          { id: 'c2', name: 'web_fetch', result: 'Read example.com' },
        ],
      },
      { role: 'user' as const, content: 'Did you?' },
    ];
    const remember = { description: 'Save.', input: z.object({ content: z.string() }), run: async () => ({}) };
    for await (const _ of streamReply(server, 'test-model', { system: '', messages, tools: { remember } }, { fetch })) {
    }
    // Never as a call with an empty input, which a model copies.
    expect(bodyOf(calls[0]).messages).toEqual([
      { role: 'system', content: '' },
      { role: 'user', content: 'Remember x' },
      {
        role: 'assistant',
        content:
          '(What I did with my tools then; their inputs and full results are not kept:\n- remember: Saved to memory: x\n- web_fetch: Read example.com)\n\nSaved.',
      },
      { role: 'user', content: 'Did you?' },
    ]);
    for await (const _ of streamReply(server, 'test-model', { system: '', messages }, { fetch })) {
    }
    expect(bodyOf(calls[1]).messages).toEqual([
      { role: 'system', content: '' },
      { role: 'user', content: 'Remember x' },
      { role: 'assistant', content: 'Saved.' },
      { role: 'user', content: 'Did you?' },
    ]);
  });

  it('gives an earlier call as a call when its input was kept', async () => {
    const { fetch, calls } = stubFetch(() => textReply('Yes.'));
    const messages = [
      { role: 'user' as const, content: 'Remember x' },
      {
        role: 'assistant' as const,
        content: '',
        tools: [{ name: 'remember', input: { content: 'x' }, result: '{"ok":true}' }],
      },
      { role: 'user' as const, content: 'Go on' },
    ];
    const remember = { description: 'Save.', input: z.object({ content: z.string() }), run: async () => ({}) };
    for await (const _ of streamReply(server, 'test-model', { system: '', messages, tools: { remember } }, { fetch })) {
    }
    expect(bodyOf(calls[0]).messages).toEqual([
      { role: 'system', content: '' },
      { role: 'user', content: 'Remember x' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'y00000000', type: 'function', function: { name: 'remember', arguments: '{"content":"x"}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'y00000000', content: '{"ok":true}' },
      { role: 'user', content: 'Go on' },
    ]);
  });

  it('ends without an error when it is aborted', async () => {
    const controller = new AbortController();
    const { fetch } = stubFetch(
      () =>
        new Response(
          new ReadableStream({
            start(stream) {
              stream.enqueue(
                new TextEncoder().encode(`data: ${JSON.stringify(chunk({ role: 'assistant', content: 'One' }))}\n\n`),
              );
              controller.signal.addEventListener('abort', () => stream.error(controller.signal.reason));
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    const pieces: string[] = [];
    const request = { system: '', messages: [{ role: 'user' as const, content: 'Hi' }] };
    for await (const piece of streamReply(server, 'test-model', request, { fetch, signal: controller.signal })) {
      pieces.push(piece.type === 'text' ? piece.text : piece.type);
      controller.abort();
    }
    expect(pieces).toEqual(['One']);
  });
});

describe('fitted', () => {
  const size = (content: string) => content.length;
  const user = (text: string) => ({ role: 'user' as const, content: text });
  const assistant = (text: string) => ({ role: 'assistant' as const, content: text });
  it('keeps the messages it must keep, and leaves out what the calls between them did, oldest first', () => {
    const start = user('the task');
    const joined = user('a change');
    const messages = [
      user('older'),
      assistant('older answer'),
      start,
      assistant('call one'),
      assistant('x'.repeat(50)),
      joined,
      assistant('call two'),
      assistant('y'.repeat(50)),
      user('now'),
    ];
    const kept = new WeakSet<object>([start, joined]);
    expect(fitted(messages, { room: 100, size, kept }).map((message) => message.content)).toEqual([
      'the task',
      'a change',
      'call two',
      'y'.repeat(50),
      'now',
    ]);
  });

  it('leaves out the oldest messages, never the newest of the person or what follows it, and starts with the person', () => {
    const messages = [user('aaaa'), assistant('bbbb'), user('cccc'), assistant('dddd'), user('now'), assistant('tool')];
    expect(fitted(messages, { room: 1000, size })).toBe(messages);
    expect(fitted(messages, { room: 30, size }).map((message) => message.content)).toEqual([
      'cccc',
      'dddd',
      'now',
      'tool',
    ]);
    expect(fitted(messages, { room: 1, size }).map((message) => message.content)).toEqual(['now', 'tool']);
  });
});

describe('pictures', () => {
  const server = { provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:8000/v1' };
  // The first bytes of a PNG picture of this size, then a megabyte of its data.
  const png = (width: number, height: number) => {
    const bytes = new Uint8Array(24 + 1_000_000);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    const view = new DataView(bytes.buffer);
    view.setUint32(16, width);
    view.setUint32(20, height);
    return bytes;
  };

  it('sends the pictures of a message before its words, read by the loader, or the line of one that is gone', async () => {
    const { fetch, calls } = stubFetch(() => sse([chunk({ role: 'assistant', content: 'Ok' }), chunk({}, 'stop')]));
    const image = { fileId: 'f1', name: 'receipt.jpg', width: 2, height: 2 };
    const gone = { fileId: 'f2', name: 'old.jpg', width: 2, height: 2, label: '[Photo: old.jpg]' };
    const request = {
      system: 'You are Kite.',
      messages: [
        {
          role: 'user' as const,
          content: '[Photo: receipt.jpg]\n[Photo: old.jpg]\nThe total?',
          images: [image, gone],
        },
      ],
      images: async (each: { fileId: string }) =>
        each.fileId === 'f1'
          ? { data: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg' }
          : { text: '[old.jpg has since been deleted.]' },
    };
    for await (const _ of streamReply(server, 'test-model', request, { fetch })) {
    }
    expect(bodyOf(calls[0]).messages).toEqual([
      { role: 'system', content: 'You are Kite.' },
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AQID' } },
          // A deleted picture: its line alone, in the place of the one that named it.
          { type: 'text', text: '[Photo: receipt.jpg]\n[old.jpg has since been deleted.]\nThe total?' },
        ],
      },
    ]);
    // Without a loader, the words only.
    const plain = { ...request, images: undefined };
    for await (const _ of streamReply(server, 'test-model', plain, { fetch })) {
    }
    expect(bodyOf(calls[1]).messages).toEqual([
      { role: 'system', content: 'You are Kite.' },
      { role: 'user', content: '[Photo: receipt.jpg]\n[Photo: old.jpg]\nThe total?' },
    ]);
  });

  it('keeps the class of a structured error that a stream gives, through the cleaning', async () => {
    const { fetch } = stubFetch(() =>
      sse([{ error: { message: "This model's maximum context length is 32768 tokens.", code: 400 } }]),
    );
    const request = { system: '', messages: [{ role: 'user' as const, content: 'Hi' }] };
    const run = async () => {
      for await (const _ of streamReply(server, 'test-model', request, { fetch })) {
      }
    };
    await expect(run()).rejects.toMatchObject({ code: 'context', limit: 32768 });
    const refused = stubFetch(() => sse([{ error: { message: 'No endpoints found that support image input' } }]));
    const again = async () => {
      for await (const _ of streamReply(server, 'test-model', request, { fetch: refused.fetch })) {
      }
    };
    await expect(again()).rejects.toMatchObject({ code: 'images' });
  });

  it('sends a PDF as a file part with its name, counted by its own cost, at most so many and so large', async () => {
    const { fetch, calls } = stubFetch(() => sse([chunk({ role: 'assistant', content: 'Ok' }), chunk({}, 'stop')]));
    const pdf = { fileId: 'p1', name: 'warranty.pdf', pages: 3, cost: 5000, bytes: 1000, label: '[PDF: warranty.pdf]' };
    const request = {
      system: 'You are Kite.',
      messages: [{ role: 'user' as const, content: '[PDF: warranty.pdf]\nHow long?', documents: [pdf] }],
      images: async () => ({ data: new Uint8Array([37, 80, 68, 70]), mediaType: 'application/pdf' }),
    };
    for await (const _ of streamReply(server, 'test-model', request, { fetch })) {
    }
    const sent = (bodyOf(calls[0]).messages as { content: unknown }[])[1]?.content as Record<string, unknown>[];
    expect(sent[0]).toEqual({
      type: 'file',
      file: { filename: 'warranty.pdf', file_data: 'data:application/pdf;base64,JVBERg==' },
    });
    expect(sent[1]).toEqual({ type: 'text', text: '[PDF: warranty.pdf]\nHow long?' });
    // Counted by its cost, never as a picture.
    const part = (fileId: string, bytes: number) => ({
      type: 'file' as const,
      data: new Uint8Array(4),
      mediaType: 'application/pdf',
      providerOptions: { yana: { fileId, name: `${fileId}.pdf`, label: '', pdf: { cost: 5000, bytes } } },
    });
    const size = (text: string) => text.length;
    const one = { role: 'user' as const, content: [part('a', 10), { type: 'text' as const, text: 'x' }] };
    expect(messageSize(one, size)).toBe(5000 + size(JSON.stringify([{ type: 'file' }, { type: 'text', text: 'x' }])));
    // At most two here, and 25 bytes together: the oldest give way.
    const message = {
      role: 'user' as const,
      content: [part('a', 10), part('b', 10), part('c', 10), part('d', 10), { type: 'text' as const, text: 'all' }],
    };
    const limit = { max: 8, pdfs: 2, pdfBytes: 25, reference: (file: { name: string }) => `[${file.name}: not here]` };
    const out = limitImages([message], limit)[0]?.content as { type: string; text?: string }[];
    expect(out.filter((each) => each.type === 'file')).toHaveLength(2);
    expect(out.map((each) => each.text ?? '').join('')).toContain('[a.pdf: not here]');
    expect(out.map((each) => each.text ?? '').join('')).toContain('[b.pdf: not here]');
    const tight = limitImages([message], { ...limit, pdfBytes: 15 })[0]?.content as { type: string }[];
    // In a tool's result, only the pictures over the count give way: its words and its other pictures stay.
    const page = (n: number) => ({
      type: 'file' as const,
      mediaType: 'image/jpeg',
      data: { type: 'data' as const, data: 'AAAA' },
      providerOptions: { yana: { fileId: 'p', name: `p.pdf, page ${n}`, label: '', page: n } },
    });
    const result = {
      role: 'tool' as const,
      content: [
        {
          type: 'tool-result' as const,
          toolCallId: 't',
          toolName: 'file_read',
          output: {
            type: 'content' as const,
            value: [{ type: 'text' as const, text: 'the pages' }, page(1), page(2), page(3)],
          },
        },
      ],
    };
    const shown = limitImages([result], { max: 2, reference: (file) => `[${file.name}: not shown]` })[0]?.content as {
      output: { value: { type: string; text?: string }[] };
    }[];
    expect(shown[0]?.output.value.map((part) => part.text ?? part.type)).toEqual([
      'the pages',
      '[p.pdf, page 1: not shown]',
      'file',
      'file',
    ]);
    expect(tight.filter((each) => each.type === 'file')).toHaveLength(1);
  });

  it('keeps only the newest pictures of a screen, within the count of all pictures', () => {
    const shot = (n: number) => ({
      role: 'tool' as const,
      content: [
        {
          type: 'tool-result' as const,
          toolCallId: `t${n}`,
          toolName: 'screen_look',
          output: {
            type: 'content' as const,
            value: [
              { type: 'text' as const, text: `look ${n}` },
              {
                type: 'file' as const,
                mediaType: 'image/png',
                data: { type: 'data' as const, data: 'AAAA' },
                providerOptions: { yana: { fileId: `screen:${n}`, name: 'the screen', label: '' } },
              },
            ],
          },
        },
      ],
    });
    const out = limitImages([1, 2, 3, 4, 5].map(shot), {
      max: 8,
      screens: 3,
      reference: () => 'An earlier picture of the screen.',
    }) as { content: { output: { value: { type: string; text?: string }[] } }[] }[];
    expect(out.map((message) => message.content[0]?.output.value[1]?.type ?? '')).toEqual([
      'text',
      'text',
      'file',
      'file',
      'file',
    ]);
    expect(out[0]?.content[0]?.output.value[1]?.text).toBe('An earlier picture of the screen.');
  });

  it('sends at most so many pictures in each call, the newest, the older ones and those over the room as their lines', () => {
    const header = (width: number, height: number) => png(width, height).subarray(0, 24);
    const picture = (id: string) => ({
      type: 'file' as const,
      data: header(1500, 750),
      mediaType: 'image/png',
      providerOptions: { yana: { fileId: id, name: `${id}.png`, label: `[Photo: ${id}.png]` } },
    });
    const first = {
      role: 'user' as const,
      content: [picture('a'), picture('b'), { type: 'text' as const, text: '[Photo: a.png]\n[Photo: b.png]\nLook' }],
    };
    const read = {
      role: 'tool' as const,
      content: [
        {
          type: 'tool-result' as const,
          toolCallId: 'r',
          toolName: 'file_read',
          output: {
            type: 'content' as const,
            value: [
              { type: 'text' as const, text: 'c.png, a photo:' },
              {
                type: 'file' as const,
                mediaType: 'image/png',
                data: { type: 'data' as const, data: Buffer.from(header(1500, 750)).toString('base64') },
                providerOptions: { yana: { fileId: 'c', name: 'c.png', label: '' } },
              },
            ],
          },
        },
      ],
    };
    const kept = new WeakSet<object>([first]);
    const limit = { max: 2, reference: (image: { name: string }) => `[${image.name}: not included here]` };
    const out = limitImages([first, read], limit, { room: Number.POSITIVE_INFINITY, size: () => 0, kept });
    expect(out[0]?.content).toEqual([
      picture('b'),
      { type: 'text', text: '[a.png: not included here]\n[Photo: b.png]\nLook' },
    ]);
    expect(kept.has(out[0] as object)).toBe(true);
    expect(out[1]).toBe(read);
    // Over the room: the oldest of the newest two gives way too.
    const size = (text: string) => text.length;
    const lighter = limitImages([first, read], limit, { room: 2200, size });
    expect(JSON.stringify(lighter[0]?.content)).not.toContain('"file"');
    expect(JSON.stringify(lighter[1]?.content)).toContain('"file"');
  });

  it('counts a picture by its pixels, never its bytes as text, also when a later call is fitted', () => {
    const size = (text: string) => text.length;
    expect(imageTokens({ width: 1200, height: 1600 })).toBe(2560);
    const withPicture = {
      role: 'user' as const,
      content: [
        { type: 'file' as const, data: png(1500, 750), mediaType: 'image/png' },
        { type: 'text' as const, text: 'hi' },
      ],
    };
    const counted = messageSize(withPicture, size);
    expect(counted).toBe(1500 + size(JSON.stringify([{ type: 'file' }, { type: 'text', text: 'hi' }])));
    // As base64 in a tool's result too.
    const inResult = {
      role: 'tool' as const,
      content: [
        {
          type: 'tool-result' as const,
          toolCallId: 'a',
          toolName: 'file_read',
          output: {
            type: 'content' as const,
            value: [
              {
                type: 'file' as const,
                mediaType: 'image/png',
                data: { type: 'data' as const, data: Buffer.from(png(750, 750)).toString('base64') },
              },
            ],
          },
        },
      ],
    };
    expect(messageSize(inResult, size)).toBeLessThan(1000);
    const messages = [
      withPicture,
      { role: 'assistant' as const, content: 'seen' },
      { role: 'user' as const, content: 'now' },
    ];
    expect(fitted(messages, { room: 1000, size }).map((message) => message.role)).toEqual(['user']);
    expect(fitted(messages, { room: 2000, size })).toBe(messages);
  });

  it("sends pictures in tools' results only on routes whose package does", () => {
    expect(takesToolImages('openai', 'gpt-6.3-astra')).toBe(true);
    expect(takesToolImages('anthropic', 'claude-fable-5-2')).toBe(true);
    expect(takesToolImages('google', 'gemini-3-pro')).toBe(true);
    expect(takesToolImages('chatgpt', 'gpt-6.3-astra')).toBe(true);
    expect(takesToolImages('github-copilot', 'claude-fable-5.2')).toBe(true);
    expect(takesToolImages('github-copilot', 'gpt-6.3-astra')).toBe(true);
    expect(takesToolImages('github-copilot', 'gemini-3-pro')).toBe(false);
    expect(takesToolImages('openrouter', 'anthropic/claude-fable-5.2')).toBe(false);
    expect(takesToolImages('openai-compatible', 'llava')).toBe(false);
  });
});

describe('isStuck', () => {
  const effort = {
    stuckRepeats: 3,
    stuckFailedTurns: 2,
    failed: (output: unknown) => (output as { ok?: boolean })?.ok === false,
  };
  const step = (input: unknown, output: unknown) => ({
    toolCalls: [{ toolName: 'look', input }],
    content: [{ type: 'tool-result', output }],
  });
  it('does not count the provider’s own searches as the same call', () => {
    const own = { toolCalls: [{ toolName: 'web_search', input: {}, providerExecuted: true }], content: [] };
    expect(isStuck([own, own, own], effort)).toBe(false);
  });
  it('sees the same call made again and again, and failed steps in a row', () => {
    expect(isStuck([step({ q: 1 }, {}), step({ q: 2 }, {})], effort)).toBe(false);
    expect(isStuck([step({ q: 1 }, {}), step({ q: 1 }, {}), step({ q: 1 }, {})], effort)).toBe(true);
    expect(isStuck([step({ q: 1 }, { ok: false }), step({ q: 2 }, { ok: false })], effort)).toBe(true);
    expect(isStuck([step({ q: 1 }, { ok: false }), step({ q: 2 }, {})], effort)).toBe(false);
  });
  it('counts a command repeated with new output each time as progress, not a loop', () => {
    const run = (id: string, output: unknown) => ({
      toolCalls: [{ toolName: 'computer_run', input: { command: 'tail log' }, toolCallId: id }],
      content: [{ type: 'tool-result', toolCallId: id, output }],
    });
    const byResult = { ...effort, repeatsByResult: ['computer_run'] };
    expect(isStuck([run('a', '10%'), run('b', '50%'), run('c', '90%')], byResult)).toBe(false);
    expect(isStuck([run('a', '10%'), run('b', '10%'), run('c', '10%')], byResult)).toBe(true);
    expect(isStuck([run('a', '10%'), run('b', '50%'), run('c', '90%')], effort)).toBe(true);
  });
});

describe('ownSearchTools', () => {
  it('asks OpenAI’s own search for pages it already holds only, when told to', () => {
    type Search = { web_search: { args: Record<string, unknown> } };
    const cached = ownSearchTools({ provider: 'openai', apiKey: 'k' }, 'gpt-6.3-astra', 3, true) as Search;
    expect(cached.web_search.args).toMatchObject({ externalWebAccess: false });
    const live = ownSearchTools({ provider: 'openai', apiKey: 'k' }, 'gpt-6.3-astra', 3) as Search;
    expect(live.web_search.args.externalWebAccess).toBeUndefined();
  });
});
