import { describe, expect, it } from 'vitest';
import { listModels } from './ai';
import { makePicture } from './pictures';
import { json, stubFetch } from './test-helpers';
import { modelsDevPrice, priceUsage } from './usage-price';

const PNG = Buffer.from('iVBORw0KGgo=', 'base64');
const b64 = PNG.toString('base64');
const wanted = { prompt: 'A red kite', shape: 'landscape' } as const;
const ids = (models: { id: string }[]) => models.map(({ id }) => id);

describe('image models', () => {
  it('lists the ones that OpenAI and a server of one’s own name', async () => {
    const data = [
      { id: 'gpt-6.3-astra' },
      { id: 'gpt-image-2.6-flare' },
      { id: 'flux-dev' },
      { id: 'x', type: 'image' },
    ];
    const { fetch } = stubFetch(() => json({ data }));
    expect(ids(await listModels({ provider: 'openai', apiKey: 'k' }, 'image', { fetch }))).toEqual([
      'gpt-image-2.6-flare',
    ]);
    const own = { provider: 'openai-compatible', baseUrl: 'http://models.test/v1' };
    expect(ids(await listModels(own, 'image', { fetch }))).toEqual(['gpt-image-2.6-flare', 'flux-dev', 'x']);
  });

  it('keeps Google’s out of the chat models', async () => {
    const supportedGenerationMethods = ['generateContent'];
    const { fetch } = stubFetch(() =>
      json({
        models: ['gemini-3.8-flash', 'gemini-nano-banana-3', 'gemini-3.1-flash-image'].map((id) => ({
          name: `models/${id}`,
          supportedGenerationMethods,
        })),
      }),
    );
    const google = { provider: 'google', apiKey: 'k' };
    expect(ids(await listModels(google, 'image', { fetch }))).toEqual([
      'gemini-nano-banana-3',
      'gemini-3.1-flash-image',
    ]);
    expect(ids(await listModels(google, 'chat', { fetch }))).toEqual(['gemini-3.8-flash']);
  });

  it('leaves out OpenRouter’s that only edit or give SVG', async () => {
    const input = { input_modalities: ['text', 'image'] };
    const { fetch, calls } = stubFetch(() =>
      json({
        data: [
          { id: 'maker', architecture: input, supported_parameters: { input_references: { min: 0 } } },
          { id: 'editor', architecture: input, supported_parameters: { input_references: { min: 1 } } },
          { id: 'cutter', architecture: { input_modalities: ['image'] } },
          { id: 'vector', architecture: input, supported_parameters: { output_format: { values: ['svg'] } } },
        ],
      }),
    );
    expect(ids(await listModels({ provider: 'openrouter', apiKey: 'k' }, 'image', { fetch }))).toEqual(['maker']);
    expect(calls[0]?.url).toBe('https://openrouter.ai/api/v1/images/models');
  });

  it('asks nothing of a provider without them', async () => {
    const { fetch, calls } = stubFetch(() => json({ data: [] }));
    expect(await listModels({ provider: 'anthropic', apiKey: 'k' }, 'image', { fetch })).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe('makePicture', () => {
  it('asks OpenAI for the shape as a size', async () => {
    const { fetch, calls } = stubFetch(() =>
      json({
        created: 1,
        data: [{ b64_json: b64 }],
        usage: { input_tokens: 9, output_tokens: 1700, total_tokens: 1709 },
      }),
    );
    const made = await makePicture({ provider: 'openai', apiKey: 'k' }, 'gpt-image-2.6-flare', wanted, { fetch });
    expect(Buffer.from(made.bytes).equals(PNG)).toBe(true);
    expect(made).toMatchObject({ usage: { input: 9, output: 1700 }, usd: null });
    expect(JSON.parse(calls[0]?.body ?? '')).toMatchObject({ prompt: 'A red kite', size: '1536x1024' });
  });

  it('asks OpenRouter for a ratio, and keeps the price it says', async () => {
    const { fetch, calls } = stubFetch(() =>
      json({ data: [{ b64_json: b64 }], usage: { prompt_tokens: 9, completion_tokens: 4175, cost: 0.009 } }),
    );
    const made = await makePicture({ provider: 'openrouter', apiKey: 'k' }, 'bfl/flux', wanted, { fetch });
    expect(made).toMatchObject({ usage: { input: 9, output: 4175 }, usd: '0.009' });
    expect(JSON.parse(calls[0]?.body ?? '')).toMatchObject({ aspect_ratio: '3:2' });
  });

  it('tells a refusal for what the picture shows from other failures, and tries once', async () => {
    const failing = (status: number, message: string) => {
      const { fetch, calls } = stubFetch(() => json({ error: { message, code: 'x' } }, status));
      return { calls, made: makePicture({ provider: 'openai', apiKey: 'k' }, 'gpt-image-2', wanted, { fetch }) };
    };
    await expect(failing(400, 'Your request was rejected by the safety system.').made).rejects.toMatchObject({
      code: 'refused',
    });
    const busy = failing(500, 'Overloaded');
    await expect(busy.made).rejects.toMatchObject({ code: 'provider' });
    expect(busy.calls).toHaveLength(1);
    await expect(failing(401, 'Bad key').made).rejects.toMatchObject({ code: 'auth' });
  });

  it('refuses a connection that makes none', async () => {
    await expect(makePicture({ provider: 'anthropic', apiKey: 'k' }, 'x', wanted)).rejects.toMatchObject({
      code: 'unsupported',
    });
  });
});

it('prices OpenAI’s picture tokens at their own rate, and guesses no other', () => {
  const row = modelsDevPrice({
    text: { input: { price: 5 }, output: { price: 10 } },
    image: { output: { price: 30 } },
  });
  const usage = { input: 1000, output: 1000, cacheRead: null, cacheWrite: null, reasoning: null };
  const call = { model: 'm', at: new Date(), embedding: false, picture: true, usage };
  expect(priceUsage({ priceOf: () => row }, { ...call, provider: 'openai' })).toEqual({
    status: 'priced',
    usd: '0.035',
  });
  expect(priceUsage({ priceOf: () => row }, { ...call, provider: 'google' }).status).toBe('no-price');
});
