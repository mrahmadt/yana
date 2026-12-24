import { describe, expect, it } from 'vitest';
import { listModels } from './ai';
import { json, stubFetch } from './test-helpers';
import { modelsDevPrice, priceUsage } from './usage-price';
import { fetchVideo, leaveVideo, startVideo, videoState } from './videos';

const google = { provider: 'google', apiKey: 'k' };
const router = { provider: 'openrouter', apiKey: 'k' };
const wanted = { prompt: 'A red kite', seconds: 5, ratio: 16 / 9 };
const image = { bytes: Buffer.from('photo'), type: 'image/jpeg' };
const model = {
  id: 'lab/clip',
  supported_durations: [-1, 4, 6, 8],
  supported_resolutions: ['2K', '480p', '768p'],
  supported_aspect_ratios: ['1:1', '16:9', '9:16'],
  supported_frame_images: ['first_frame'],
};
const ids = (models: { id: string }[]) => models.map(({ id }) => id);

describe('video models', () => {
  it('lists Google’s, and keeps them out of the chat models', async () => {
    const { fetch } = stubFetch(() =>
      json({
        models: ['gemini-3.8-flash', 'gemini-omni-1.2-flash'].map((id) => ({
          name: `models/${id}`,
          supportedGenerationMethods: ['generateContent'],
        })),
      }),
    );
    expect(ids(await listModels(google, 'video', { fetch }))).toEqual(['gemini-omni-1.2-flash']);
    expect(ids(await listModels(google, 'chat', { fetch }))).toEqual(['gemini-3.8-flash']);
  });

  it('lists OpenRouter’s that make a clip from words, and asks nothing of the others', async () => {
    const { fetch, calls } = stubFetch(() =>
      json({
        data: [
          model,
          { id: 'lab/upscale', supported_durations: null },
          { id: 'lab/avatar', supported_durations: [5], required_input_modalities: ['audio'] },
        ],
      }),
    );
    expect(ids(await listModels(router, 'video', { fetch }))).toEqual(['lab/clip']);
    expect(calls.map(({ url }) => url)).toEqual(['https://openrouter.ai/api/v1/videos/models']);
    expect(await listModels({ provider: 'openai', apiKey: 'k' }, 'video', { fetch })).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});

describe('startVideo', () => {
  const start = async (offered: object, request: Parameters<typeof startVideo>[2]) => {
    const { fetch, calls } = stubFetch(({ method }) =>
      method === 'GET' ? json({ data: [offered] }) : json({ id: 'job', status: 'pending' }, 202),
    );
    const id = await startVideo(router, 'lab/clip', request, { fetch });
    return { id, body: JSON.parse(calls.at(-1)?.body ?? '{}') };
  };

  it('asks OpenRouter for the nearest length and shape that the model offers', async () => {
    expect(await start(model, wanted)).toEqual({
      id: 'job',
      body: { model: 'lab/clip', prompt: 'A red kite', duration: 4, resolution: '768p', aspect_ratio: '16:9' },
    });
    const { body } = await start(model, { ...wanted, seconds: 10, ratio: 3 / 4, image });
    expect(body).toMatchObject({ duration: 8, aspect_ratio: '1:1' });
    expect(body.frame_images).toEqual([
      {
        type: 'image_url',
        image_url: { url: `data:image/jpeg;base64,${image.bytes.toString('base64')}` },
        frame_type: 'first_frame',
      },
    ]);
  });

  it('starts nothing from a picture with a model that takes none', async () => {
    await expect(start({ ...model, supported_frame_images: [] }, { ...wanted, image })).rejects.toMatchObject({
      code: 'unsupported',
    });
  });

  it('asks Google in the background, from words or a picture', async () => {
    const { fetch, calls } = stubFetch(() => json({ id: 'job', status: 'in_progress' }));
    expect(await startVideo(google, 'gemini-omni-1.2-flash', { ...wanted, ratio: 0.7, image }, { fetch })).toBe('job');
    expect(calls[0]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    expect(calls[0]?.headers.get('x-goog-api-key')).toBe('k');
    expect(JSON.parse(calls[0]?.body ?? '')).toMatchObject({
      input: [{ type: 'image' }, { type: 'text', text: 'A red kite' }],
      background: true,
      response_format: { duration: '5s', resolution: '720p', aspect_ratio: '9:16', delivery: 'uri' },
    });
  });

  it('says that the provider refused what the video would show', async () => {
    const { fetch } = stubFetch(() => json({ error: { message: 'Blocked by the safety filter' } }, 400));
    await expect(startVideo(google, 'gemini-omni-1.2-flash', wanted, { fetch })).rejects.toMatchObject({
      code: 'refused',
    });
  });
});

describe('videoState', () => {
  const state = (credential: typeof google, body: unknown) =>
    videoState(credential, 'job', { fetch: stubFetch(() => json(body)).fetch });

  it('reads where a finished video is, and what it took', async () => {
    const uri = 'https://generativelanguage.googleapis.com/v1beta/files/x:download?alt=media';
    expect(
      await state(google, {
        status: 'completed',
        steps: [{ type: 'thought' }, { content: [{ type: 'video', uri }] }],
        usage: { total_input_tokens: 20, total_output_tokens: 1000 },
      }),
    ).toMatchObject({ state: 'done', url: uri, usage: { input: 20, output: 1000 }, usd: null });
    expect(
      await state(router, { status: 'completed', unsigned_urls: ['https://openrouter.ai/v'], usage: { cost: 0.15 } }),
    ).toEqual({ state: 'done', url: 'https://openrouter.ai/v', usage: null, usd: '0.15' });
  });

  it('tells one that goes on from one that failed', async () => {
    expect(await state(google, { status: 'in_progress' })).toEqual({ state: 'running' });
    expect(await state(router, { status: 'pending' })).toEqual({ state: 'running' });
    expect(await state(google, { status: 'failed' })).toMatchObject({ state: 'failed' });
    expect(await state(router, { status: 'failed', error: 'Flagged by moderation' })).toMatchObject({
      message: expect.stringContaining('its rules on what videos may show'),
    });
    expect(await state(router, { status: 'completed', unsigned_urls: [] })).toMatchObject({ state: 'failed' });
  });
});

describe('fetchVideo', () => {
  it('sends the key to the provider only', async () => {
    const { fetch, calls } = stubFetch(({ url }) =>
      url.includes('openrouter.ai')
        ? new Response(null, { status: 302, headers: { location: 'https://storage.test/v.mp4' } })
        : new Response('video'),
    );
    expect(String(await fetchVideo(router, 'https://eu.openrouter.ai/v', { fetch }))).toBe('video');
    expect(calls.map(({ headers }) => headers.get('authorization'))).toEqual(['Bearer k', null]);
    for (const url of ['https://other.test/v', 'http://openrouter.ai/v', 'https://notopenrouter.ai/v'])
      await expect(fetchVideo(router, url, { fetch })).rejects.toMatchObject({ code: 'provider' });
    expect(calls).toHaveLength(2);
  });
});

it('has Google stop a video and forget it, and asks nothing of OpenRouter', async () => {
  const { fetch, calls } = stubFetch(() => json({}));
  await leaveVideo(google, 'job', true, { fetch });
  await leaveVideo(router, 'job', true, { fetch });
  expect(calls.map(({ method, url }) => `${method} ${url.split('/v1beta/')[1]}`)).toEqual([
    'POST interactions/job/cancel',
    'DELETE interactions/job',
  ]);
});

it('prices a video at the price of a video’s tokens', () => {
  const catalog = (cost: object) => ({ priceOf: () => modelsDevPrice(cost) });
  const text = { input: { price: 1.5 }, output: { price: 9 } };
  const call = {
    provider: 'google',
    model: 'gemini-omni-1.2-flash',
    at: new Date(),
    embedding: false,
    video: true,
    usage: { input: 1000, output: 28_960, cacheRead: null, cacheWrite: null, reasoning: null },
  };
  expect(priceUsage(catalog({ text, video: { output: { price: 12 } } }), call)).toEqual({
    status: 'priced',
    usd: '0.34902',
  });
  expect(priceUsage(catalog({ text }), call).status).toBe('no-price');
});
