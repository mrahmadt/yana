import { describe, expect, it } from 'vitest';
import { checkKey, listModels } from './ai';
import { AiError } from './errors';
import { json, stubFetch } from './test-helpers';

describe('listModels', () => {
  it('lists OpenAI chat models without the models that cannot chat', async () => {
    const { fetch, calls } = stubFetch(() =>
      json({
        data: [
          { id: 'gpt-5.1' },
          { id: 'text-embedding-3-small' },
          { id: 'whisper-1' },
          { id: 'tts-1' },
          { id: 'gpt-image-1' },
          { id: 'gpt-realtime' },
          { id: 'o4-mini' },
        ],
      }),
    );
    const models = await listModels({ provider: 'openai', apiKey: 'sk-test' }, 'chat', { fetch });
    expect(models.map(({ id }) => id)).toEqual(['gpt-5.1', 'o4-mini']);
    expect(models[0]).toEqual({ id: 'gpt-5.1', name: 'gpt-5.1', contextWindow: null });
    expect(calls[0]?.url).toBe('https://api.openai.com/v1/models');
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer sk-test');
  });

  it('lists OpenAI embedding models by name', async () => {
    const { fetch } = stubFetch(() => json({ data: [{ id: 'gpt-5.1' }, { id: 'text-embedding-3-small' }] }));
    const models = await listModels({ provider: 'openai', apiKey: 'sk-test' }, 'embedding', { fetch });
    expect(models.map(({ id }) => id)).toEqual(['text-embedding-3-small']);
  });

  it('reads what OpenRouter, Together AI and Mistral say about a model', async () => {
    const { fetch } = stubFetch(() =>
      json([
        { id: 'meta/llama', type: 'chat', context_length: 131072, name: 'Llama' },
        { id: 'together/embedder', type: 'embedding' },
        { id: 'image/maker', architecture: { input_modalities: ['text'], output_modalities: ['image'] } },
        { id: 'mistral-ocr', capabilities: { completion_chat: false } },
        { id: 'llama-guard-text', architecture: { output_modalities: ['text'] } },
      ]),
    );
    const models = await listModels({ provider: 'together', apiKey: 'key' }, 'chat', { fetch });
    expect(models).toEqual([
      { id: 'meta/llama', name: 'Llama', contextWindow: 131072 },
      { id: 'llama-guard-text', name: 'llama-guard-text', contextWindow: null },
    ]);
  });

  it('keeps whether a model takes pictures where OpenRouter says, apart from where it says nothing', async () => {
    const { fetch } = stubFetch(() =>
      json({
        data: [
          {
            id: 'anthropic/claude',
            architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
          },
          { id: 'meta/llama-text', architecture: { input_modalities: ['text'], output_modalities: ['text'] } },
          { id: 'plain/model' },
        ],
      }),
    );
    const models = await listModels({ provider: 'openrouter', apiKey: 'key' }, 'chat', { fetch });
    expect(models.map(({ id, vision }) => ({ id, vision }))).toEqual([
      { id: 'anthropic/claude', vision: true },
      { id: 'meta/llama-text', vision: false },
      { id: 'plain/model', vision: undefined },
    ]);
  });

  it('asks Anthropic for up to 1000 models with its version header', async () => {
    const { fetch, calls } = stubFetch(() =>
      json({ data: [{ id: 'claude-sonnet-5', display_name: 'Claude Sonnet 5', max_input_tokens: 200000 }] }),
    );
    const models = await listModels({ provider: 'anthropic', apiKey: 'sk-ant' }, 'chat', { fetch });
    expect(models).toEqual([{ id: 'claude-sonnet-5', name: 'Claude Sonnet 5', contextWindow: 200000 }]);
    expect(calls[0]?.url).toBe('https://api.anthropic.com/v1/models?limit=1000');
    expect(calls[0]?.headers.get('anthropic-version')).toBe('2023-06-01');
    expect(calls[0]?.headers.get('x-api-key')).toBe('sk-ant');
  });

  it('lists Google models by what they generate, with the key in a header', async () => {
    const body = {
      models: [
        {
          name: 'models/gemini-3-flash',
          displayName: 'Gemini 3 Flash',
          inputTokenLimit: 1048576,
          supportedGenerationMethods: ['generateContent'],
        },
        { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/aqa', supportedGenerationMethods: ['generateAnswer'] },
        { name: 'models/gemini-3-flash-tts', supportedGenerationMethods: ['generateContent'] },
      ],
    };
    const { fetch, calls } = stubFetch(() => json(body));
    const chat = await listModels({ provider: 'google', apiKey: 'g-key' }, 'chat', { fetch });
    const embedding = await listModels({ provider: 'google', apiKey: 'g-key' }, 'embedding', { fetch });
    expect(chat).toEqual([{ id: 'gemini-3-flash', name: 'Gemini 3 Flash', contextWindow: 1048576 }]);
    expect(embedding.map(({ id }) => id)).toEqual(['gemini-embedding-001']);
    expect(calls[0]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000');
    expect(calls[0]?.url).not.toContain('g-key');
    expect(calls[0]?.headers.get('x-goog-api-key')).toBe('g-key');
  });

  it('returns no embedding models for providers without them, without a request', async () => {
    const { fetch, calls } = stubFetch(() => json({ data: [] }));
    expect(await listModels({ provider: 'anthropic', apiKey: 'k' }, 'embedding', { fetch })).toEqual([]);
    expect(await listModels({ provider: 'deepseek', apiKey: 'k' }, 'embedding', { fetch })).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("uses the address of the person's own server, with an optional key", async () => {
    const { fetch, calls } = stubFetch(() => json({ object: 'list', data: [{ id: 'llama3.2' }] }));
    const models = await listModels(
      { provider: 'openai-compatible', baseUrl: 'http://192.168.1.5:11434/v1/' },
      'chat',
      { fetch },
    );
    expect(models.map(({ id }) => id)).toEqual(['llama3.2']);
    expect(calls[0]?.url).toBe('http://192.168.1.5:11434/v1/models');
    expect(calls[0]?.headers.get('authorization')).toBeNull();
  });

  it('ignores a base URL for a hosted provider', async () => {
    const { fetch, calls } = stubFetch(() => json({ data: [] }));
    await listModels({ provider: 'groq', apiKey: 'k', baseUrl: 'https://evil.example' }, 'chat', { fetch });
    expect(calls[0]?.url).toBe('https://api.groq.com/openai/v1/models');
  });

  it('refuses a model list over 5 MiB', async () => {
    const big = new Uint8Array(6 * 1024 * 1024).fill(32);
    const { fetch } = stubFetch(() => new Response(big));
    await expect(listModels({ provider: 'openai', apiKey: 'k' }, 'chat', { fetch })).rejects.toThrow(
      'OpenAI sent an answer that was too large.',
    );
  });

  it('says what is wrong with a list that cannot be read', async () => {
    const { fetch } = stubFetch(() => new Response('<html>not json</html>'));
    await expect(listModels({ provider: 'openai', apiKey: 'k' }, 'chat', { fetch })).rejects.toMatchObject({
      code: 'provider',
      message: 'OpenAI sent a model list that could not be read.',
    });
  });

  it('needs an API key for a hosted provider and knows only its own providers', async () => {
    await expect(listModels({ provider: 'openai' }, 'chat')).rejects.toMatchObject({ code: 'auth' });
    await expect(listModels({ provider: 'nope', apiKey: 'k' }, 'chat')).rejects.toBeInstanceOf(AiError);
  });
});

describe('checkKey', () => {
  it('asks OpenRouter about the key itself, because its model list is open to anyone', async () => {
    const { fetch, calls } = stubFetch((call) =>
      call.url.endsWith('/models')
        ? json({ data: [] })
        : call.headers.get('authorization') === 'Bearer good'
          ? json({ data: {} })
          : json({ error: { message: 'User not found.' } }, 401),
    );
    await checkKey({ provider: 'openrouter', apiKey: 'good' }, { fetch });
    expect(calls.at(-1)?.url).toBe('https://openrouter.ai/api/v1/key');
    await expect(checkKey({ provider: 'openrouter', apiKey: 'bad' }, { fetch })).rejects.toMatchObject({
      code: 'auth',
    });
  });
});
