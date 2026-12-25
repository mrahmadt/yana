import { text } from '@app/text';
import type { ProviderInfo } from './types';

// The AI SDK package that talks to a provider. Most providers copy OpenAI's API and share the OpenAI-compatible package.
export type SdkPackage = 'openai' | 'anthropic' | 'google' | 'openai-compatible';

export type KeyProvider = ProviderInfo & {
  kind: 'api_key' | 'server';
  sdk: SdkPackage;
  // Null for the person's own server, where each connection brings its address.
  baseUrl: string | null;
  embeddings: boolean;
  // Whether a streamed OpenAI-compatible request asks for token usage with stream_options. It does when absent.
  includeUsage?: boolean;
};

export const KEY_PROVIDERS: readonly KeyProvider[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    kind: 'api_key',
    keyUrl: 'https://platform.openai.com/api-keys',
    sdk: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    embeddings: true,
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    kind: 'api_key',
    keyUrl: 'https://platform.claude.com/settings/keys',
    sdk: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    embeddings: false,
  },
  {
    id: 'google',
    label: 'Google',
    kind: 'api_key',
    keyUrl: 'https://aistudio.google.com/apikey',
    sdk: 'google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    embeddings: true,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    kind: 'api_key',
    keyUrl: 'https://openrouter.ai/settings/keys',
    sdk: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    embeddings: true,
  },
  {
    id: 'groq',
    label: 'Groq',
    kind: 'api_key',
    keyUrl: 'https://console.groq.com/keys',
    sdk: 'openai-compatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    embeddings: false,
  },
  {
    id: 'mistral',
    label: 'Mistral',
    kind: 'api_key',
    keyUrl: 'https://console.mistral.ai/api-keys',
    sdk: 'openai-compatible',
    baseUrl: 'https://api.mistral.ai/v1',
    embeddings: true,
    // Mistral refuses stream_options with 422, and sends the usage without being asked.
    includeUsage: false,
  },
  {
    id: 'xai',
    label: 'xAI',
    kind: 'api_key',
    keyUrl: 'https://console.x.ai',
    sdk: 'openai-compatible',
    baseUrl: 'https://api.x.ai/v1',
    embeddings: false,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    kind: 'api_key',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    sdk: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    embeddings: false,
  },
  {
    id: 'together',
    label: 'Together AI',
    kind: 'api_key',
    keyUrl: 'https://api.together.ai/settings/api-keys',
    sdk: 'openai-compatible',
    baseUrl: 'https://api.together.xyz/v1',
    embeddings: true,
  },
  {
    id: 'fireworks',
    label: 'Fireworks',
    kind: 'api_key',
    keyUrl: 'https://app.fireworks.ai/settings/users/api-keys',
    sdk: 'openai-compatible',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    embeddings: true,
  },
  {
    id: 'cerebras',
    label: 'Cerebras',
    kind: 'api_key',
    keyUrl: 'https://cloud.cerebras.ai',
    sdk: 'openai-compatible',
    baseUrl: 'https://api.cerebras.ai/v1',
    embeddings: false,
  },
  {
    id: 'openai-compatible',
    label: text('ai.ownServer'),
    labelKey: 'ai.ownServer',
    kind: 'server',
    sdk: 'openai-compatible',
    baseUrl: null,
    embeddings: true,
  },
];

export const PROVIDERS: readonly ProviderInfo[] = [
  ...KEY_PROVIDERS.map(({ id, label, labelKey, kind, keyUrl }) => ({
    id,
    label,
    ...(labelKey && { labelKey }),
    kind,
    ...(keyUrl && { keyUrl }),
  })),
  { id: 'chatgpt', label: 'ChatGPT', kind: 'subscription' },
  { id: 'github-copilot', label: 'GitHub Copilot', kind: 'subscription' },
];
