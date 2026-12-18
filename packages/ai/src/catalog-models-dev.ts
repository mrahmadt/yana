import type { CatalogEntry, CatalogRow } from './catalog';
import { explicitLevels, REASONING_EFFORT_LEVELS } from './effort';
import { isRecord } from './errors';
import { modelsDevPrice } from './usage-price';

// models.dev's names for the hosted providers that Yana knows. Yana's ChatGPT plan is OpenAI's sign-in for open-source
// apps, which models.dev calls `openai-chatgpt`; `openai-codex` is another host.
const PROVIDERS: Readonly<Record<string, string>> = {
  anthropic: 'anthropic',
  cerebras: 'cerebras',
  deepseek: 'deepseek',
  'fireworks-ai': 'fireworks',
  'github-copilot': 'github-copilot',
  google: 'google',
  groq: 'groq',
  mistral: 'mistral',
  openai: 'openai',
  'openai-chatgpt': 'chatgpt',
  openrouter: 'openrouter',
  togetherai: 'together',
  xai: 'xai',
};

const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function flag(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

// A price in US dollars per million tokens, as a price per token. A price in another unit (characters) is not one.
function perToken(side: unknown): number | undefined {
  const { price, unit } = record(side);
  if (unit !== undefined && unit !== 'token') return undefined;
  return typeof price === 'number' && Number.isFinite(price) ? price / 1_000_000 : undefined;
}

function entryOf(model: Record<string, unknown>): CatalogEntry {
  const capabilities = record(model.capabilities);
  const reasoning = record(capabilities.reasoning);
  // models.dev lists the levels that the host takes; a model without the list takes none.
  const levels = explicitLevels(reasoning.effort) ?? [];
  const entry: CatalogEntry = {
    supported: levels,
    unsupported: REASONING_EFFORT_LEVELS.filter((level) => !levels.includes(level)),
  };
  const fallback = record(reasoning.default);
  const limit = record(model.limit);
  const text = record(record(model.cost).text);
  const inputs = record(model.modalities).input;
  const media = Array.isArray(inputs) ? inputs.filter((item) => typeof item === 'string') : undefined;
  const values = {
    mode: typeof model.type === 'string' ? model.type : undefined,
    supportsReasoning: flag(reasoning.supported),
    defaultReasoningEffort:
      fallback.type === 'effort' ? REASONING_EFFORT_LEVELS.find((level) => level === fallback.value) : undefined,
    contextWindow: positive(limit.input) ?? positive(limit.context),
    maxOutputTokens: positive(limit.output),
    inputCostPerToken: perToken(text.input),
    outputCostPerToken: perToken(text.output),
    supportsVision: media?.some((type) => type === 'image' || type.startsWith('image/')),
    supportsPdfInput: media?.includes('application/pdf'),
    supportsFunctionCalling: flag(record(capabilities.tools).supported),
  };
  for (const [name, value] of Object.entries(values)) {
    if (value !== undefined) Object.assign(entry, { [name]: value });
  }
  return entry;
}

// models.dev's v2 file: providers by models.dev's name, each with its models by the provider's own API id.
export function modelsDevRows(json: unknown): CatalogRow[] {
  if (!isRecord(json)) return [];
  return Object.entries(json).flatMap(([namespace, host]) => {
    const provider = Object.hasOwn(PROVIDERS, namespace) ? PROVIDERS[namespace] : undefined;
    if (provider === undefined || !isRecord(host) || !isRecord(host.models)) return [];
    return Object.entries(host.models).flatMap(([id, model]) =>
      isRecord(model) ? [{ provider, id, entry: entryOf(model), price: modelsDevPrice(model.cost) }] : [],
    );
  });
}
