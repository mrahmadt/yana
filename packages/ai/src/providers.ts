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
  // Whether a request with tools turns the model's thinking off.
  thinkingOffWithTools?: boolean;
};

export const KEY_PROVIDERS: readonly KeyProvider[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    kind: 'api_key',
    sdk: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    embeddings: true,
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    kind: 'api_key',
    sdk: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    embeddings: false,
  },
  {
    id: 'google',
    label: 'Google',
    kind: 'api_key',
    sdk: 'google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    embeddings: true,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    kind: 'api_key',
    sdk: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    embeddings: true,
  },
  {
    id: 'groq',
    label: 'Groq',
    kind: 'api_key',
    sdk: 'openai-compatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    embeddings: false,
  },
  {
    id: 'mistral',
    label: 'Mistral',
    kind: 'api_key',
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
    sdk: 'openai-compatible',
    baseUrl: 'https://api.x.ai/v1',
    embeddings: false,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    kind: 'api_key',
    sdk: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    embeddings: false,
    // DeepSeek thinks by default and then refuses a request with tools unless every earlier turn's reasoning comes back.
    thinkingOffWithTools: true,
  },
  {
    id: 'together',
    label: 'Together AI',
    kind: 'api_key',
    sdk: 'openai-compatible',
    baseUrl: 'https://api.together.xyz/v1',
    embeddings: true,
  },
  {
    id: 'fireworks',
    label: 'Fireworks',
    kind: 'api_key',
    sdk: 'openai-compatible',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    embeddings: true,
  },
  {
    id: 'cerebras',
    label: 'Cerebras',
    kind: 'api_key',
    sdk: 'openai-compatible',
    baseUrl: 'https://api.cerebras.ai/v1',
    embeddings: false,
  },
  {
    id: 'openai-compatible',
    label: 'Your own server',
    kind: 'server',
    sdk: 'openai-compatible',
    baseUrl: null,
    embeddings: true,
  },
];

export const PROVIDERS: readonly ProviderInfo[] = [
  ...KEY_PROVIDERS.map(({ id, label, kind }) => ({ id, label, kind })),
  { id: 'chatgpt', label: 'ChatGPT', kind: 'subscription' },
  { id: 'github-copilot', label: 'GitHub Copilot', kind: 'subscription' },
];
