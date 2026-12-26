import { modelsDevRows } from './catalog-models-dev';
import { explicitLevels, REASONING_EFFORT_LEVELS, type ReasoningEffort, sendable } from './effort';
import { isRecord } from './errors';
import { modelKey } from './model-key';
import type { ListedModel } from './types';
import { litellmPrice, type PriceRow } from './usage-price';

export type CatalogSource = 'models.dev' | 'litellm';

// Where each source keeps its model file. models.dev's v2 file is experimental, and holds its ChatGPT-plan providers
// only when asked for them.
export const CATALOG_URLS: Readonly<Record<CatalogSource, string>> = {
  'models.dev': 'https://models.dev/experimental/v2.0/api.json?include=openai-codex,openai-chatgpt',
  litellm: 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json',
};

export type CatalogEntry = {
  mode?: string;
  supportsReasoning?: boolean;
  defaultReasoningEffort?: ReasoningEffort;
  // Levels that the row says the model takes, and levels that it says the model does not take. A row with an explicit
  // list of levels counts every level outside the list as one that the model does not take.
  supported: ReasoningEffort[];
  unsupported: ReasoningEffort[];
  contextWindow?: number;
  maxOutputTokens?: number;
  inputCostPerToken?: number;
  outputCostPerToken?: number;
  supportsVision?: boolean;
  supportsPdfInput?: boolean;
  supportsFunctionCalling?: boolean;
};

// `lookup` finds what a model can do, also through the model's vendor for a subscription. `priceOf` finds only the
// provider's own price for that model: the ChatGPT plan, whose rows say nothing is charged, is priced as OpenAI's API.
export type ModelCatalog = {
  lookup(provider: string, modelId: string): CatalogEntry | undefined;
  priceOf(provider: string, modelId: string): PriceRow | undefined;
  // Whether the file has exactly this model, or the same without a release date, so that its name is public.
  lists(provider: string, modelId: string): boolean;
};

// A model of a source's file, under Yana's name for its provider and the provider's own model id.
export type CatalogRow = { provider: string; id: string; entry: CatalogEntry; price?: PriceRow };

// LiteLLM's provider names for the hosted providers that Yana knows. A catalog row never describes the person's own
// server, whose model ids are its own.
const PROVIDERS: Readonly<Record<string, string>> = {
  anthropic: 'anthropic',
  cerebras: 'cerebras',
  chatgpt: 'chatgpt',
  deepseek: 'deepseek',
  fireworks_ai: 'fireworks',
  gemini: 'google',
  github_copilot: 'github-copilot',
  groq: 'groq',
  mistral: 'mistral',
  openai: 'openai',
  openrouter: 'openrouter',
  together_ai: 'together',
  xai: 'xai',
};

// A subscription serves the models of the vendors, which a file may describe only under the vendor. Every real file
// describes them.
const VENDORS = ['openai', 'anthropic', 'google'];

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function flag(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function entryOf(row: Record<string, unknown>): CatalogEntry {
  const list = explicitLevels(row.reasoning_effort_levels);
  const flagged = (value: boolean) =>
    REASONING_EFFORT_LEVELS.filter((level) => row[`supports_${level}_reasoning_effort`] === value);
  const unsupported = flagged(false);
  const fallback = row.default_reasoning_effort;
  const entry: CatalogEntry = {
    supported: list ?? flagged(true),
    unsupported: list ? REASONING_EFFORT_LEVELS.filter((level) => !list.includes(level)) : unsupported,
  };
  if (typeof row.mode === 'string') entry.mode = row.mode;
  if (typeof row.supports_reasoning === 'boolean') entry.supportsReasoning = row.supports_reasoning;
  const defaultLevel = REASONING_EFFORT_LEVELS.find((level) => level === fallback);
  if (defaultLevel) entry.defaultReasoningEffort = defaultLevel;
  const numbers = {
    contextWindow: positive(row.max_input_tokens),
    maxOutputTokens: positive(row.max_output_tokens),
    inputCostPerToken: typeof row.input_cost_per_token === 'number' ? row.input_cost_per_token : undefined,
    outputCostPerToken: typeof row.output_cost_per_token === 'number' ? row.output_cost_per_token : undefined,
    supportsVision: flag(row.supports_vision),
    supportsPdfInput: flag(row.supports_pdf_input),
    supportsFunctionCalling: flag(row.supports_function_calling),
  };
  for (const [name, value] of Object.entries(numbers)) {
    if (value !== undefined) Object.assign(entry, { [name]: value });
  }
  return entry;
}

const keyOf = (provider: string, id: string) => `${provider}\n${id}`;
const RELEASE_DATE = /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/;

// LiteLLM's model_prices_and_context_window.json. Keys often carry the provider's prefix
// (gemini/gemini-3-flash-preview), which the provider's own API does not use.
function litellmRows(json: unknown): CatalogRow[] {
  if (!isRecord(json)) return [];
  return Object.entries(json).flatMap(([sourceKey, row]) => {
    if (sourceKey === 'sample_spec' || !isRecord(row) || typeof row.litellm_provider !== 'string') return [];
    const namespace = row.litellm_provider;
    const provider = Object.hasOwn(PROVIDERS, namespace) ? PROVIDERS[namespace] : undefined;
    if (provider === undefined) return [];
    const id = sourceKey.startsWith(`${namespace}/`) ? sourceKey.slice(namespace.length + 1) : sourceKey;
    return [{ provider, id, entry: entryOf(row), price: litellmPrice(row) }];
  });
}

// A source's model file, by provider and model id. Rows that cannot be read are skipped. Every real file gives windows
// and effort levels for models of OpenAI, Anthropic and Google; a file without them is broken, is the other source's
// file, or has changed its format, and gives null.
export function parseModelCatalog(source: CatalogSource, json: unknown): ModelCatalog | null {
  const rows = (source === 'litellm' ? litellmRows(json) : modelsDevRows(json)).filter(
    ({ id }) => id !== '' && !/\s/.test(id),
  );
  const readable = VENDORS.every((vendor) => {
    const own = rows.filter(({ provider }) => provider === vendor);
    return own.some(({ entry }) => entry.contextWindow) && own.some(({ entry }) => entry.supported.length > 0);
  });
  if (!readable) return null;
  const exact = new Map<string, CatalogEntry>();
  const byKey = new Map<string, CatalogEntry>();
  const priceExact = new Map<string, PriceRow>();
  for (const { provider, id, entry, price } of rows) {
    if (!exact.has(keyOf(provider, id))) exact.set(keyOf(provider, id), entry);
    // Of the rows that share a model key, the one whose id is the key itself wins, then the first.
    const key = keyOf(provider, modelKey(id));
    if (!byKey.has(key) || modelKey(id) === id) byKey.set(key, entry);
    if (price && !priceExact.has(keyOf(provider, id))) priceExact.set(keyOf(provider, id), price);
  }
  return {
    lookup(provider, modelId) {
      const found = exact.get(keyOf(provider, modelId)) ?? byKey.get(keyOf(provider, modelKey(modelId)));
      if (found || (provider !== 'chatgpt' && provider !== 'github-copilot')) return found;
      for (const vendor of VENDORS) {
        const entry = byKey.get(keyOf(vendor, modelKey(modelId)));
        if (entry) return entry;
      }
      return undefined;
    },
    lists(provider, modelId) {
      const hosts = provider === 'chatgpt' || provider === 'github-copilot' ? [provider, ...VENDORS] : [provider];
      return hosts.some((host) =>
        [modelId, modelId.replace(RELEASE_DATE, '')].some((id) => exact.has(keyOf(host, id))),
      );
    },
    // The provider's own id, or the same id without a release date (claude-sonnet-5-5-20261001). Never the wider
    // model key: another offer of a similar name can have another price.
    priceOf(provider, modelId) {
      const host = provider === 'chatgpt' ? 'openai' : provider;
      return priceExact.get(keyOf(host, modelId)) ?? priceExact.get(keyOf(host, modelId.replace(RELEASE_DATE, '')));
    },
  };
}

// The effort levels to offer for a model: what the provider's own list said, else what the catalog says. A reasoning
// model takes low, medium and high unless a row says otherwise, plus the levels that it flags and its default.
export function effortLevelsFor(model: ListedModel, provider: string, catalog: ModelCatalog | null): ReasoningEffort[] {
  return offeredLevels(model, provider, catalog).filter((level) => sendable(provider, level));
}

function offeredLevels(model: ListedModel, provider: string, catalog: ModelCatalog | null): ReasoningEffort[] {
  if (model.reasoningEffortLevels !== undefined) {
    return REASONING_EFFORT_LEVELS.filter((level) => model.reasoningEffortLevels?.includes(level));
  }
  if (provider === 'openai-compatible' || catalog === null) return [];
  const entry = catalog.lookup(provider, model.id);
  if (entry?.supportsReasoning !== true) return [];
  const offered = new Set<ReasoningEffort>(['low', 'medium', 'high', ...entry.supported]);
  if (entry.defaultReasoningEffort) offered.add(entry.defaultReasoningEffort);
  return REASONING_EFFORT_LEVELS.filter((level) => offered.has(level) && !entry.unsupported.includes(level));
}
