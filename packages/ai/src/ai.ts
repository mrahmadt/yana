import { anthropic, createAnthropic } from '@ai-sdk/anthropic';
import { createGoogle, google } from '@ai-sdk/google';
import { createOpenAI, openai } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { Said } from '@app/text';
import {
  type EmbeddingModel,
  embed,
  embedMany,
  type FilePart,
  type FinishReason,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  stepCountIs,
  streamText,
  type ToolResultPart,
  type ToolSet,
  tool,
} from 'ai';
import { z } from 'zod';
import { chatGptLanguageModel, listChatGptModels } from './chatgpt';
import { copilotApi, copilotLanguageModel, listCopilotModels } from './copilot';
import {
  compatibleBody,
  withAnthropicEffort,
  withAnthropicThinking,
  withGoogleEffort,
  withOpenAiEffort,
} from './effort';
import { AiError, failure, isRecord, PROVIDER, SERVER, toAiError } from './errors';
import { withGoingOn } from './go-on';
import {
  hasTranscription,
  listAnthropicModels,
  listGoogleModels,
  listOpenAiStyleModels,
  loadedWindow,
  type ModelKind,
} from './list-models';
import {
  withAnthropicCache,
  withCleanErrors,
  withOwnCallIds,
  withOwnReads,
  withParams,
  withProviderOptions,
} from './middleware';
import { makesPictures } from './pictures';
import { KEY_PROVIDERS, type KeyProvider } from './providers';
import type { AiOptions, ChatGptCredential, CopilotCredential, Credential, KeyCredential, ListedModel } from './types';
import { makesVideos } from './videos';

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
  if (credential.provider === 'openai-compatible') return SERVER;
  if (credential.provider === 'chatgpt') return 'ChatGPT';
  if (credential.provider === 'github-copilot') return 'GitHub Copilot';
  return KEY_PROVIDERS.find(({ id }) => id === credential.provider)?.label ?? PROVIDER;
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
  if (kind === 'image' && !makesPictures(provider.id)) return [];
  if (kind === 'video' && !makesVideos(provider.id)) return [];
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

// The context window of a model that the person's own server holds in memory; null elsewhere, or when it does not say.
export async function serverWindow(
  credential: Credential,
  modelId: string,
  options: AiOptions = {},
): Promise<number | null> {
  if (credential.provider !== 'openai-compatible' || subscriptionOf(credential) !== undefined) return null;
  const { provider, baseUrl, apiKey } = resolve(credential);
  return loadedWindow({ provider: provider.id, baseUrl, apiKey, label: labelOf(credential), options }, modelId);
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
        withAnthropicThinking(withAnthropicEffort(withAnthropicCache(params), modelId, effort), modelId),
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

// The provider's own search for a model's route, named web_search, or null when the route has none: Anthropic's for
// Claude (also through GitHub Copilot's Messages API), OpenAI's for the Responses API (also GitHub Copilot's GPT models
// and the ChatGPT plan), Google's for Gemini; never for the person's own server. `maxUses`: Anthropic's limit for one call.
// `cacheOnly`: OpenAI's search reads only pages it already holds, and opens no new address (while a person's file is
// in view, the owner's decision of 18 December 2026). Anthropic's and Google's only search, and need nothing.
export function ownSearchTools(
  credential: Credential,
  modelId: string,
  maxUses: number,
  cacheOnly = false,
): Record<string, unknown> | null {
  const kind = (() => {
    if (credential.provider === 'chatgpt') return 'openai';
    if (credential.provider === 'github-copilot') {
      const api = copilotApi(modelId);
      return api === 'messages' ? 'anthropic' : api === 'responses' ? 'openai' : null;
    }
    const provider = KEY_PROVIDERS.find(({ id }) => id === credential.provider);
    return provider?.sdk === 'anthropic' || provider?.sdk === 'openai' || provider?.sdk === 'google'
      ? provider.sdk
      : null;
  })();
  if (kind === 'anthropic') return { web_search: anthropic.tools.webSearch_20250305({ maxUses }) };
  if (kind === 'openai') return { web_search: openai.tools.webSearch(cacheOnly ? { externalWebAccess: false } : {}) };
  // Gemini before 3 drops Yana's own tools beside Google's search, without an error: it uses the engines.
  if (kind === 'google')
    return /gemini-(1|2)(\.|-|$)/i.test(modelId) ? null : { google_search: google.tools.googleSearch({}) };
  return null;
}

// Whether a model's route takes a PDF as itself, in a message and in a tool's result: the same routes as pictures in a
// tool's result (OpenRouter and the person's own server get its text).
export const takesPdf = (provider: string, modelId: string) => takesToolImages(provider, modelId);

// Whether a route is a vendor's own (the OpenAI, Anthropic and Google packages, GitHub Copilot, the ChatGPT plan),
// where a model that nothing describes is taken to see pictures: a refusal says otherwise, and is learned.
export function vendorRoute(provider: string): boolean {
  if (provider === 'chatgpt' || provider === 'github-copilot') return true;
  const sdk = KEY_PROVIDERS.find(({ id }) => id === provider)?.sdk;
  return sdk === 'anthropic' || sdk === 'openai' || sdk === 'google';
}

// Whether a model's route sends a picture inside a tool's result: the packages of Anthropic, OpenAI and Google, GitHub
// Copilot's Messages and Responses APIs, and the ChatGPT plan. Not OpenRouter, nor the person's own server.
export function takesToolImages(provider: string, modelId: string): boolean {
  if (provider === 'chatgpt') return true;
  if (provider === 'github-copilot') return copilotApi(modelId) !== 'chat';
  const sdk = KEY_PROVIDERS.find(({ id }) => id === provider)?.sdk;
  return sdk === 'anthropic' || sdk === 'openai' || sdk === 'google';
}

// A server that does not offer its own search, as GitHub Copilot's Claude route and the ChatGPT plan answered.
// Interactive ChatGPT replies also fall back on its generic "Bad Request". Unattended work
// requires a specific refusal before sending another request or disabling provider search.
const OWN_SEARCH_REFUSAL = /web.?search.{0,40}(not supported|unsupported|not (be )?enabled|not available)/i;
function refusesOwnSearch(error: unknown, allowGeneric: boolean): boolean {
  if (!isRecord(error) || typeof error.statusCode !== 'number' || error.statusCode !== 400) return false;
  const text = [error.message, error.responseBody].filter((part) => typeof part === 'string').join('\n');
  return OWN_SEARCH_REFUSAL.test(text) || (allowGeneric && /Bad Request/i.test(text));
}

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
): Promise<{ ok: true; reply: string; toolUse: boolean; ms: number } | ({ ok: false } & Said)> {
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
    return { ok: false, ...toAiError(error, label).said };
  }
}

export async function testEmbedding(
  credential: Credential,
  modelId: string,
  options: AiOptions = {},
): Promise<{ ok: true; dimensions: number } | ({ ok: false } & Said)> {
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
    return { ok: false, ...toAiError(error, label).said };
  }
}

// What a provider says a model call took, in tokens; null for what it does not say. Cache reads and writes are inside
// `input`.
export type Usage = {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  reasoning: number | null;
};

const counted = (value: number | undefined) => (typeof value === 'number' && value > 0 ? value : null);
const usageOf = (usage: LanguageModelUsage): Usage => ({
  input: counted(usage.inputTokens),
  output: counted(usage.outputTokens),
  cacheRead: counted(usage.inputTokenDetails?.cacheReadTokens),
  cacheWrite: counted(usage.inputTokenDetails?.cacheWriteTokens),
  reasoning: counted(usage.outputTokenDetails?.reasoningTokens),
});

// The embeddings of texts, in their order, and the tokens the provider counted. Throws an AiError, also when the
// provider takes longer than `timeoutMs`.
export async function embedTexts(
  credential: Credential,
  modelId: string,
  texts: string[],
  options: AiOptions & { timeoutMs?: number; maxRetries?: number } = {},
): Promise<{ embeddings: number[][]; tokens: number | null }> {
  if (texts.length === 0) return { embeddings: [], tokens: null };
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 10_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const label = labelOf(credential);
  try {
    const model = await embeddingModel(credential, modelId, options);
    const { embeddings, usage } = await embedMany({
      model,
      values: texts,
      abortSignal: signal,
      maxRetries: options.maxRetries ?? 1,
    });
    return { embeddings, tokens: counted(usage?.tokens) };
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if (timeout.aborted) throw new AiError('network', failure('slow', label));
    throw toAiError(error, label);
  }
}

// A reply collected whole: its text, whether it ended as the model meant it to (`stop`, not cut by the output limit),
// and what it took.
export type GeneratedReply = { text: string; finishReason: FinishReason | null; usage: Usage | null };

// One reply as text, streamed (ChatGPT plans answer streamed requests only) and collected. No tools.
export async function generateReply(
  credential: Credential,
  modelId: string,
  // `once`: the call is not made a second time after a failure that could pass, so that nothing is paid twice.
  request: { system: string; prompt: string; maxOutputTokens?: number; timeoutMs?: number; once?: boolean },
  options: AiOptions = {},
): Promise<GeneratedReply> {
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
      maxRetries: request.once ? 0 : 1,
      onError: quiet,
    });
    let text = '';
    let finishReason: FinishReason | null = null;
    let usage: Usage | null = null;
    for await (const part of result.fullStream) {
      if (part.type === 'error') throw part.error;
      if (part.type === 'text-delta') text += part.text;
      if (part.type === 'finish-step') usage = usageOf(part.usage);
      if (part.type === 'finish') finishReason = part.finishReason;
    }
    return { text, finishReason, usage };
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if (timeout.aborted) throw new AiError('network', failure('slow', label));
    throw toAiError(error, label);
  }
}

// A picture that a request carries, by reference: what a reply saves holds this, never the bytes, which are read when
// the request is built. `width` and `height` are those of the copy that is sent, for the count; `label`: the line of
// the message's words that names it, which gives way to the line that replaces the picture.
// `page`: a page of a PDF drawn as a picture.
export type ImageRef = { fileId: string; name: string; width: number; height: number; label?: string; page?: number };

// A PDF that a request carries as itself, by reference as a picture is: `cost` is what it counts, in tokens (never as
// a picture), and `bytes` the size of the original, for the limit of all PDFs in one call.
export type PdfRef = { fileId: string; name: string; pages: number; cost: number; bytes: number; label?: string };

// What a picture counts, in tokens (Anthropic's published rule; OpenAI counts less), apart from the text calibration.
export const imageTokens = (image: { width: number; height: number }) => Math.ceil((image.width * image.height) / 750);

// The bytes of a picture, or the line that takes its place when it can no longer be read, as a file deleted meanwhile.
// One conversion, for the first request and a recovered one alike.
// `gone`: the file was deleted, and the line takes the place of everything a tool's result gave of it.
export type ImageLoader = (
  file: ImageRef | PdfRef,
) => Promise<{ data: Uint8Array; mediaType: string } | { text: string; gone?: boolean }>;

// A message of the conversation. An earlier reply may carry what its tools did, as a line each; the model gets them as
// the tool calls they were, so that it knows what it did and does not copy them into its words.
// `keep`: a message of the person that later model calls of the reply never leave out to fit, as the first message of
// a task and the messages that joined it. `images` and `documents`: pictures and PDFs that go with the message, or with
// what a call gave back, before its words.
export type ChatTurn =
  | { role: 'user'; content: string; keep?: boolean; images?: ImageRef[]; documents?: PdfRef[] }
  | {
      role: 'assistant';
      content: string;
      tools?: { name: string; result: string; input?: unknown; images?: ImageRef[]; documents?: PdfRef[] }[];
    };

type ToolPart = Extract<ToolResultPart['output'], { type: 'content' }>['value'][number];

// Which picture a part of a request is, under a name no provider reads, so that a picture over the limit can give way
// to its reference line in a later call of the reply.
const TAG = 'yana';
type Tag = { fileId: string; name: string; label: string; page?: number; pdf?: { cost: number; bytes: number } };
const isPdf = (file: ImageRef | PdfRef): file is PdfRef => 'cost' in file;
const tagOf = (file: ImageRef | PdfRef) => ({
  [TAG]: {
    fileId: file.fileId,
    name: file.name,
    label: file.label ?? '',
    ...('page' in file && file.page !== undefined && { page: file.page }),
    ...(isPdf(file) && { pdf: { cost: file.cost, bytes: file.bytes } }),
  },
});
const filesOf = (each: { images?: ImageRef[]; documents?: PdfRef[] }) => [
  ...(each.documents ?? []),
  ...(each.images ?? []),
];

// The person's message with its PDFs and pictures before its words, each read by `load`. One that can no longer be
// read is its line alone, in the place of the line that named it.
async function userContent(turn: { content: string; files: (ImageRef | PdfRef)[] }, load: ImageLoader) {
  let text = turn.content;
  const parts: FilePart[] = [];
  for (const file of turn.files) {
    const loaded = await load(file);
    if ('text' in loaded)
      text =
        file.label && text.includes(file.label) ? text.replace(file.label, loaded.text) : `${loaded.text}\n${text}`;
    else
      parts.push({
        type: 'file',
        data: loaded.data,
        mediaType: loaded.mediaType,
        ...(isPdf(file) && { filename: file.name }),
        providerOptions: tagOf(file),
      });
  }
  return parts.length > 0 ? [...parts, { type: 'text' as const, text }] : text;
}

// What a tool's result gives: its words, its PDFs and its pictures, or only the lines of files deleted since. One that
// could not be read otherwise (a page not drawn) is its line beside the rest.
async function toolContent(
  text: string,
  files: (ImageRef | PdfRef)[],
  load: ImageLoader,
): Promise<ToolResultPart['output']> {
  const parts: ToolPart[] = [];
  const gone: string[] = [];
  for (const file of files) {
    const loaded = await load(file);
    if ('text' in loaded) {
      if (loaded.gone) gone.push(loaded.text);
      else parts.push({ type: 'text', text: loaded.text });
    } else
      parts.push({
        type: 'file',
        mediaType: loaded.mediaType,
        data: { type: 'data', data: Buffer.from(loaded.data).toString('base64') },
        ...(isPdf(file) && { filename: file.name }),
        providerOptions: tagOf(file),
      });
  }
  return gone.length > 0
    ? { type: 'text', value: gone.join('\n') }
    : { type: 'content', value: [{ type: 'text', text }, ...parts] };
}

// The pictures of the messages beyond `max`, and the PDFs beyond `pdfs` (or past `pdfBytes` of originals together), the
// oldest first, and then, while the messages count more than `room` (by `size`), more of the oldest, each as its
// reference line (`reference`) in place of the line that named it. The messages that `kept` holds stay held in their
// new form.
export function limitImages(
  messages: ModelMessage[],
  limit: {
    max: number;
    pdfs?: number;
    pdfBytes?: number;
    // Pictures of a screen (their file ids start with `screen:`): at most this many of the newest, within `max`.
    screens?: number;
    reference: (file: { fileId: string; name: string; page?: number; pdf?: unknown }) => string;
  },
  fit?: { room: number; size: (text: string) => number; kept?: WeakSet<object> },
): ModelMessage[] {
  const places: { message: number; part: number; result?: number; pdf?: { bytes: number }; screen?: boolean }[] = [];
  messages.forEach((message, at) => {
    if (!Array.isArray(message.content)) return;
    message.content.forEach((part, index) => {
      const tag = part.type === 'file' ? (part.providerOptions?.[TAG] as Tag | undefined) : undefined;
      if (tag) places.push({ message: at, part: index, ...(tag.pdf && { pdf: tag.pdf }) });
      if (part.type === 'tool-result' && part.output.type === 'content')
        part.output.value.forEach((inner, result) => {
          const tag = inner.type === 'file' ? (inner.providerOptions?.[TAG] as Tag | undefined) : undefined;
          if (tag)
            places.push({
              message: at,
              part: index,
              result,
              ...(tag.pdf && { pdf: tag.pdf }),
              ...(tag.fileId.startsWith('screen:') && { screen: true }),
            });
        });
    });
  });
  const total = (list: ModelMessage[]) =>
    list.reduce((sum, message) => sum + messageSize(message, fit?.size ?? (() => 0)), 0);
  let out = messages;
  const drop = (place: (typeof places)[number]) => {
    const message = out[place.message];
    if (!message || !Array.isArray(message.content)) return;
    const content = [...message.content] as Array<(typeof message.content)[number]>;
    const part = content[place.part];
    if (!part) return;
    if (place.result === undefined && part.type === 'file') {
      const tag = part.providerOptions?.[TAG] as Tag;
      const line = limit.reference(tag);
      const words = content.findIndex((each) => each.type === 'text' && tag.label && each.text.includes(tag.label));
      const named = content[words];
      if (named?.type === 'text') {
        content[words] = { ...named, text: named.text.replace(tag.label, line) };
        content.splice(place.part, 1, { type: 'text', text: '' });
      } else content[place.part] = { type: 'text', text: line };
    } else if (part.type === 'tool-result' && part.output.type === 'content' && place.result !== undefined) {
      // Only that file of the result gives way, to its line: the result's words and its other files stay.
      const inner = part.output.value[place.result];
      const tag = (inner?.providerOptions?.[TAG] ?? {}) as Tag;
      const value = [...part.output.value];
      value[place.result] = { type: 'text', text: limit.reference(tag) };
      content[place.part] = { ...part, output: { type: 'content', value } };
    }
    const changed = { ...message, content } as ModelMessage;
    if (fit?.kept?.has(message)) fit.kept.add(changed);
    out = out.map((each, at) => (at === place.message ? changed : each));
  };
  // Newest last: those before the newest `max` pictures, and the newest PDFs within their count and bytes, give way.
  const pictures = places.filter((place) => !place.pdf);
  const pdfs = places.filter((place) => place.pdf);
  const screens = pictures.filter((place) => place.screen);
  const oldScreens = new Set(screens.slice(0, Math.max(0, screens.length - (limit.screens ?? screens.length))));
  const shown = pictures.filter((place) => !oldScreens.has(place));
  const kept = new Set(shown.slice(Math.max(0, shown.length - limit.max)));
  let count = 0;
  let bytes = 0;
  for (const place of [...pdfs].reverse()) {
    bytes += place.pdf?.bytes ?? 0;
    if (count >= (limit.pdfs ?? Number.POSITIVE_INFINITY) || bytes > (limit.pdfBytes ?? Number.POSITIVE_INFINITY))
      break;
    count += 1;
    kept.add(place);
  }
  for (const place of places) if (!kept.has(place)) drop(place);
  if (fit)
    for (const place of places.filter((each) => kept.has(each))) {
      if (total(out) <= fit.room) break;
      drop(place);
    }
  // Empty text parts left where a picture was.
  return out === messages
    ? messages
    : out.map((message) => {
        if (message === messages[out.indexOf(message)] || !Array.isArray(message.content)) return message;
        const tidy = {
          ...message,
          content: (message.content as { type: string; text?: string }[]).filter(
            (part) => part.type !== 'text' || part.text !== '',
          ),
        } as ModelMessage;
        if (fit?.kept?.has(message)) fit.kept.add(tidy);
        return tidy;
      });
}

// Earlier tool calls whose inputs were not kept, as a note in the assistant's own message.
const toldCalls = (calls: { name: string; result: string }[]) =>
  `(What I did with my tools then; their inputs and full results are not kept:\n${calls
    .map((call) => `- ${call.name}: ${call.result}`)
    .join('\n')})`;

// The conversation as the AI SDK takes it. `withTools`: earlier tool calls are given only when the request offers
// tools; a provider may refuse tool calls in a request without them. A call goes as a call when its input was kept
// (the steps of a reply that goes on) or its result holds a file; any other is told in words.
// Each earlier call gets an id of its own here, nine letters and digits: a call's id is the provider's, and another
// provider may refuse it (Mistral takes nine letters and digits only). Pictures go only with `load`.
async function modelMessages(
  turns: ChatTurn[],
  withTools: boolean,
  kept?: WeakSet<object>,
  load?: ImageLoader,
): Promise<ModelMessage[]> {
  let n = 0;
  const idOf = () => `y${(n++).toString(36).padStart(8, '0')}`;
  const out: ModelMessage[] = [];
  for (const turn of turns) {
    if (turn.role === 'user') {
      const files = filesOf(turn);
      const message: ModelMessage =
        load && files.length
          ? { role: 'user', content: await userContent({ content: turn.content, files }, load) }
          : { role: 'user', content: turn.content };
      if (turn.keep) kept?.add(message);
      out.push(message);
      continue;
    }
    // A call whose input was not kept is told in words, before the reply's text. Sent as a call with an empty input,
    // a model copies it: with many in view, Claude starts a reply with a call that has no input.
    const told = withTools
      ? (turn.tools ?? []).filter((call) => call.input === undefined && filesOf(call).length === 0)
      : [];
    const calls = withTools ? (turn.tools ?? []).filter((call) => !told.includes(call)) : [];
    const content = [told.length ? toldCalls(told) : '', turn.content.trim() ? turn.content : '']
      .filter(Boolean)
      .join('\n\n');
    const text: ModelMessage[] = content ? [{ role: 'assistant', content }] : [];
    if (calls.length === 0) {
      out.push(...text);
      continue;
    }
    const ids = calls.map(idOf);
    const results = await Promise.all(
      calls.map(
        async (call, index): Promise<ToolResultPart> => ({
          type: 'tool-result',
          toolCallId: ids[index] ?? '',
          toolName: call.name,
          output:
            load && filesOf(call).length
              ? await toolContent(call.result, filesOf(call), load)
              : { type: 'text', value: call.result },
        }),
      ),
    );
    out.push(
      {
        role: 'assistant',
        content: calls.map((call, index) => ({
          type: 'tool-call',
          toolCallId: ids[index] ?? '',
          toolName: call.name,
          input: call.input ?? {},
        })),
      },
      { role: 'tool', content: results },
      ...text,
    );
  }
  return out;
}

// The size in pixels of a JPEG or PNG picture, from its first bytes; null when they do not say.
function pixelsOf(data: unknown): { width: number; height: number } | null {
  const raw = isRecord(data) && !(data instanceof Uint8Array) && 'data' in data ? data.data : data;
  const bytes =
    raw instanceof Uint8Array ? raw : typeof raw === 'string' ? Buffer.from(raw.slice(0, 87_384), 'base64') : null;
  if (!bytes || bytes.length < 24) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  for (let at = 2; at + 9 < bytes.length; ) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1] ?? 0;
    const length = ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0);
    // The frame's header (SOF0 to SOF15, without DHT, JPG and DAC) holds its height, then its width.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      return {
        height: ((bytes[at + 5] ?? 0) << 8) | (bytes[at + 6] ?? 0),
        width: ((bytes[at + 7] ?? 0) << 8) | (bytes[at + 8] ?? 0),
      };
    at += 2 + length;
  }
  return null;
}

// The largest copy that Yana sends, for a picture whose size cannot be read.
const LARGEST = { width: 1568, height: 1568 };

// What a message of a request counts: its text by `size`, each picture by its pixels and each PDF by its own cost, never
// their bytes as text.
export function messageSize(message: ModelMessage, size: (text: string) => number): number {
  let images = 0;
  const text = JSON.stringify(message.content, (_key, value: unknown) => {
    if (isRecord(value) && value.type === 'file' && typeof value.mediaType === 'string') {
      const pdf = (isRecord(value.providerOptions) ? (value.providerOptions[TAG] as Tag | undefined) : undefined)?.pdf;
      images += pdf ? pdf.cost : imageTokens(pixelsOf(value.data) ?? LARGEST);
      return { type: 'file' };
    }
    return value;
  });
  return size(text) + images;
}

// A tool that a reply may call: what it does, for the model, what it takes, and what runs. What `run` returns goes back
// to the model; a tool that throws gives the model a plain failure, never the error itself.
export type ChatTool = {
  description: string;
  input: z.ZodType;
  // `id`: the call's id, as the reply's parts name it; `step`: the model call it belongs to, from 0.
  run(input: unknown, call: { id: string; step: number }): Promise<unknown>;
  // Account for a tool's output before the next tool starts, even if the result came from a checkpoint.
  completed?: (output: unknown) => void;
  // What of `run`'s result the model is given; all of it when absent. The rest is for Yana.
  forModel?: (result: unknown) => unknown;
  // A result that gives the model words and pictures, as file_read on a picture: null for one that goes by `forModel`.
  // It may read what it gives (as the text of a PDF's pages, kept by reference in the saved result).
  forModelContent?: (
    result: unknown,
  ) =>
    | { text: string; images: ImageRef[]; documents?: PdfRef[] }
    | null
    | Promise<{ text: string; images: ImageRef[]; documents?: PdfRef[] } | null>;
  // Called before each call of the tool runs, outside the call's saved step (also when a recovered reply replays it):
  // it may wait, as for the person's approval. A call that is not allowed never runs, and the model gets `result`.
  // `ownRead`: the model's own tools (web search) or its sources gave it outside material in this or an earlier step,
  // before this call came.
  approve?: (
    input: unknown,
    call: { id: string; step: number; ownRead: boolean },
  ) => Promise<{ allowed: true } | { allowed: false; result: unknown }>;
  // Given what each call that ran gave, outside its saved step (also when a recovered reply replays it): it may wait,
  // as for an answer the call needs, and gives the call's result.
  follow?: (input: unknown, result: unknown, call: { id: string }) => Promise<unknown>;
};

// What a reply gives, in the order it comes: pieces of its text, its tool calls with what each gave back, and after
// each model call (`step`, from 0) what it took.
export type ReplyPart =
  | { type: 'text'; text: string }
  // `cut`: it ended at its length limit, so what came is not all of it. `wentOn`: the usage is that of several calls
  // (see withGoingOn).
  | { type: 'usage'; step: number; usage: Usage; incomplete?: true; cut?: true; wentOn?: true }
  // The provider ran it (`own`) and may say what it looked for with the call or with its result.
  | { type: 'tool-call'; id: string; name: string; input?: unknown; own?: true; queries?: string[] }
  | {
      type: 'tool-result';
      id: string;
      output: unknown;
      own?: true;
      action?: 'search' | 'openPage' | 'findInPage';
      queries?: string[];
    }
  // Google can report its searches at the end of a step without a tool call.
  | { type: 'search-queries'; step: number; queries: string[] }
  // `error`: why, for the server's log (the model was told the tool failed).
  | { type: 'tool-error'; id: string; error?: string }
  // A page the AI's own search found.
  | { type: 'source'; url: string; title: string }
  // The AI's own search was refused: the reply went on without it.
  | { type: 'own-search-refused' }
  // The effort limits ended the reply with a last turn: it can go on (Keep going) from `steps`.
  | { type: 'paused'; steps: SavedStep[] }
  // The reply ended at a step boundary because the person's messages wait to join its task: `steps` is what it did.
  | { type: 'handoff'; steps: SavedStep[] };

// Providers may give a single query, several together, or the first one in both forms.
function webQueries(input: unknown): string[] {
  if (!isRecord(input)) return [];
  const queries = Array.isArray(input.queries)
    ? input.queries.filter((q): q is string => typeof q === 'string' && q !== '')
    : [];
  const single = input.type === 'findInPage' ? input.pattern : input.query;
  if (typeof single === 'string' && single && !queries.includes(single)) queries.push(single);
  return queries;
}

// A finished model call of a reply, as Keep going gives it back: its text and its calls with what each gave.
// `images`: only on a step as a request sends it again, the pictures its call gave (never saved).
export type SavedStep = {
  text: string;
  calls: { id: string; name: string; input: unknown; output: unknown; images?: ImageRef[]; documents?: PdfRef[] }[];
};

// How much one reply may do: model calls, tool calls in one of them, and when it is stuck. `lastLine` ends the
// instructions of the last turn, which has no tools; `failed` tells a tool's failed result.
export type Effort = {
  turns: number;
  callsPerTurn: number;
  stuckRepeats: number;
  stuckFailedTurns: number;
  lastLine: string;
  failed: (output: unknown) => boolean;
  // Tools whose same call counts as a repeat only with the same result too, as a command that checks on progress.
  repeatsByResult?: string[];
};

type StepView = {
  toolCalls: { toolName: string; input: unknown; providerExecuted?: boolean; toolCallId?: string }[];
  content: { type: string; output?: unknown; toolCallId?: string }[];
};

// Whether the steps so far show the reply stuck: the same call made `stuckRepeats` times, or `stuckFailedTurns` steps
// in a row whose calls all failed. Worked out from the steps alone, so it comes out the same when they are replayed.
export function isStuck(
  steps: StepView[],
  effort: Pick<Effort, 'stuckRepeats' | 'stuckFailedTurns' | 'failed' | 'repeatsByResult'>,
): boolean {
  const seen = new Map<string, number>();
  for (const step of steps)
    for (const call of step.toolCalls) {
      // The provider's own search gives no query to tell its calls apart.
      if (call.providerExecuted) continue;
      const result = effort.repeatsByResult?.includes(call.toolName)
        ? step.content.find((part) => part.type === 'tool-result' && part.toolCallId === call.toolCallId)?.output
        : undefined;
      const key = `${call.toolName}:${JSON.stringify(call.input ?? null)}${
        result === undefined ? '' : `:${JSON.stringify(result)}`
      }`;
      const count = (seen.get(key) ?? 0) + 1;
      if (count >= effort.stuckRepeats) return true;
      seen.set(key, count);
    }
  let failedInRow = 0;
  for (const step of [...steps].reverse()) {
    const results = step.content.filter((part) => part.type === 'tool-result' || part.type === 'tool-error');
    if (step.toolCalls.length === 0 || results.length === 0) break;
    if (!results.every((part) => part.type === 'tool-error' || effort.failed(part.output))) break;
    if (++failedInRow >= effort.stuckFailedTurns) return true;
  }
  return false;
}

const TOOL_FAILED = 'The tool failed. Say so plainly.';
// What the model is told of a call that the person did not allow.
// `wrote`: the person wrote a new message instead of answering, which the reply answers.
export const deniedResult = (reason: string, wrote = false) => ({
  denied: true,
  reason,
  note: `The person did not allow this. Leave it undone, including through other tools, accounts or assistants. ${
    wrote
      ? 'The person wrote a new message instead; answer that message.'
      : 'Say what you left undone and continue independent work.'
  }`,
});

// The messages of a later model call within the room: the oldest leave first, never the newest message of the person
// or what follows it, and what is left starts with a message of the person.
export function fitted(
  messages: ModelMessage[],
  fit: { room: number; size: (content: string) => number; kept?: WeakSet<object> },
): ModelMessage[] {
  const sizes = messages.map((message) => messageSize(message, fit.size));
  const newest = messages.findLastIndex((message) => message.role === 'user');
  const first = fit.kept ? messages.findIndex((message) => fit.kept?.has(message)) : -1;
  const person = first >= 0 ? Math.min(first, newest) : newest;
  let from = 0;
  let total = sizes.reduce((sum, size) => sum + size, 0);
  while (total > fit.room && from < person) total -= sizes[from++] ?? 0;
  while (from < person && messages[from]?.role !== 'user') from += 1;
  if (total <= fit.room || first < 0) return from === 0 ? messages : messages.slice(from);
  // Still too long, with messages that must stay on: what the reply's model calls and tools did between them gives way,
  // oldest first, each run of calls and results whole, up to the person's newest message.
  const dropped = new Set<number>();
  for (let at = from; at < newest && total > fit.room; ) {
    if (messages[at]?.role === 'user') {
      at += 1;
      continue;
    }
    let end = at;
    while (end < newest && messages[end]?.role !== 'user') end += 1;
    for (let each = at; each < end; each += 1) {
      dropped.add(each);
      total -= sizes[each] ?? 0;
    }
    at = end;
  }
  return messages.filter((_, index) => index >= from && !dropped.has(index));
}

function sdkTools(tools: Record<string, ChatTool>, step: () => number, load?: ImageLoader) {
  const json = (chatTool: ChatTool, output: unknown) => ({
    type: 'json' as const,
    value: ((chatTool.forModel ? chatTool.forModel(output) : output) ?? null) as never,
  });
  return Object.fromEntries(
    Object.entries(tools).map(([name, chatTool]) => [
      name,
      tool({
        description: chatTool.description,
        inputSchema: chatTool.input,
        ...((chatTool.forModel || chatTool.forModelContent) && {
          toModelOutput: async ({ output }: { output: unknown }) => {
            // Its pictures are read now, also when a recovered reply replays the call from its saved result.
            const content = load ? await chatTool.forModelContent?.(output) : null;
            if (!content || !load) return json(chatTool, output);
            const files = [...(content.documents ?? []), ...content.images];
            return files.length > 0
              ? toolContent(content.text, files, load)
              : { type: 'text' as const, value: content.text };
          },
        }),
        execute: async (input: unknown, { toolCallId }: { toolCallId: string }) => {
          try {
            return await chatTool.run(input, { id: toolCallId, step: step() });
          } catch {
            throw new Error(TOOL_FAILED);
          }
        },
      }),
    ]),
  );
}

// The tools with a check before each call: an `execute` around the (durable) one, outside its saved step, asks
// `approve` (which may wait for the person); the call runs only when allowed. A call that is not allowed saves no step.
function checked(
  tools: Record<string, unknown>,
  chatTools: Record<string, ChatTool>,
  step: () => number,
  ownRead: () => boolean,
) {
  return Object.fromEntries(
    Object.entries(tools).map(([name, definition]) => {
      const { approve, follow } = chatTools[name] ?? {};
      const inner = definition as { execute?: (input: unknown, options: { toolCallId: string }) => unknown };
      if (!inner.execute) return [name, definition];
      const execute = inner.execute;
      return [
        name,
        {
          ...inner,
          execute: async (input: unknown, options: { toolCallId: string }) => {
            const answer = approve
              ? await approve(input, { id: options.toolCallId, step: step(), ownRead: ownRead() })
              : { allowed: true as const };
            if (!answer.allowed) return answer.result;
            const result = await execute(input, options);
            return follow ? follow(input, result, { id: options.toolCallId }) : result;
          },
        },
      ];
    }),
  );
}

// The durable wrappers' own failures, which no provider gave.
const isDurableFailure = (error: unknown) =>
  error instanceof Error && (error.name.startsWith('DBOS') || /workflow is deterministic/.test(error.message));

// A reply to a conversation, in the order it comes. With tools, the AI SDK's own loop calls them, one at a time, and
// goes on, for at most `maxSteps` calls of the model. A model server that refuses tools is asked again without them,
// with `systemWithoutTools`, before anything came. It ends early, without an error, when `options.signal` aborts; any other failure is thrown as an AiError, also
// after some of the reply came.
export async function* streamReply(
  credential: Credential,
  modelId: string,
  request: {
    system: string;
    messages: ChatTurn[];
    tools?: Record<string, ChatTool>;
    systemWithoutTools?: string;
    maxSteps?: number;
    maxOutputTokens?: number;
    // false: a server that refuses tools is not asked again without them, as when only the tools matter.
    withoutTools?: boolean;
    // With withoutTools false: what the error says when the server refuses the tools.
    toolsRefused?: string;
    // Told when the server refused the tools and the reply is asked again without them.
    onWithoutTools?: () => void;
    // How the model and the tools are made durable, as DBOS's wrappers do: each call saved as a step.
    durable?: { model(model: LanguageModel): LanguageModel; tools<T extends Record<string, unknown>>(tools: T): T };
    // How each later model call is kept within `room` tokens (the instructions and the messages), as `size` counts a
    // text: the oldest messages are left out first, then the instructions become `shorter` (without the chat's
    // summary); a call that still does not fit is not sent (`context`).
    // `counted` is given the provider's count of the first call, once, and says how the calls after it are fitted.
    fit?: {
      room: number;
      size: (text: string) => number;
      shorter?: string;
      counted?: (input: number) => { room: number; size: (text: string) => number } | null;
    };
    // The effort limits; without them, at most `maxSteps` model calls.
    effort?: Effort;
    // With `effort`, asked before each model call after the first: true makes it the last turn, as at the limit.
    lastTurnNow?: () => boolean;
    // A completed provider call may be followed by a long tool that the person stops.
    onModelUsage?: (step: number, usage: Usage, wentOn?: true) => Promise<void>;
    // How often an answer that is cut at its length limit goes on by itself, in each model call; not set: never.
    goOn?: number;
    // Asked after each step that called Yana's tools, with the number of steps so far: true ends the reply there, so
    // that another reply takes its task on with the person's new messages. It must give the same answer when a
    // recovered reply asks again (the server saves it as a step).
    boundary?: (steps: number) => Promise<boolean>;
    // The provider's own search tool, offered in place of the tools named in `replaces`; when the provider refuses it,
    // the same reply goes on with those tools instead.
    ownSearch?: { tools: Record<string, unknown>; replaces: string[]; requireExplicitRefusal?: boolean };
    // Reads the pictures that the messages and the tools' results name; without it, none are sent.
    images?: ImageLoader;
    // The most pictures in each model call, the newest, with what an older one is replaced by. A later call also turns
    // its oldest pictures into their lines before it leaves out messages to fit.
    // The ids of the reply's calls so far: a later call with a taken id gets one of its own (see withOwnCallIds). Not
    // set: the provider's ids, as a reply that began before this did.
    callIds?: string[];
    // Whether the reply ends after the step that just ended, without another model call.
    stopNow?: () => boolean;
    // How often the AI SDK tries a failed call again by itself (1 unless said): 0 where the caller retries.
    maxRetries?: number;
    // A caller that retries connection failures must distinguish them from interrupted output.
    protectProgress?: boolean;
    // PDFs too: at most `pdfs`, and `pdfBytes` of originals together.
    imageLimit?: {
      max: number;
      pdfs?: number;
      pdfBytes?: number;
      screens?: number;
      reference: (file: { fileId: string; name: string; page?: number; pdf?: unknown }) => string;
    };
  },
  options: AiOptions = {},
): AsyncGenerator<ReplyPart> {
  const label = labelOf(credential);
  let tools = request.tools && Object.keys(request.tools).length > 0 ? request.tools : undefined;
  let ownSearch = request.ownSearch;
  let gave = false;
  for (;;) {
    try {
      // A failure is cleaned before the durable wrapper saves it: never the request, which holds the pictures.
      const plain = withCleanErrors(
        (await languageModel(credential, modelId, options)) as Parameters<typeof withCleanErrors>[0],
        request.protectProgress,
      );
      const durable = request.durable ? request.durable.model(plain) : plain;
      // Each call with an id of its own in the reply, also after Keep going (`callIds`: the ids that it has already).
      // Whether the model's own tools gave it outside material yet, for the checks before Yana's tools run.
      let ownRead = false;
      const whole = request.goOn
        ? withGoingOn(
            durable as Parameters<typeof withGoingOn>[0],
            request.goOn,
            () => wentOn.add(current),
            isDurableFailure,
          )
        : durable;
      const reading = withOwnReads(whole as Parameters<typeof withOwnReads>[0], () => {
        ownRead = true;
      });
      const model = request.callIds
        ? withOwnCallIds(reading as Parameters<typeof withOwnCallIds>[0], new Set(request.callIds))
        : reading;
      let current = 0;
      const wentOn = new Set<number>();
      let fitting = request.fit;
      let lastTurn = false;
      let handoff = false;
      const keep = new WeakSet<object>();
      const effort = request.effort;
      const kept =
        tools && ownSearch
          ? Object.fromEntries(Object.entries(tools).filter(([name]) => !ownSearch?.replaces.includes(name)))
          : tools;
      const local = kept && Object.keys(kept).length > 0 ? sdkTools(kept, () => current, request.images) : undefined;
      const offered: ToolSet | undefined =
        local || ownSearch
          ? ({
              ...(local &&
                checked(
                  request.durable ? request.durable.tools(local) : local,
                  kept ?? {},
                  () => current,
                  () => ownRead,
                )),
              ...ownSearch?.tools,
            } as ToolSet)
          : undefined;
      const result = streamText({
        model,
        system: tools || !request.tools ? request.system : (request.systemWithoutTools ?? request.system),
        messages: await modelMessages(request.messages, Boolean(tools), keep, request.images),
        abortSignal: options.signal,
        maxRetries: request.maxRetries ?? 1,
        onError: quiet,
        ...(request.onModelUsage && {
          onLanguageModelCallEnd: ({ usage }) =>
            request.onModelUsage?.(current, usageOf(usage), wentOn.has(current) || undefined),
        }),
        maxOutputTokens: request.maxOutputTokens,
        ...((request.fit || effort || request.imageLimit) && {
          prepareStep: ({ stepNumber, messages, steps }) => {
            current = stepNumber;
            const input = stepNumber === 1 && !wentOn.has(0) ? steps[0]?.usage.inputTokens : undefined;
            if (fitting && input) fitting = { ...fitting, ...fitting.counted?.(input) };
            const fit = fitting;
            const system = tools || !request.tools ? request.system : (request.systemWithoutTools ?? request.system);
            // The last turn, at the limit or when stuck: no tool calls, and a message at the end that says so. The tools
            // are still sent, as Anthropic refuses earlier calls in a request that defines no tools; the instructions
            // stay the same, as Anthropic refuses earlier thinking under other instructions (and the cache is kept).
            lastTurn = Boolean(
              effort &&
                offered &&
                (stepNumber >= effort.turns - 1 ||
                  isStuck(steps as unknown as StepView[], effort) ||
                  (stepNumber > 0 && request.lastTurnNow?.())),
            );
            const ending: ModelMessage[] = lastTurn && effort ? [{ role: 'user', content: effort.lastLine }] : [];
            const last = lastTurn ? { toolChoice: 'none' as const } : {};
            // One count of pictures for the whole call: the person's, the restored reads' and those the reply read.
            const limit = request.imageLimit;
            const capped = limit
              ? limitImages(messages, limit, { room: Number.POSITIVE_INFINITY, size: () => 0, kept: keep })
              : messages;
            if (stepNumber === 0 || !fit)
              return { ...last, ...((lastTurn || capped !== messages) && { messages: [...capped, ...ending] }) };
            for (const instructions of [system, fit.shorter].filter((each) => each !== undefined)) {
              const room =
                fit.room - fit.size(instructions) - ending.reduce((sum, m) => sum + fit.size(String(m.content)), 0);
              // Pictures give way first, the oldest first, then whole messages.
              const lighter = limit ? limitImages(capped, limit, { room, size: fit.size, kept: keep }) : capped;
              const fits = fitted(lighter, { room, size: fit.size, kept: keep });
              if (fits.reduce((sum, message) => sum + messageSize(message, fit.size), 0) <= room)
                return { ...last, instructions, messages: [...fits, ...ending] };
            }
            throw new AiError('context', failure('chatTooLong', label));
          },
        }),
        ...(offered && {
          tools: offered,
          stopWhen: [
            stepCountIs(effort?.turns ?? request.maxSteps ?? 6),
            // The reply ends after this step, with no other model call (as after Stop, or a request that no one answered).
            () => request.stopNow?.() ?? false,
            async ({ steps }) => {
              const boundary = request.boundary;
              const last = steps.at(-1);
              if (!boundary || !last?.toolCalls.some((call) => !call.providerExecuted)) return false;
              if (await boundary(steps.length)) handoff = true;
              return handoff;
            },
          ],
          // Calls of one step run one after another: two saves of the same notes must not read them at once.
          toolCallConcurrency: 1,
          // A replay skips execute, but the page must still consume its part of the budget.
          onToolExecutionEnd: ({ toolCall, toolOutput }) => {
            if (toolOutput.type === 'tool-result') kept?.[toolCall.toolName]?.completed?.(toolOutput.output);
          },
        }),
      });
      let step = 0;
      // Google can repeat a tool call's queries in the metadata at the end of the same step.
      const reported = new Set<string>();
      for await (const part of result.fullStream) {
        if (part.type === 'error') throw part.error;
        if (part.type === 'finish-step') {
          const google = part.providerMetadata?.google;
          if (google) {
            const reports = Array.isArray(google.groundingMetadataPerRequest)
              ? google.groundingMetadataPerRequest
              : [google.groundingMetadata];
            const queries = reports
              .flatMap((report) => (isRecord(report) ? webQueries({ queries: report.webSearchQueries }) : []))
              .filter((query) => !reported.has(query));
            if (queries.length) yield { type: 'search-queries', step, queries };
          }
          reported.clear();
          yield {
            type: 'usage',
            step,
            usage: usageOf(part.usage),
            ...(part.finishReason !== 'stop' && { incomplete: true as const }),
            ...(part.finishReason === 'length' && { cut: true as const }),
            ...(wentOn.has(step) && { wentOn: true as const }),
          };
          step++;
        }
        if (part.type === 'text-delta' && part.text !== '') {
          gave = true;
          yield { type: 'text', text: part.text };
        }
        if (part.type === 'tool-call') {
          gave = true;
          const queries = part.providerExecuted ? webQueries(part.input) : [];
          for (const query of queries) reported.add(query);
          yield {
            type: 'tool-call',
            id: part.toolCallId,
            name: part.toolName,
            ...(!part.providerExecuted && { input: part.input }),
            ...(part.providerExecuted && { own: true as const, ...(queries.length && { queries }) }),
          };
        }
        if (part.type === 'tool-result') {
          const action = part.providerExecuted && isRecord(part.output) ? part.output.action : undefined;
          const kind = isRecord(action) ? action.type : undefined;
          const queries = webQueries(action);
          for (const query of queries) reported.add(query);
          yield {
            type: 'tool-result',
            id: part.toolCallId,
            output: part.output,
            ...(part.providerExecuted && { own: true as const }),
            ...((kind === 'search' || kind === 'openPage' || kind === 'findInPage') && { action: kind }),
            ...(queries.length && { queries }),
          };
        }
        if (part.type === 'tool-error')
          yield {
            type: 'tool-error',
            id: part.toolCallId,
            error: part.error instanceof Error ? part.error.message : String(part.error),
          };
        if (part.type === 'source' && part.sourceType === 'url')
          yield { type: 'source', url: part.url, title: part.title ?? '' };
        // The provider's answer broke off: what came is not the whole reply.
        if (part.type === 'finish' && (part.finishReason === 'interrupted' || part.finishReason === 'error'))
          throw new AiError('provider', failure('brokeOff', label));
      }
      if (lastTurn || handoff) {
        const steps = (await result.steps).map(
          (each): SavedStep => ({
            text: each.text,
            calls: each.toolCalls
              .filter((call) => !call.providerExecuted)
              .map((call) => ({
                id: call.toolCallId,
                name: call.toolName,
                input: call.input,
                output: each.toolResults.find((item) => item.toolCallId === call.toolCallId)?.output ?? null,
              })),
          }),
        );
        yield handoff ? { type: 'handoff', steps } : { type: 'paused', steps };
      }
      return;
    } catch (error) {
      if (options.signal?.aborted) return;
      // The durable wrappers' own failures, as a saved step that no longer matches the code, are not the provider's.
      if (isDurableFailure(error)) throw error;
      if (
        ownSearch &&
        !gave &&
        refusesOwnSearch(error, credential.provider === 'chatgpt' && !ownSearch.requireExplicitRefusal)
      ) {
        ownSearch = undefined;
        yield { type: 'own-search-refused' };
        continue;
      }
      if (tools && !gave && request.withoutTools !== false && refusesTools(error)) {
        tools = undefined;
        request.onWithoutTools?.();
        continue;
      }
      if (tools && !gave && request.withoutTools === false && request.toolsRefused && refusesTools(error))
        throw new AiError('provider', request.toolsRefused);
      throw toAiError(error, label);
    }
  }
}
