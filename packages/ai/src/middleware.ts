import { type LanguageModel, type LanguageModelMiddleware, wrapLanguageModel } from 'ai';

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
