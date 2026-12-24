import { createGoogle } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateImage, NoImageGeneratedError } from 'ai';
import type { Usage } from './ai';
import { AiError, isRecord, toAiError } from './errors';
import { KEY_PROVIDERS } from './providers';
import type { AiOptions, Credential } from './types';

export const PICTURE_SHAPES = ['square', 'landscape', 'portrait'] as const;
export type PictureShape = (typeof PICTURE_SHAPES)[number];

// `usd`: what the provider said the picture cost, as a decimal number in text; null when it did not say.
export type MadePicture = { bytes: Uint8Array; usage: Usage; usd: string | null };

const TIMEOUT_MS = 180_000;
const SIZES = { square: '1024x1024', landscape: '1536x1024', portrait: '1024x1536' } as const;
const RATIOS = { square: '1:1', landscape: '3:2', portrait: '2:3' } as const;

// The providers whose image models Yana lists and calls.
export const makesPictures = (provider: string) =>
  ['openai', 'google', 'openrouter', 'openai-compatible'].includes(provider);

// A refusal for what the picture would show, in the words of OpenAI, Google and OpenRouter's hosts.
const REFUSED = /moderation|safety|content.?policy|prohibited.?content|content.?filter|flagged/i;

function refused(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const status = error.statusCode;
  if (typeof status !== 'number' || status < 400 || status >= 500 || status === 401 || status === 429) return false;
  return REFUSED.test([error.message, error.responseBody].filter((part) => typeof part === 'string').join('\n'));
}

const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

// Makes one picture from words. It is asked for once: a provider may charge for a try whose answer was lost.
export async function makePicture(
  credential: Credential,
  modelId: string,
  request: { prompt: string; shape: PictureShape },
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
  const shape =
    provider.id === 'google'
      ? { aspectRatio: RATIOS[request.shape] }
      : provider.id === 'openrouter'
        ? { providerOptions: { openrouter: { aspect_ratio: RATIOS[request.shape] } } }
        : { size: SIZES[request.shape] };
  try {
    const { image, usage } = await generateImage({
      model,
      prompt: request.prompt,
      ...shape,
      maxRetries: 0,
      abortSignal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(options.signal ? [options.signal] : [])]),
    });
    return {
      bytes: image.uint8Array,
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
    throw toAiError(error, label);
  }
}
