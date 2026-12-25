import { describe, expect, it } from 'vitest';
import { effortLevelsFor, type ModelCatalog, parseModelCatalog } from './catalog';
import { modelKey } from './model-key';

function parsed(json: unknown): ModelCatalog {
  const catalog = parseModelCatalog('litellm', json);
  if (!catalog) throw new Error('The file was not read.');
  return catalog;
}

// Rows as LiteLLM gives them (trimmed), and some that are junk.
const CATALOG = parsed({
  sample_spec: { litellm_provider: 'openai', supports_reasoning: true, mode: 'chat' },
  'gpt-5.4-nano': {
    litellm_provider: 'openai',
    mode: 'chat',
    max_input_tokens: 272000,
    max_output_tokens: 128000,
    input_cost_per_token: 2e-7,
    output_cost_per_token: 0.00000125,
    supports_vision: true,
    supports_pdf_input: true,
    supports_function_calling: true,
    supports_reasoning: true,
    supports_none_reasoning_effort: true,
    default_reasoning_effort: 'none',
    supports_xhigh_reasoning_effort: true,
    supports_minimal_reasoning_effort: false,
  },
  'claude-haiku-5-5': {
    litellm_provider: 'anthropic',
    mode: 'chat',
    max_input_tokens: 200000,
    supports_reasoning: true,
    supports_low_reasoning_effort: true,
    default_reasoning_effort: 'medium',
    supports_xhigh_reasoning_effort: true,
    supports_max_reasoning_effort: true,
  },
  'gemini/gemini-3-flash-preview': {
    litellm_provider: 'gemini',
    mode: 'chat',
    max_input_tokens: 1048576,
    supports_reasoning: true,
    supports_minimal_reasoning_effort: true,
  },
  'openrouter/acme/listed': {
    litellm_provider: 'openrouter',
    supports_reasoning: true,
    reasoning_effort_levels: ['max', 'none', 'high'],
  },
  'gpt-4.1-nano': { litellm_provider: 'openai', mode: 'chat', supports_reasoning: false },
  'vertex/gemini-x': { litellm_provider: 'vertex_ai-language-models', supports_reasoning: true },
  broken: 'not a row',
  'no-provider': { supports_reasoning: true },
});

const model = (id: string) => ({ id, name: id, contextWindow: null });

describe('parseModelCatalog', () => {
  it('lists only a name that is public, also through a plan or with a release date', () => {
    expect(CATALOG.lists('openai', 'gpt-5.4-nano')).toBe(true);
    expect(CATALOG.lists('openai', 'gpt-5.4-nano-2026-10-01')).toBe(true);
    expect(CATALOG.lists('github-copilot', 'claude-haiku-5-5')).toBe(true);
    expect(CATALOG.lists('openrouter', 'acme/listed')).toBe(true);
    for (const id of ['ft:gpt-5.4-nano:acme:support:9x', 'my/gpt-5.4-nano', 'GPT-5.4-nano', 'gpt-5.4-nano-acme'])
      expect(CATALOG.lists('openai', id), id).toBe(false);
    expect(CATALOG.lists('openai-compatible', 'gpt-5.4-nano')).toBe(false);
  });

  it('reads the facts of a row', () => {
    expect(CATALOG.lookup('openai', 'gpt-5.4-nano')).toEqual({
      mode: 'chat',
      supportsReasoning: true,
      defaultReasoningEffort: 'none',
      supported: ['none', 'xhigh'],
      unsupported: ['minimal'],
      contextWindow: 272000,
      maxOutputTokens: 128000,
      inputCostPerToken: 2e-7,
      outputCostPerToken: 0.00000125,
      supportsVision: true,
      supportsPdfInput: true,
      supportsFunctionCalling: true,
    });
  });

  it("finds a row by the provider's own id, without LiteLLM's prefix", () => {
    expect(CATALOG.lookup('google', 'gemini-3-flash-preview')?.supportsReasoning).toBe(true);
    expect(CATALOG.lookup('openrouter', 'acme/listed')).toBeDefined();
  });

  it('falls back to the model key, and for subscriptions to the vendor', () => {
    expect(CATALOG.lookup('anthropic', 'claude-haiku-5-5-20261001')).toBe(
      CATALOG.lookup('anthropic', 'claude-haiku-5-5'),
    );
    expect(CATALOG.lookup('github-copilot', 'claude-haiku-5.5')).toBe(CATALOG.lookup('anthropic', 'claude-haiku-5-5'));
    expect(CATALOG.lookup('chatgpt', 'gpt-5.4-nano')).toBe(CATALOG.lookup('openai', 'gpt-5.4-nano'));
    expect(CATALOG.lookup('groq', 'gpt-5.4-nano')).toBeUndefined();
  });

  it('skips sample_spec, junk and unknown providers', () => {
    expect(CATALOG.lookup('openai', 'sample_spec')).toBeUndefined();
    expect(CATALOG.lookup('google', 'gemini-x')).toBeUndefined();
  });

  it('gives nothing for a file without windows and effort levels for OpenAI, Anthropic and Google', () => {
    expect(parseModelCatalog('litellm', 'nonsense')).toBeNull();
    expect(parseModelCatalog('litellm', { 'gpt-4.1-nano': { litellm_provider: 'openai', mode: 'chat' } })).toBeNull();
    const row = (provider: string) => ({
      litellm_provider: provider,
      max_input_tokens: 1000,
      supports_high_reasoning_effort: true,
    });
    const file = { a: row('openai'), b: row('anthropic'), c: row('gemini') };
    expect(parseModelCatalog('litellm', file)).not.toBeNull();
    expect(parseModelCatalog('litellm', { ...file, c: { ...row('gemini'), max_input_tokens: undefined } })).toBeNull();
    expect(
      parseModelCatalog('litellm', { ...file, c: { ...row('gemini'), supports_high_reasoning_effort: undefined } }),
    ).toBeNull();
  });
});

describe('effortLevelsFor', () => {
  it('follows the catalog for the real examples', () => {
    expect(effortLevelsFor(model('gpt-5.4-nano'), 'openai', CATALOG)).toEqual([
      'none',
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
    expect(effortLevelsFor(model('claude-haiku-5-5'), 'anthropic', CATALOG)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(effortLevelsFor(model('gemini-3-flash-preview'), 'google', CATALOG)).toEqual([
      'minimal',
      'low',
      'medium',
      'high',
    ]);
  });

  it('uses an explicit list exactly', () => {
    expect(effortLevelsFor(model('acme/listed'), 'openrouter', CATALOG)).toEqual(['none', 'high', 'max']);
  });

  it('offers nothing for a model that does not reason or that the catalog does not know', () => {
    expect(effortLevelsFor(model('gpt-4.1-nano'), 'openai', CATALOG)).toEqual([]);
    expect(effortLevelsFor(model('unknown'), 'openai', CATALOG)).toEqual([]);
    expect(effortLevelsFor(model('gpt-5.4-nano'), 'openai', null)).toEqual([]);
  });

  it("prefers the provider's own list, and never uses the catalog for the person's own server", () => {
    const listed = { ...model('gpt-5.4-nano'), reasoningEffortLevels: ['high' as const, 'low' as const] };
    expect(effortLevelsFor(listed, 'openai', CATALOG)).toEqual(['low', 'high']);
    expect(effortLevelsFor({ ...model('gpt-5.4-nano'), reasoningEffortLevels: [] }, 'openai', CATALOG)).toEqual([]);
    expect(effortLevelsFor(model('gpt-5.4-nano'), 'openai-compatible', CATALOG)).toEqual([]);
  });
});

describe('modelKey', () => {
  it.each([
    ['anthropic/claude-sonnet-4.5', 'claude-sonnet-4.5'],
    ['claude-sonnet-4-5-20250929', 'claude-sonnet-4.5'],
    ['gpt-4o-2024-08-06', 'gpt-4o'],
    ['mistral-large-latest', 'mistral-large'],
    ['chat-latest', 'chat-latest'],
    ['llama-3-70b', 'llama-3-70b'],
    ['meta/llama:free', 'llama:free'],
    ['constructor', 'constructor'],
  ])('%s → %s', (id, key) => {
    expect(modelKey(id)).toBe(key);
  });
});
