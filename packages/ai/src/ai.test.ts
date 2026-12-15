import { describe, expect, it } from 'vitest';
import { testEmbedding, testModel } from './ai';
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
      kind: 'server',
    });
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
    expect(result).toEqual({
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

  it('asks OpenAI not to store the request', async () => {
    const { fetch, calls } = stubFetch(() => json({ error: { message: 'stop here' } }, 500));
    const result = await testModel({ provider: 'openai', apiKey: 'k' }, 'gpt-5.1', { fetch });
    expect(result).toEqual({ ok: false, message: 'OpenAI returned an error (HTTP 500).' });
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

  it('says when a provider has no embeddings', async () => {
    const result = await testEmbedding({ provider: 'anthropic', apiKey: 'k' }, 'claude');
    expect(result).toEqual({ ok: false, message: 'Anthropic has no embedding models that Yana can use.' });
  });
});
