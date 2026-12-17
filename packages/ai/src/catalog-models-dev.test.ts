import { describe, expect, it } from 'vitest';
import { effortLevelsFor, type ModelCatalog, parseModelCatalog } from './catalog';

const astra = {
  type: 'chat',
  modalities: { input: ['text', 'image/png', 'application/pdf', 'audio/wav'], output: ['text'] },
  capabilities: {
    tools: { supported: true },
    reasoning: { supported: true, effort: ['low', 'medium', 'high', 'xhigh', 'max'] },
  },
  limit: { context: 1050000, input: 922000, output: 128000 },
  cost: { text: { input: { price: 8, cache: { read: 0.4 } }, output: { price: 40 } }, web_search: { price: 10 } },
};

const withLevels = (effort: string[]) => ({ ...astra, capabilities: { reasoning: { supported: true, effort } } });

// Rows as models.dev's v2 file gives them on 17 December 2026 (trimmed), and some that are junk.
const FILE = {
  openai: {
    id: 'openai',
    models: {
      'gpt-6.3-astra': astra,
      'text-embedding-3-large': {
        type: 'embedding',
        modalities: { input: ['text'], output: ['text'] },
        capabilities: { tools: { supported: false }, reasoning: { supported: false } },
        limit: { context: 8191, output: 3072 },
        cost: { text: { input: { price: 0.13 }, output: { price: 0 } } },
      },
      'tts-1': {
        type: 'speech',
        modalities: { input: ['text'], output: ['audio'] },
        cost: { text: { input: { price: 15, unit: 'character' } } },
      },
      'with space': astra,
      junk: 'not a model',
    },
  },
  // The ChatGPT plan as Yana signs in to it, and the Codex host, which is another one.
  'openai-chatgpt': {
    id: 'openai-chatgpt',
    models: {
      'gpt-6.3-astra': { ...astra, cost: { text: { input: { price: 0 }, output: { price: 0 } } } },
      'gpt-6-luna': withLevels(['none', 'low', 'medium', 'high', 'xhigh', 'max']),
    },
  },
  'openai-codex': {
    id: 'openai-codex',
    models: { 'gpt-6-luna': withLevels(['low', 'medium', 'high', 'xhigh', 'max']) },
  },
  anthropic: {
    id: 'anthropic',
    models: {
      'claude-opus-5-5': {
        type: 'chat',
        modalities: { input: ['text', 'image/jpeg', 'application/pdf'], output: ['text'] },
        capabilities: {
          tools: { supported: true },
          reasoning: {
            supported: true,
            default: { type: 'effort', value: 'medium' },
            effort: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
        },
        limit: { context: 1000000, output: 128000 },
        cost: { text: { input: { price: 4 }, output: { price: 20 } } },
      },
    },
  },
  google: {
    id: 'google',
    models: {
      'gemini-4-neon': {
        type: 'chat',
        capabilities: {
          reasoning: {
            supported: true,
            default: { type: 'effort', value: 'high' },
            effort: ['low', 'medium', 'high', 'xhigh'],
          },
        },
        limit: { context: 1048576, output: 65536 },
      },
      'gemini-2.5-pro': {
        type: 'chat',
        capabilities: { reasoning: { supported: true, budget: { min: 128, max: 32768 } } },
        limit: { context: 1048576, output: 65536 },
      },
    },
  },
  deepseek: {
    id: 'deepseek',
    models: {
      'deepseek-flash': {
        type: 'chat',
        capabilities: {
          reasoning: {
            supported: true,
            default: { type: 'effort', value: 'high' },
            toggle: true,
            effort: ['low', 'high', 'max'],
          },
        },
      },
    },
  },
  'fireworks-ai': {
    id: 'fireworks-ai',
    models: { 'accounts/fireworks/models/minimax-m3p1-flash': astra },
  },
  openrouter: {
    id: 'openrouter',
    models: { 'acme/plain': { type: 'chat', modalities: { input: ['text', 'image'], output: ['text'] } } },
  },
  togetherai: {
    id: 'togetherai',
    models: { 'Qwen/Qwen3.5-9B': { type: 'chat', capabilities: { reasoning: { supported: true, toggle: true } } } },
  },
  'amazon-bedrock': { id: 'amazon-bedrock', models: { 'anthropic.claude-opus-5-5': astra } },
  broken: 'not a provider',
  empty: { id: 'empty' },
};

function parsed(json: unknown): ModelCatalog {
  const catalog = parseModelCatalog('models.dev', json);
  if (!catalog) throw new Error('The file was not read.');
  return catalog;
}

const CATALOG = parsed(FILE);

const model = (id: string) => ({ id, name: id, contextWindow: null });

describe('parseModelCatalog with models.dev', () => {
  it('reads the facts of a row', () => {
    expect(CATALOG.lookup('openai', 'gpt-6.3-astra')).toEqual({
      mode: 'chat',
      supportsReasoning: true,
      supported: ['low', 'medium', 'high', 'xhigh', 'max'],
      unsupported: ['none', 'minimal'],
      contextWindow: 922000,
      maxOutputTokens: 128000,
      inputCostPerToken: 8e-6,
      outputCostPerToken: 4e-5,
      supportsVision: true,
      supportsPdfInput: true,
      supportsFunctionCalling: true,
    });
  });

  it('takes the whole window when there is no input limit, and the default level when there is one', () => {
    expect(CATALOG.lookup('anthropic', 'claude-opus-5-5')).toMatchObject({
      contextWindow: 1000000,
      maxOutputTokens: 128000,
      defaultReasoningEffort: 'medium',
    });
    expect(CATALOG.lookup('openai', 'gpt-6.3-astra')?.defaultReasoningEffort).toBeUndefined();
  });

  it('reads the type of a model', () => {
    expect(CATALOG.lookup('openai', 'text-embedding-3-large')?.mode).toBe('embedding');
  });

  it('reads pictures named without a file type, and no token price from a price per character', () => {
    expect(CATALOG.lookup('openrouter', 'acme/plain')?.supportsVision).toBe(true);
    expect(CATALOG.lookup('openai', 'tts-1')?.inputCostPerToken).toBeUndefined();
  });

  it("finds the rows under Yana's names for the providers", () => {
    expect(CATALOG.lookup('chatgpt', 'gpt-6.3-astra')?.inputCostPerToken).toBe(0);
    expect(effortLevelsFor(model('gpt-6-luna'), 'chatgpt', CATALOG)).toEqual([
      'none',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(CATALOG.lookup('chatgpt', 'text-embedding-3-large')).toBe(
      CATALOG.lookup('openai', 'text-embedding-3-large'),
    );
    expect(CATALOG.lookup('fireworks', 'accounts/fireworks/models/minimax-m3p1-flash')).toBeDefined();
    expect(CATALOG.lookup('together', 'Qwen/Qwen3.5-9B')).toBeDefined();
    expect(CATALOG.lookup('amazon-bedrock', 'anthropic.claude-opus-5-5')).toBeUndefined();
  });

  it('gives nothing for a file whose format changed', () => {
    const renamed = (from: string, to: string) => JSON.parse(JSON.stringify(FILE).replaceAll(`"${from}":`, `"${to}":`));
    expect(parseModelCatalog('models.dev', renamed('limit', 'limits'))).toBeNull();
    expect(parseModelCatalog('models.dev', renamed('effort', 'efforts'))).toBeNull();
  });

  it('skips junk, and gives nothing for a file that is not a models.dev file', () => {
    expect(CATALOG.lookup('openai', 'with space')).toBeUndefined();
    expect(CATALOG.lookup('openai', 'junk')).toBeUndefined();
    expect(parseModelCatalog('models.dev', 'nonsense')).toBeNull();
    expect(parseModelCatalog('models.dev', {})).toBeNull();
    expect(parseModelCatalog('models.dev', { openai: FILE.openai, anthropic: FILE.anthropic })).toBeNull();
    expect(
      parseModelCatalog('models.dev', {
        'gpt-6.3-astra': { litellm_provider: 'openai', mode: 'chat' },
        'claude-opus-5-5': { litellm_provider: 'anthropic', mode: 'chat' },
        'gemini/gemini-4-neon': { litellm_provider: 'gemini', mode: 'chat' },
      }),
    ).toBeNull();
  });
});

describe('effortLevelsFor with models.dev', () => {
  it("offers the levels of the host's list", () => {
    expect(effortLevelsFor(model('gpt-6.3-astra'), 'openai', CATALOG)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(effortLevelsFor(model('deepseek-flash'), 'deepseek', CATALOG)).toEqual(['low', 'high', 'max']);
    // Yana cannot send xhigh to Google.
    expect(effortLevelsFor(model('gemini-4-neon'), 'google', CATALOG)).toEqual(['low', 'medium', 'high']);
  });

  it('offers nothing for a model whose host takes no effort level', () => {
    expect(effortLevelsFor(model('gemini-2.5-pro'), 'google', CATALOG)).toEqual([]);
    expect(effortLevelsFor(model('Qwen/Qwen3.5-9B'), 'together', CATALOG)).toEqual([]);
    expect(effortLevelsFor(model('text-embedding-3-large'), 'openai', CATALOG)).toEqual([]);
  });
});
