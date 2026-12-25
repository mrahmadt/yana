import { createGoogle } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateImage, NoImageGeneratedError } from 'ai';
import type { Usage } from './ai';
import { AiError, isRecord, REFUSED, toAiError } from './errors';
import { KEY_PROVIDERS } from './providers';
import type { AiOptions, Credential } from './types';

export const PICTURE_SHAPES = ['square', 'landscape', 'portrait'] as const;
export type PictureShape = (typeof PICTURE_SHAPES)[number];

// `usd`: what the provider said the picture cost, as a decimal number in text; null when it did not say.
// `sourceTokens`: how much of the input was the pictures it started from; null when the provider did not say.
export type MadePicture = { bytes: Uint8Array; usage: Usage; usd: string | null; sourceTokens: number | null };

const TIMEOUT_MS = 180_000;
const SIZES = { square: '1024x1024', landscape: '1536x1024', portrait: '1024x1536' } as const;
const RATIOS = { square: '1:1', landscape: '3:2', portrait: '2:3' } as const;

// The providers whose image models Yana lists and calls.
export const makesPictures = (provider: string) =>
  ['openai', 'google', 'openrouter', 'openai-compatible'].includes(provider);

function refused(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const status = error.statusCode;
  if (typeof status !== 'number' || status < 400 || status >= 500 || status === 401 || status === 429) return false;
  return REFUSED.test([error.message, error.responseBody].filter((part) => typeof part === 'string').join('\n'));
}

const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

// Whether a provider refused the pictures it was given, rather than the key, the account or the pace.
const NOT_TAKEN = [400, 404, 405, 415, 422];

// Makes one picture from words, or from words and `images`, the first being the one to change: without a shape it then
// keeps its own. It is asked for once: a provider may charge for a try whose answer was lost.
export async function makePicture(
  credential: Credential,
  modelId: string,
  request: {
    prompt: string;
    shape?: PictureShape;
    transparent?: boolean;
    images?: { bytes: Uint8Array; type: string }[];
  },
  options: AiOptions = {},
): Promise<MadePicture> {
  const provider = KEY_PROVIDERS.find(({ id }) => id === credential.provider);
  if (!provider || 'tokens' in credential || !makesPictures(provider.id))
    throw new AiError('unsupported', 'This connection cannot make pictures.');
  const label = provider.kind === 'server' ? 'The server' : provider.label;
  const baseURL = (provider.baseUrl ?? credential.baseUrl?.trim() ?? '').replace(/\/+$/, '');
  const apiKey = credential.apiKey?.trim() ?? '';
  if (!baseURL) throw new AiError('provider', 'The connection has no server address.');
  if (!apiKey && provider.kind === 'api_key')
    throw new AiError('auth', `The ${provider.label} connection has no API key.`);

  // OpenRouter says the tokens and the price in its answer, which the AI SDK does not pass on.
  let said: Record<string, unknown> = {};
  const reading: typeof fetch = async (input, init) => {
    const response = await (options.fetch ?? fetch)(input, init);
    if (!response.ok) return response;
    const text = await response.text();
    try {
      const body: unknown = JSON.parse(text);
      if (isRecord(body) && isRecord(body.usage)) said = body.usage;
    } catch {
      // Not JSON: the SDK says so.
    }
    return new Response(text, { status: response.status, headers: { 'content-type': 'application/json' } });
  };
  const model =
    provider.sdk === 'openai'
      ? createOpenAI({ baseURL, apiKey, fetch: options.fetch }).image(modelId)
      : provider.sdk === 'google'
        ? createGoogle({ baseURL, apiKey, fetch: options.fetch }).image(modelId)
        : createOpenAICompatible({
            name: provider.id,
            baseURL,
            apiKey: apiKey || undefined,
            fetch: provider.id === 'openrouter' ? reading : options.fetch,
          }).imageModel(modelId);
  const images = request.images ?? [];
  const wanted = request.shape ?? (images.length ? undefined : 'square');
  // OpenRouter takes pictures as references in the ordinary request; the others through the AI SDK's edit request.
  const router = provider.id === 'openrouter';
  const shape = router
    ? {
        providerOptions: {
          openrouter: {
            ...(wanted && { aspect_ratio: RATIOS[wanted] }),
            ...(images.length && {
              input_references: images.map(({ bytes, type }) => ({
                type: 'image_url',
                image_url: { url: `data:${type};base64,${Buffer.from(bytes).toString('base64')}` },
              })),
            }),
          },
        },
      }
    : !wanted
      ? {}
      : provider.id === 'google'
        ? { aspectRatio: RATIOS[wanted] }
        : { size: SIZES[wanted] };
  // Left to choose, OpenAI's models make a picture see-through in places when its words speak of a background.
  const background =
    provider.sdk === 'openai' && modelId.startsWith('gpt-image')
      ? { providerOptions: { openai: { background: request.transparent ? 'transparent' : 'opaque' } } }
      : {};
  try {
    const { image, usage, providerMetadata } = await generateImage({
      model,
      prompt:
        images.length && !router ? { text: request.prompt, images: images.map(({ bytes }) => bytes) } : request.prompt,
      ...shape,
      ...background,
      maxRetries: 0,
      abortSignal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(options.signal ? [options.signal] : [])]),
    });
    const [details] = Array.isArray(providerMetadata.openai?.images) ? providerMetadata.openai.images : [];
    return {
      bytes: image.uint8Array,
      sourceTokens: images.length ? count(isRecord(details) ? details.imageTokens : null) : 0,
      usage: {
        input: count(usage.inputTokens) ?? count(said.prompt_tokens),
        output: count(usage.outputTokens) ?? count(said.completion_tokens),
        cacheRead: null,
        cacheWrite: null,
        reasoning: null,
      },
      usd:
        typeof said.cost === 'number' && Number.isFinite(said.cost) && said.cost >= 0
          ? said.cost.toFixed(12).replace(/\.?0+$/, '')
          : null,
    };
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if (refused(error))
      throw new AiError(
        'refused',
        `${label} did not make this picture because of its rules on what pictures may show.`,
      );
    if (NoImageGeneratedError.isInstance(error))
      throw new AiError('provider', `${label} sent no picture. It may not allow what was asked for.`);
    const failure = toAiError(error, label);
    if (
      images.length &&
      NOT_TAKEN.includes(failure.status ?? 0) &&
      failure.code !== 'auth' &&
      failure.code !== 'rate_limited'
    )
      throw new AiError(
        'unsupported',
        `${label} did not take ${images.length === 1 ? 'the picture' : 'the pictures'} to change. The model chosen for Pictures may not change pictures, or not so many at once: the admin can choose another in the AI settings.`,
      );
    throw failure;
  }
}
