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
    expect(JSON.parse(calls[0]?.body ?? '')).toMatchObject({
      prompt: 'A red kite',
      size: '1536x1024',
      background: 'opaque',
    });
    await makePicture(
      { provider: 'openai', apiKey: 'k' },
      'gpt-image-2.6-flare',
      { ...wanted, transparent: true },
      { fetch },
    );
    expect(JSON.parse(calls[1]?.body ?? '')).toMatchObject({ background: 'transparent' });
  });

  it('asks OpenRouter for a ratio, and keeps the price it says', async () => {
    const { fetch, calls } = stubFetch(() =>
      json({ data: [{ b64_json: b64 }], usage: { prompt_tokens: 9, completion_tokens: 4175, cost: 0.009 } }),
    );
    const made = await makePicture({ provider: 'openrouter', apiKey: 'k' }, 'bfl/flux', wanted, { fetch });
    expect(made).toMatchObject({ usage: { input: 9, output: 4175 }, usd: '0.009' });
    expect(JSON.parse(calls[0]?.body ?? '')).toMatchObject({ aspect_ratio: '3:2' });
  });

  const source = { bytes: new Uint8Array(PNG), type: 'image/png' };
  const change = { prompt: 'Make it night', images: [source, source] };

  it('gives OpenAI the pictures to change, with no shape of its own, and says how much of the input they were', async () => {
    const seen: { url: string; form: FormData }[] = [];
    const answer = {
      data: [{ b64_json: b64 }],
      usage: { input_tokens: 1567, output_tokens: 1353, input_tokens_details: { image_tokens: 1550, text_tokens: 17 } },
    };
    const fetch = (async (url, init) => {
      seen.push({ url: String(url), form: init?.body as FormData });
      return json(answer);
    }) as typeof globalThis.fetch;
    const made = await makePicture({ provider: 'openai', apiKey: 'k' }, 'gpt-image-2', change, { fetch });
    expect(made).toMatchObject({ usage: { input: 1567, output: 1353 }, sourceTokens: 1550 });
    expect(seen[0]?.url).toBe('https://api.openai.com/v1/images/edits');
    const fields = [...(seen[0]?.form.entries() ?? [])];
    expect(fields.filter(([name]) => name.startsWith('image'))).toHaveLength(2);
    expect(fields.map(([name]) => name)).not.toContain('size');
    expect(seen[0]?.form.get('background')).toBe('opaque');
  });

  it('gives OpenRouter the pictures as references in the ordinary request', async () => {
    const { fetch, calls } = stubFetch(() => json({ data: [{ b64_json: b64 }], usage: { cost: 0.02 } }));
    const made = await makePicture({ provider: 'openrouter', apiKey: 'k' }, 'bfl/flux', change, { fetch });
    expect(made.usd).toBe('0.02');
    expect(calls[0]?.url).toBe('https://openrouter.ai/api/v1/images/generations');
    const body = JSON.parse(calls[0]?.body ?? '');
    const reference = { type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } };
    expect(body).toMatchObject({ prompt: 'Make it night', input_references: [reference, reference] });
    expect(body).not.toHaveProperty('aspect_ratio');
  });

  it('gives Google the pictures beside the words', async () => {
    const { fetch, calls } = stubFetch(() =>
      json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: b64 } }] } }] }),
    );
    await makePicture({ provider: 'google', apiKey: 'k' }, 'gemini-nano-banana-3', change, { fetch });
    expect(calls[0]?.body.split(b64)).toHaveLength(3);
    expect(calls[0]?.body).not.toContain('aspectRatio');
  });

  it('says that the model may not change pictures when they are not taken, and not when the key is wrong', async () => {
    const failing = (status: number, message: string) => {
      const { fetch } = stubFetch(() => json({ error: { message } }, status));
      return makePicture({ provider: 'openrouter', apiKey: 'k' }, 'recraft', change, { fetch });
    };
    await expect(failing(400, 'input_references is not supported')).rejects.toMatchObject({
      code: 'unsupported',
      message: expect.stringContaining('choose another'),
    });
    await expect(failing(401, 'No')).rejects.toMatchObject({ code: 'auth' });
    await expect(failing(400, 'Blocked by content policy')).rejects.toMatchObject({ code: 'refused' });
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
    image: { input: { price: 8 }, output: { price: 30 } },
  });
  const usage = { input: 1000, output: 1000, cacheRead: null, cacheWrite: null, reasoning: null };
  const call = { model: 'm', at: new Date(), embedding: false, picture: true, usage };
  expect(priceUsage({ priceOf: () => row }, { ...call, provider: 'openai' })).toEqual({
    status: 'priced',
    usd: '0.035',
  });
  expect(priceUsage({ priceOf: () => row }, { ...call, provider: 'google' }).status).toBe('no-price');
  // Pictures to change: 900 of the input at their rate; no price when how many is not known.
  expect(priceUsage({ priceOf: () => row }, { ...call, provider: 'openai', pictureInput: 900 }).usd).toBe('0.0377');
  expect(priceUsage({ priceOf: () => row }, { ...call, provider: 'openai', pictureInput: null }).status).toBe(
    'no-price',
  );
});
