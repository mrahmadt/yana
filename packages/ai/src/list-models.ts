import { anthropicEfforts, listedEfforts, type ReasoningEffort } from './effort';
import { AiError, isRecord } from './errors';
import { getModelList } from './http';
import type { AiOptions, ListedModel } from './types';

export type ModelKind = 'chat' | 'embedding' | 'transcription' | 'image' | 'video';

export type ListRequest = {
  provider: string;
  baseUrl: string;
  apiKey: string | undefined;
  label: string;
  options: AiOptions;
};

function listed(id: string, name: unknown, contextWindow: unknown, efforts?: ReasoningEffort[]): ListedModel {
  return {
    id,
    name: typeof name === 'string' && name !== '' ? name : id,
    contextWindow:
      typeof contextWindow === 'number' && Number.isInteger(contextWindow) && contextWindow > 0 ? contextWindow : null,
    ...(efforts !== undefined && { reasoningEffortLevels: efforts }),
  };
}

function modelsUrl(baseUrl: string, query: Record<string, string> = {}, path = 'models'): string {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}/${path}`);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  return url.toString();
}

function unreadable(label: string): AiError {
  return new AiError('provider', `${label} sent a model list that could not be read.`);
}

// The kinds of model that a provider can name in `type` (Together AI) and that cannot chat.
const NOT_CHAT_TYPES = new Set([
  'embedding',
  'embeddings',
  'image',
  'moderation',
  'rerank',
  'audio',
  'audio_transcription',
  'speech-to-text',
  'transcribe',
  'transcription',
  'video',
]);

// Words of a model id that mark a model which cannot chat. A word sits between separators, so that a chat model whose
// name only holds one of them inside a longer word stays.
const NOT_CHAT_NAME =
  /(?:^|[-_/.:])(?:embed|embedding|embeddings|tts|whisper|transcribe|moderation|dall-e|image|nano-banana|video|flux|stable-diffusion|sdxl|realtime|audio|live|search-api|search-preview|rerank|reranker|babbage|davinci|sora|guard|bge|minilm|computer-use)(?=[-_/.:]|$)/i;

const EMBEDDING_NAME = /(?:^|[-_/.:])(?:embed|embedding|embeddings|bge|e5|gte|nomic)(?=[-_/.:]|$)/i;

// Whether a model in an OpenAI-style list can chat: by what the provider says of it where it says something (Together
// AI's `type`, OpenRouter's modalities, Mistral's capabilities), and by its name otherwise.
function canChat(item: Record<string, unknown>, id: string): boolean {
  if (typeof item.type === 'string' && NOT_CHAT_TYPES.has(item.type)) return false;
  const architecture = isRecord(item.architecture) ? item.architecture : {};
  const { input_modalities: inputs, output_modalities: outputs } = architecture;
  if ([inputs, outputs].some((modalities) => Array.isArray(modalities) && !modalities.includes('text'))) return false;
  const capabilities = isRecord(item.capabilities) ? item.capabilities : {};
  if (capabilities.completion_chat === false) return false;
  const saysText = (Array.isArray(outputs) && outputs.includes('text')) || capabilities.completion_chat === true;
  return saysText || !NOT_CHAT_NAME.test(id);
}

function isEmbedding(item: Record<string, unknown>, id: string): boolean {
  return ['embedding', 'embeddings'].includes(String(item.type).toLowerCase()) || EMBEDDING_NAME.test(id);
}

// The speech-to-text models that hosted providers serve through an OpenAI-style transcription route. A provider's own
// list also names models that this route does not take, so only these are kept.
const HOSTED_TRANSCRIPTION: Readonly<Record<string, readonly string[]>> = {
  openai: ['gpt-transcribe'],
  xai: ['grok-voice-transcribe-2.0'],
  groq: ['whisper-large-v3', 'whisper-large-v3-turbo'],
  openrouter: ['mistralai/voxtral-mini-transcribe-3-0'],
  mistral: [
    'voxtral-mini-transcribe-3-0',
    'voxtral-mini-transcribe-3',
    'voxtral-small-transcribe-3-0',
    'voxtral-small-transcribe-3',
    'voxtral-mini-transcribe-latest',
    'voxtral-small-transcribe-latest',
  ],
};

// Google's models for a finished recording; its live ones take another route.
const GOOGLE_TRANSCRIPTION: readonly string[] = ['gemini-transcribe-1', 'gemini-3.5-transcribe'];

const TRANSCRIPTION_TYPES = ['transcription', 'transcribe', 'audio_transcription', 'speech-to-text'];

// On the person's own server: a model whose type or name says that it transcribes, and that is not a live voice model.
function isTranscription(item: Record<string, unknown>, id: string): boolean {
  return (
    id.length <= 200 &&
    (TRANSCRIPTION_TYPES.includes(String(item.type).toLowerCase()) ||
      (/(?:^|[-_/.:])(?:whisper|transcribe)(?=[-_/.:]|$)/i.test(id) &&
        !/(?:^|[-_/.:])(?:realtime|live)(?=[-_/.:]|$)/i.test(id)))
  );
}

// Whether a provider has speech-to-text models that Yana can list.
export function hasTranscription(provider: string): boolean {
  return provider === 'google' || provider === 'openai-compatible' || Object.hasOwn(HOSTED_TRANSCRIPTION, provider);
}

// Whether a model makes a picture from words alone. OpenRouter says what each takes and gives: one that must be given a
// picture, or that gives a drawing in SVG, is left out. Elsewhere its type or its name says it.
const IMAGE_NAME = /(?:^|[-_/.:])(?:dall-e|image|flux|stable-diffusion|sdxl)(?=[-_/.:]|$)/i;
function isImage(provider: string, item: Record<string, unknown>, id: string): boolean {
  if (provider === 'openai') return /^gpt-image-/.test(id);
  if (provider !== 'openrouter') return String(item.type).toLowerCase() === 'image' || IMAGE_NAME.test(id);
  const architecture = isRecord(item.architecture) ? item.architecture : {};
  const parameters = isRecord(item.supported_parameters) ? item.supported_parameters : {};
  const references = isRecord(parameters.input_references) ? parameters.input_references.min : undefined;
  const formats = isRecord(parameters.output_format) ? parameters.output_format.values : undefined;
  const takesWords = !Array.isArray(architecture.input_modalities) || architecture.input_modalities.includes('text');
  const drawing = Array.isArray(formats) && formats.every((format) => format === 'svg');
  return takesWords && !(Number(references) > 0) && !drawing;
}

// Whether a model of OpenRouter's makes a video from words: one that edits, enlarges or lends a face a voice has no
// length to choose, or must be given something else.
function isVideo(item: Record<string, unknown>): boolean {
  const { supported_durations: lengths, required_input_modalities: needs } = item;
  return (
    Array.isArray(lengths) && lengths.length > 0 && !(Array.isArray(needs) && needs.some((each) => each !== 'text'))
  );
}

// OpenAI and every provider that copies its API: GET {base}/models. Together AI answers with a bare array. Context
// windows come as OpenRouter's `context_length`, Groq's `context_window` or Mistral's `max_context_length`; on the person's
// own server as vLLM's `max_model_len` or llama.cpp's `meta.n_ctx`.
export async function listOpenAiStyleModels(request: ListRequest, kind: ModelKind): Promise<ListedModel[]> {
  const headers: Record<string, string> = request.apiKey ? { authorization: `Bearer ${request.apiKey}` } : {};
  // OpenRouter lists its speech-to-text models only when asked for them.
  const query: Record<string, string> =
    kind === 'transcription' && request.provider === 'openrouter' ? { output_modalities: 'transcription' } : {};
  // Listing models also checks the key, but OpenRouter's list is open to anyone: it is asked about the key itself.
  if (kind === 'chat' && request.provider === 'openrouter')
    await getModelList(`${request.baseUrl}/key`, headers, request.label, request.options);
  // OpenRouter keeps its image and its video models in lists of their own.
  const path =
    request.provider === 'openrouter' && (kind === 'image' || kind === 'video') ? `${kind}s/models` : 'models';
  const body = await getModelList(modelsUrl(request.baseUrl, query, path), headers, request.label, request.options);
  const items = Array.isArray(body) ? body : isRecord(body) ? body.data : undefined;
  if (!Array.isArray(items)) throw unreadable(request.label);
  const hosted = HOSTED_TRANSCRIPTION[request.provider];
  const wanted = (item: Record<string, unknown>, id: string) => {
    if (kind === 'chat') return canChat(item, id);
    if (kind === 'embedding') return isEmbedding(item, id);
    if (kind === 'image') return isImage(request.provider, item, id);
    if (kind === 'video') return isVideo(item);
    return hosted ? hosted.includes(id) : isTranscription(item, id);
  };
  return items.flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== 'string' || item.id === '' || !wanted(item, item.id)) return [];
    const window =
      item.context_length ??
      item.context_window ??
      item.max_context_length ??
      item.max_model_len ??
      (isRecord(item.meta) ? item.meta.n_ctx : undefined);
    const model = listed(
      item.id,
      item.name,
      window,
      kind === 'chat' ? listedEfforts(request.provider, item) : undefined,
    );
    // OpenRouter says which inputs a model takes: pictures among them or not.
    const inputs = isRecord(item.architecture) ? item.architecture.input_modalities : undefined;
    return [kind === 'chat' && Array.isArray(inputs) ? { ...model, vision: inputs.includes('image') } : model];
  });
}

// The context window that the person's own server gave a model it holds in memory, from Ollama's or LM Studio's own API
// beside the OpenAI-style one: their lists say nothing of it. Null when neither tells.
export async function loadedWindow(request: ListRequest, model: string): Promise<number | null> {
  const root = request.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
  const headers: Record<string, string> = request.apiKey ? { authorization: `Bearer ${request.apiKey}` } : {};
  const ask = (path: string) =>
    getModelList(`${root}${path}`, headers, request.label, request.options).catch(() => undefined);
  const held = (body: unknown, list: string, name: string, size: string) => {
    const items = isRecord(body) ? body[list] : undefined;
    const item = Array.isArray(items) ? items.find((each) => isRecord(each) && each[name] === model) : undefined;
    return listed(model, undefined, item?.[size]).contextWindow;
  };
  return (
    held(await ask('/api/ps'), 'models', 'name', 'context_length') ??
    held(await ask('/api/v0/models'), 'data', 'id', 'loaded_context_length')
  );
}

// Anthropic returns 20 models unless it is told how many it may return.
export async function listAnthropicModels(request: ListRequest): Promise<ListedModel[]> {
  const headers: Record<string, string> = { 'anthropic-version': '2023-06-01' };
  if (request.apiKey) headers['x-api-key'] = request.apiKey;
  const body = await getModelList(
    modelsUrl(request.baseUrl, { limit: '1000' }),
    headers,
    request.label,
    request.options,
  );
  const items = isRecord(body) ? body.data : undefined;
  if (!Array.isArray(items)) throw unreadable(request.label);
  return items.flatMap((item) =>
    isRecord(item) && typeof item.id === 'string' && item.id !== ''
      ? [listed(item.id, item.display_name, item.max_input_tokens, anthropicEfforts(item))]
      : [],
  );
}

// Google returns 50 models unless told otherwise. The key goes in a header, not in the address, where proxies log it.
// Chat models generate content; embedding models embed it. Google names them models/<id>; its API takes the id alone.
export async function listGoogleModels(request: ListRequest, kind: ModelKind): Promise<ListedModel[]> {
  const headers: Record<string, string> = request.apiKey ? { 'x-goog-api-key': request.apiKey } : {};
  const body = await getModelList(
    modelsUrl(request.baseUrl, { pageSize: '1000' }),
    headers,
    request.label,
    request.options,
  );
  // A list with no models has no `models` at all.
  const items = isRecord(body) ? (body.models ?? []) : undefined;
  if (!Array.isArray(items)) throw unreadable(request.label);
  const method = kind === 'embedding' ? 'embedContent' : 'generateContent';
  return items.flatMap((item) => {
    if (!isRecord(item) || typeof item.name !== 'string') return [];
    const id = item.name.replace(/^models\//, '');
    if (kind === 'transcription') return GOOGLE_TRANSCRIPTION.includes(id) ? [listed(id, item.displayName, null)] : [];
    const methods = item.supportedGenerationMethods;
    if (id === '' || !Array.isArray(methods) || !methods.includes(method)) return [];
    // Google's speech, picture and video models also generate content, but they cannot chat.
    const video = /^gemini-omni-/i.test(id);
    if (kind === 'chat' && (video || NOT_CHAT_NAME.test(id))) return [];
    if (kind === 'video' && !video) return [];
    if (kind === 'image' && !/(?:^|-)(?:image|nano-banana)(?=-|$)/i.test(id)) return [];
    const efforts = kind === 'chat' && item.thinking === false ? [] : undefined;
    return [listed(id, item.displayName, item.inputTokenLimit, efforts)];
  });
}
