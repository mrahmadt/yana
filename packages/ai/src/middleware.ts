import { type LanguageModel, type LanguageModelMiddleware, wrapLanguageModel } from 'ai';
import { cleanError } from './errors';

type WrappableModel = Parameters<typeof wrapLanguageModel>[0]['model'];
export type CallParams = Parameters<NonNullable<LanguageModelMiddleware['transformParams']>>[0]['params'];

// A model whose every call is changed by `transform` before it is sent, for the options that a provider always needs.
export function withParams(model: WrappableModel, transform: (params: CallParams) => CallParams): LanguageModel {
  return wrapLanguageModel({ model, middleware: { transformParams: async ({ params }) => transform(params) } });
}

// The params with `values` set in the provider options under `key`, on top of what the caller set there.
export function withProviderOptions(params: CallParams, key: string, values: Record<string, unknown>): CallParams {
  const current = params.providerOptions?.[key] ?? {};
  return { ...params, providerOptions: { ...params.providerOptions, [key]: { ...current, ...values } as never } };
}

// Anthropic reads what a request starts with from its cache only when the request asks for caching; OpenAI and most
// other providers do so by themselves. Every request asks, because a chat sends the same start again with each
// message. The provider puts the mark at the end of what was sent and moves it on as the conversation grows.
export function withAnthropicCache(params: CallParams): CallParams {
  return withProviderOptions(params, 'anthropic', { cacheControl: { type: 'ephemeral' } });
}

// A model whose failures hold nothing of what was sent: thrown, or as a stream's error part. Wrapped inside the durable
// wrapper, so that what a saved step keeps of a failure is already clean.
export function withCleanErrors(model: WrappableModel): LanguageModel {
  return wrapLanguageModel({
    model,
    middleware: {
      wrapGenerate: async ({ doGenerate }) => {
        try {
          return await doGenerate();
        } catch (error) {
          throw cleanError(error);
        }
      },
      wrapStream: async ({ doStream }) => {
        try {
          const result = await doStream();
          return {
            ...result,
            stream: result.stream.pipeThrough(
              new TransformStream({
                transform(part, controller) {
                  controller.enqueue(part.type === 'error' ? { ...part, error: cleanError(part.error) } : part);
                },
              }),
            ),
          };
        } catch (error) {
          throw cleanError(error);
        }
      },
    },
  });
}
