import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogle } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { type EmbeddingModel, embed, type LanguageModel, stepCountIs, streamText, tool } from 'ai';
import { z } from 'zod';
import { chatGptLanguageModel, listChatGptModels } from './chatgpt';
import { copilotLanguageModel, listCopilotModels } from './copilot';
import { compatibleBody, withAnthropicEffort, withGoogleEffort, withOpenAiEffort } from './effort';
import { AiError, isRecord, toAiError } from './errors';
import {
  hasTranscription,
  listAnthropicModels,
  listGoogleModels,
  listOpenAiStyleModels,
  type ModelKind,
} from './list-models';
import { withAnthropicCache, withParams, withProviderOptions } from './middleware';
import { KEY_PROVIDERS, type KeyProvider } from './providers';
import type { AiOptions, ChatGptCredential, CopilotCredential, Credential, KeyCredential, ListedModel } from './types';

type Subscription = ChatGptCredential | CopilotCredential;

// Every streamed call reads its error from the stream and turns it into an AiError. Without this, the AI SDK also
// prints the error to the console, and a provider's error can hold what the person wrote.
const quiet = () => {};

function subscriptionOf(credential: Credential): Subscription | undefined {
  return 'tokens' in credential && (credential.provider === 'chatgpt' || credential.provider === 'github-copilot')
    ? credential
    : undefined;
}

type Resolved = { provider: KeyProvider; baseUrl: string; apiKey: string | undefined };

// The provider, address and key of a key or server connection. The address of a hosted provider is part of the
// catalog, so that a key is never sent anywhere else; only the person's own server takes the connection's address.
function resolve(credential: KeyCredential): Resolved {
  const provider = KEY_PROVIDERS.find(({ id }) => id === credential.provider);
  if (provider === undefined) throw new AiError('unsupported', 'Yana does not support this provider.');
  const baseUrl = provider.baseUrl ?? credential.baseUrl?.trim();
  if (!baseUrl) throw new AiError('provider', 'The connection has no server address.');
  const apiKey = credential.apiKey?.trim() || undefined;
  if (apiKey === undefined && provider.kind === 'api_key') {
    throw new AiError('auth', `The ${provider.label} connection has no API key.`);
  }
  return { provider, baseUrl: baseUrl.replace(/\/+$/, ''), apiKey };
}

function labelOf(credential: Credential): string {
  if (credential.provider === 'openai-compatible') return 'The server';
  if (credential.provider === 'chatgpt') return 'ChatGPT';
  if (credential.provider === 'github-copilot') return 'GitHub Copilot';
  return KEY_PROVIDERS.find(({ id }) => id === credential.provider)?.label ?? 'The provider';
}

export async function listModels(
  credential: Credential,
  kind: ModelKind,
  options: AiOptions = {},
): Promise<ListedModel[]> {
  const subscription = subscriptionOf(credential);
  if (subscription !== undefined) {
    if (kind !== 'chat') return [];
    return subscription.provider === 'chatgpt'
      ? listChatGptModels(subscription.tokens, options)
      : listCopilotModels(subscription.tokens, options);
  }
  const { provider, baseUrl, apiKey } = resolve(credential);
  if (kind === 'embedding' && !provider.embeddings) return [];
  if (kind === 'transcription' && !hasTranscription(provider.id)) return [];
  const request = { provider: provider.id, baseUrl, apiKey, label: labelOf(credential), options };
  switch (provider.sdk) {
    case 'anthropic':
      return kind === 'chat' ? listAnthropicModels(request) : [];
    case 'google':
      return listGoogleModels(request, kind);
    default:
      return listOpenAiStyleModels(request, kind);
  }
}

export async function languageModel(
  credential: Credential,
  modelId: string,
  options: AiOptions = {},
): Promise<LanguageModel> {
  const subscription = subscriptionOf(credential);
  if (subscription !== undefined) {
    return subscription.provider === 'chatgpt'
      ? chatGptLanguageModel(subscription.tokens, modelId, options)
      : copilotLanguageModel(subscription.tokens, modelId, options);
  }
  const { provider, baseUrl, apiKey } = resolve(credential);
  // The packages of the three vendors read a missing key from the server's environment, so they always get a string.
  const settings = { baseURL: baseUrl, apiKey: apiKey ?? '', fetch: options.fetch };
  const effort = options.reasoningEffort;
  switch (provider.sdk) {
    case 'openai':
      // OpenAI keeps what its Responses API is sent for 30 days unless told not to.
      return withParams(createOpenAI(settings)(modelId), (params) =>
        withOpenAiEffort(withProviderOptions(params, 'openai', { store: false }), effort),
      );
    case 'anthropic':
      return withParams(createAnthropic(settings)(modelId), (params) =>
        withAnthropicEffort(withAnthropicCache(params), modelId, effort),
      );
    case 'google':
      return withParams(createGoogle(settings)(modelId), (params) => withGoogleEffort(params, effort));
    case 'openai-compatible':
      return createOpenAICompatible({
        name: provider.id,
        baseURL: baseUrl,
        apiKey,
        fetch: options.fetch,
        includeUsage: provider.includeUsage ?? true,
        transformRequestBody: (body) => compatibleBody(provider.id, effort, body),
      })(modelId);
  }
}

export async function embeddingModel(
  credential: Credential,
  modelId: string,
  options: AiOptions = {},
): Promise<EmbeddingModel> {
  const unsupported = new AiError('unsupported', `${labelOf(credential)} has no embedding models that Yana can use.`);
  if (subscriptionOf(credential) !== undefined) throw unsupported;
  const { provider, baseUrl, apiKey } = resolve(credential);
  if (!provider.embeddings) throw unsupported;
  const settings = { baseURL: baseUrl, apiKey: apiKey ?? '', fetch: options.fetch };
  switch (provider.sdk) {
    case 'openai':
      return createOpenAI(settings).embeddingModel(modelId);
    case 'google':
      return createGoogle(settings).embeddingModel(modelId);
    default:
      return createOpenAICompatible({ ...settings, apiKey, name: provider.id }).embeddingModel(modelId);
  }
}

const TEST_TIMEOUT_MS = 60_000;
const TEST_PROMPT =
  'This is a connection test. Call the get_time tool once, then tell me the time in one short sentence.';

// How providers refuse tools for a model that cannot call them: Ollama, OpenRouter, vLLM (and Together AI), llama.cpp
// and Groq. The same request without tools may then succeed.
const TOOL_REFUSAL =
  /does not support tools|support tool use|tool use is not supported|tools? (are|is) not supported|`?tool calling`? is not supported|enable-auto-tool-choice|tool[_ ]choice requires|tools param requires|--jinja/i;

function refusesTools(error: unknown): boolean {
  if (!isRecord(error) || typeof error.statusCode !== 'number' || error.statusCode < 400) return false;
  const text = [error.message, error.responseBody].filter((part) => typeof part === 'string').join('\n');
  return TOOL_REFUSAL.test(text);
}

// One streamed reply, with a harmless clock tool when `withTools` is set. Streaming works on every provider, and a
// ChatGPT plan takes nothing else.
async function runTest(model: LanguageModel, withTools: boolean, signal: AbortSignal) {
  const result = streamText({
    model,
    prompt: TEST_PROMPT,
    abortSignal: signal,
    maxRetries: 0,
    onError: quiet,
    ...(withTools && {
      tools: {
        get_time: tool({
          description: 'Returns the current time.',
          inputSchema: z.object({}),
          execute: async () => ({ time: new Date().toISOString() }),
        }),
      },
      stopWhen: stepCountIs(2),
    }),
  });
  let reply = '';
  let toolUse = false;
  for await (const part of result.fullStream) {
    if (part.type === 'error') throw part.error;
    if (part.type === 'text-delta') reply += part.text;
    if (part.type === 'tool-call') toolUse = true;
  }
  return { reply: reply.trim(), toolUse };
}

export async function testModel(
  credential: Credential,
  modelId: string,
  options: AiOptions = {},
): Promise<{ ok: true; reply: string; toolUse: boolean; ms: number } | { ok: false; message: string }> {
  const started = Date.now();
  const timeout = AbortSignal.timeout(TEST_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const label = labelOf(credential);
  try {
    const model = await languageModel(credential, modelId, options);
    let outcome: { reply: string; toolUse: boolean };
    try {
      outcome = await runTest(model, true, signal);
    } catch (error) {
      if (!refusesTools(error)) throw error;
      outcome = await runTest(model, false, signal);
    }
    return { ok: true, ...outcome, ms: Date.now() - started };
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if (timeout.aborted) return { ok: false, message: `${label} did not answer within 60 seconds.` };
    return { ok: false, message: toAiError(error, label).message };
  }
}

export async function testEmbedding(
  credential: Credential,
  modelId: string,
  options: AiOptions = {},
): Promise<{ ok: true; dimensions: number } | { ok: false; message: string }> {
  const timeout = AbortSignal.timeout(TEST_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const label = labelOf(credential);
  try {
    const model = await embeddingModel(credential, modelId, options);
    const { embedding } = await embed({ model, value: 'Yana connection test', abortSignal: signal, maxRetries: 0 });
    if (embedding.length === 0) return { ok: false, message: `${label} returned an empty embedding.` };
    return { ok: true, dimensions: embedding.length };
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if (timeout.aborted) return { ok: false, message: `${label} did not answer within 60 seconds.` };
    return { ok: false, message: toAiError(error, label).message };
  }
}

// One reply as text, streamed (ChatGPT plans answer streamed requests only) and collected. No tools.
export async function generateReply(
  credential: Credential,
  modelId: string,
  request: { system: string; prompt: string; maxOutputTokens?: number; timeoutMs?: number },
  options: AiOptions = {},
): Promise<string> {
  const timeout = AbortSignal.timeout(request.timeoutMs ?? 60_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const label = labelOf(credential);
  try {
    const model = await languageModel(credential, modelId, options);
    const result = streamText({
      model,
      system: request.system,
      prompt: request.prompt,
      maxOutputTokens: request.maxOutputTokens,
      abortSignal: signal,
      maxRetries: 1,
      onError: quiet,
    });
    let text = '';
    for await (const part of result.fullStream) {
      if (part.type === 'error') throw part.error;
      if (part.type === 'text-delta') text += part.text;
    }
    return text;
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if (timeout.aborted) throw new AiError('network', `${label} did not answer in time.`);
    throw toAiError(error, label);
  }
}

export type ChatTurn = { role: 'user' | 'assistant'; content: string };

// A reply to a conversation, as the pieces of its text in the order they arrive. No tools. It ends early, without an
// error, when `options.signal` aborts; any other failure is thrown as an AiError, also after some of the text came.
export async function* streamReply(
  credential: Credential,
  modelId: string,
  request: { system: string; messages: ChatTurn[] },
  options: AiOptions = {},
): AsyncGenerator<string> {
  const label = labelOf(credential);
  try {
    const model = await languageModel(credential, modelId, options);
    const result = streamText({
      model,
      system: request.system,
      messages: request.messages,
      abortSignal: options.signal,
      maxRetries: 1,
      onError: quiet,
    });
    for await (const part of result.fullStream) {
      if (part.type === 'error') throw part.error;
      if (part.type === 'text-delta') yield part.text;
      // The provider's answer broke off: what came is not the whole reply.
      if (part.type === 'finish' && (part.finishReason === 'interrupted' || part.finishReason === 'error'))
        throw new AiError('provider', `${label} stopped before the reply was finished.`);
    }
  } catch (error) {
    if (options.signal?.aborted) return;
    throw toAiError(error, label);
  }
}
