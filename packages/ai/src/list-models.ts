import { AiError, isRecord } from './errors';
import { getModelList } from './http';
import type { AiOptions, ListedModel } from './types';

export type ListRequest = { baseUrl: string; apiKey: string | undefined; label: string; options: AiOptions };

function listed(id: string, name: unknown, contextWindow: unknown): ListedModel {
  return {
    id,
    name: typeof name === 'string' && name !== '' ? name : id,
    contextWindow:
      typeof contextWindow === 'number' && Number.isInteger(contextWindow) && contextWindow > 0 ? contextWindow : null,
  };
}

function modelsUrl(baseUrl: string, query: Record<string, string> = {}): string {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}/models`);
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
  /(?:^|[-_/.:])(?:embed|embedding|embeddings|tts|whisper|transcribe|moderation|dall-e|image|video|flux|stable-diffusion|sdxl|realtime|audio|live|search-api|search-preview|rerank|reranker|babbage|davinci|sora|guard|bge|minilm|computer-use)(?=[-_/.:]|$)/i;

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

// OpenAI and every provider that copies its API: GET {base}/models. Together AI answers with a bare array. Context
// windows come as OpenRouter's `context_length`, Groq's `context_window` or Mistral's `max_context_length`.
export async function listOpenAiStyleModels(request: ListRequest, kind: 'chat' | 'embedding'): Promise<ListedModel[]> {
  const headers: Record<string, string> = request.apiKey ? { authorization: `Bearer ${request.apiKey}` } : {};
  const body = await getModelList(modelsUrl(request.baseUrl), headers, request.label, request.options);
  const items = Array.isArray(body) ? body : isRecord(body) ? body.data : undefined;
  if (!Array.isArray(items)) throw unreadable(request.label);
  return items.flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== 'string' || item.id === '') return [];
    if (!(kind === 'chat' ? canChat(item, item.id) : isEmbedding(item, item.id))) return [];
    return [listed(item.id, item.name, item.context_length ?? item.context_window ?? item.max_context_length)];
  });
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
      ? [listed(item.id, item.display_name, item.max_input_tokens)]
      : [],
  );
}

// Google returns 50 models unless told otherwise. The key goes in a header, not in the address, where proxies log it.
// Chat models generate content; embedding models embed it. Google names them models/<id>; its API takes the id alone.
export async function listGoogleModels(request: ListRequest, kind: 'chat' | 'embedding'): Promise<ListedModel[]> {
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
  const method = kind === 'chat' ? 'generateContent' : 'embedContent';
  return items.flatMap((item) => {
    if (!isRecord(item) || typeof item.name !== 'string') return [];
    const id = item.name.replace(/^models\//, '');
    const methods = item.supportedGenerationMethods;
    if (id === '' || !Array.isArray(methods) || !methods.includes(method)) return [];
    // Google's speech and picture models also generate content, but they cannot chat.
    if (kind === 'chat' && NOT_CHAT_NAME.test(id)) return [];
    return [listed(id, item.displayName, item.inputTokenLimit)];
  });
}
