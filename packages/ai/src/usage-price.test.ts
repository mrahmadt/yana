import { describe, expect, it } from 'vitest';
import type { Usage } from './ai';
import { parseModelCatalog } from './catalog';
import { holds, priceUsage } from './usage-price';

// Enough of each source's file to be read: a model with a window and effort levels for each main vendor.
const VENDOR = {
  type: 'chat',
  limit: { context: 1000000 },
  capabilities: { reasoning: { supported: true, effort: ['low', 'high'] } },
};
const astra = {
  ...VENDOR,
  cost: {
    text: {
      input: {
        price: 8,
        cache: { read: 0.4, write: { '30m': 10, '12h': 20 } },
        overrides: [{ when: { context: { gt: 272000 } }, price: 16, cache: { read: 0.8 } }],
      },
      output: { price: 40, overrides: [{ when: { context: { gt: 272000 } }, price: 60 }] },
    },
    multipliers: [
      { when: { service_tier: { equals: 'priority' } }, factor: { text: 2 } },
      { when: { not: { region: { equals: 'global' } } }, factor: { text: 1.1 } },
      { when: { batch: { equals: true } }, factor: { text: 0.5 } },
    ],
  },
};
const sonnet = { text: { input: { price: 2, cache: { read: 0.1, write: 2.5 } }, output: { price: 10 } } };
const peak = {
  utc_days: { in: ['mon', 'tue', 'wed', 'thu', 'fri'] },
  any: [
    { all: [{ utc_hours: { gte: '01:00' } }, { utc_hours: { lt: '04:00' } }] },
    { all: [{ utc_hours: { gte: '06:00' } }, { utc_hours: { lt: '10:00' } }] },
  ],
  not: { holiday: { equals: 'CN' } },
};
const MODELS_DEV_SOURCE = {
  openai: {
    models: {
      'gpt-6.3-astra': astra,
      'text-embedding-3-small': { type: 'embedding', cost: { text: { input: { price: 0.02 }, output: { price: 0 } } } },
      'tts-1': { cost: { text: { input: { price: 15, unit: 'character' } } } },
    },
  },
  'openai-chatgpt': {
    models: { 'gpt-6.3-astra': { ...VENDOR, cost: { text: { input: { price: 0 }, output: { price: 0 } } } } },
  },
  'github-copilot': {
    models: {
      'claude-sonnet-5.5': { ...VENDOR, cost: sonnet },
      'free-model': { cost: { text: { input: { price: 0 }, output: { price: 0 } } } },
    },
  },
  anthropic: {
    models: {
      'claude-sonnet-5-5': {
        ...VENDOR,
        cost: {
          text: { input: { price: 2, cache: { read: 0.1, write: { '5m': 2.5, '1h': 4 } } }, output: { price: 10 } },
        },
      },
    },
  },
  google: { models: { 'gemini-4-neon': VENDOR } },
  deepseek: {
    models: {
      'deepseek-flash': {
        cost: { text: { input: { price: 0.15 }, output: { price: 0.6 } }, multipliers: [{ when: peak, factor: 2 }] },
      },
    },
  },
};
const MODELS_DEV = parseModelCatalog('models.dev', MODELS_DEV_SOURCE);

const LITELLM_ROW = (provider: string) => ({
  litellm_provider: provider,
  max_input_tokens: 1000,
  supports_high_reasoning_effort: true,
});
const LITELLM = parseModelCatalog('litellm', {
  'gpt-6.3-astra': {
    ...LITELLM_ROW('openai'),
    input_cost_per_token: 8e-6,
    output_cost_per_token: 4e-5,
    cache_read_input_token_cost: 4e-7,
    input_cost_per_token_above_272k_tokens: 1.6e-5,
    output_cost_per_token_above_272k_tokens: 6e-5,
    cache_read_input_token_cost_above_272k_tokens: 8e-7,
  },
  'claude-sonnet-5-5': {
    ...LITELLM_ROW('anthropic'),
    input_cost_per_token: 2e-6,
    output_cost_per_token: 1e-5,
    cache_read_input_token_cost: 1e-7,
    cache_creation_input_token_cost: 2.5e-6,
  },
  'gemini/gemini-4-neon': {
    ...LITELLM_ROW('gemini'),
    input_cost_per_token: 7.5e-7,
    output_cost_per_token: 3e-6,
    scheduled_pricing: [{ effective_from: '2027-01-01T08:00:00Z', input_cost_per_token: 1.5e-6 }],
  },
  'gpt-6.4-astra': {
    litellm_provider: 'openai',
    input_cost_per_token: 8e-6,
    output_cost_per_token: 4e-5,
    cache_creation_input_token_cost: 1e-5,
    cache_creation_input_token_cost_above_12hr: 2e-5,
  },
  'deepseek-flash': {
    litellm_provider: 'deepseek',
    input_cost_per_token: 3e-7,
    output_cost_per_token: 1.2e-6,
    off_peak_pricing: { hours_utc: [[16, 0.5]] },
  },
});

const usage = (
  input: number | null,
  output: number | null,
  cacheRead: number | null = null,
  cacheWrite: number | null = null,
): Usage => ({
  input,
  output,
  cacheRead,
  cacheWrite,
  reasoning: null,
});
// A Wednesday outside DeepSeek's peak hours.
const AT = new Date('2026-12-16T12:00:00Z');
const call = (
  provider: string,
  model: string,
  counts: Usage | null,
  extra: { at?: Date; embedding?: boolean } = {},
) => ({
  provider,
  model,
  usage: counts,
  at: extra.at ?? AT,
  embedding: extra.embedding ?? false,
});

describe('priceUsage', () => {
  it('prices the ChatGPT plan at OpenAI’s API price and GitHub Copilot at its own', () => {
    expect(MODELS_DEV && LITELLM).toBeTruthy();
    for (const catalog of [MODELS_DEV, LITELLM]) {
      expect(priceUsage(catalog, call('chatgpt', 'gpt-6.3-astra', usage(1000, 100)))).toEqual({
        status: 'priced',
        usd: '0.012',
      });
    }
    expect(priceUsage(MODELS_DEV, call('github-copilot', 'claude-sonnet-5.5', usage(1000, 100)))).toEqual({
      status: 'priced',
      usd: '0.003',
    });
  });

  it('never borrows a price from another host or a model of the person’s own server', () => {
    expect(priceUsage(MODELS_DEV, call('github-copilot', 'gpt-6.3-astra', usage(1000, 100)))).toMatchObject({
      status: 'no-price',
    });
    expect(priceUsage(MODELS_DEV, call('openai-compatible', 'gpt-6.3-astra', usage(1000, 100)))).toMatchObject({
      status: 'no-price',
    });
    expect(priceUsage(MODELS_DEV, call('openai', 'tts-1', usage(1000, 0)))).toMatchObject({ status: 'no-price' });
  });

  it('prices cache reads and writes inside input, and reasoning inside output', () => {
    const counts = { ...usage(10_000, 500, 2000, 1000), reasoning: 100 };
    expect(priceUsage(MODELS_DEV, call('github-copilot', 'claude-sonnet-5.5', counts))).toEqual({
      status: 'priced',
      usd: '0.0217',
    });
    // Anthropic's own API: Yana asks for the default cache, which lasts five minutes.
    expect(priceUsage(MODELS_DEV, call('anthropic', 'claude-sonnet-5-5', counts))).toEqual({
      status: 'priced',
      usd: '0.0217',
    });
    expect(priceUsage(LITELLM, call('anthropic', 'claude-sonnet-5-5', counts))).toEqual({
      status: 'priced',
      usd: '0.0217',
    });
    // OpenAI's writes have two durations and Yana cannot tell which one a write took.
    expect(priceUsage(MODELS_DEV, call('openai', 'gpt-6.3-astra', usage(1000, 10, 0, 100)))).toMatchObject({
      status: 'no-price',
    });
    // No write price at all, or two that depend on a duration nobody reported.
    for (const model of ['gpt-6.3-astra', 'gpt-6.4-astra'])
      expect(priceUsage(LITELLM, call('openai', model, usage(1000, 10, 0, 100)))).toMatchObject({
        status: 'no-price',
      });
  });

  it('takes the highest band that applies, whatever the order of the file', () => {
    const banded = (order: number[]) =>
      parseModelCatalog('models.dev', {
        openai: {
          models: {
            q: {
              ...VENDOR,
              cost: {
                text: {
                  input: {
                    price: 0.05,
                    overrides: order.map((gt) => ({ when: { context: { gt } }, price: gt === 128000 ? 0.1 : 0.2 })),
                  },
                  output: { price: 0.1 },
                },
              },
            },
          },
        },
        anthropic: MODELS_DEV_SOURCE.anthropic,
        google: MODELS_DEV_SOURCE.google,
      });
    for (const order of [
      [128000, 256000],
      [256000, 128000],
    ])
      expect(priceUsage(banded(order), call('openai', 'q', usage(300_000, 0)))).toEqual({
        status: 'priced',
        usd: '0.06',
      });
  });

  it('uses the long-input price only above the threshold, for that call', () => {
    for (const catalog of [MODELS_DEV, LITELLM]) {
      expect(priceUsage(catalog, call('openai', 'gpt-6.3-astra', usage(272_000, 0)))).toEqual({
        status: 'priced',
        usd: '2.176',
      });
      expect(priceUsage(catalog, call('openai', 'gpt-6.3-astra', usage(272_001, 1000, 1)))).toEqual({
        status: 'priced',
        usd: '4.4120008',
      });
    }
  });

  it('prices a peak hour by when the call was made, and refuses one it cannot decide', () => {
    const counts = usage(1_000_000, 0);
    expect(priceUsage(MODELS_DEV, call('deepseek', 'deepseek-flash', counts))).toEqual({
      status: 'priced',
      usd: '0.15',
    });
    // Saturday at peak hours: not a weekday, decided without the holiday.
    expect(
      priceUsage(MODELS_DEV, call('deepseek', 'deepseek-flash', counts, { at: new Date('2026-12-19T02:00:00Z') })),
    ).toEqual({ status: 'priced', usd: '0.15' });
    // A weekday at peak hours depends on China's holidays, which Yana does not know.
    expect(
      priceUsage(MODELS_DEV, call('deepseek', 'deepseek-flash', counts, { at: new Date('2026-12-16T02:30:00Z') })),
    ).toMatchObject({ status: 'no-price' });
    // LiteLLM's off-peak, scheduled and tiered rules are not read: never priced at the wrong rate.
    expect(priceUsage(LITELLM, call('deepseek', 'deepseek-flash', counts))).toMatchObject({ status: 'no-price' });
    expect(priceUsage(LITELLM, call('google', 'gemini-4-neon', counts))).toMatchObject({ status: 'no-price' });
  });

  it('needs only input for an embedding, and both counts for a reply', () => {
    expect(
      priceUsage(MODELS_DEV, call('openai', 'text-embedding-3-small', usage(1000, null), { embedding: true })),
    ).toEqual({ status: 'priced', usd: '0.00002' });
    expect(priceUsage(MODELS_DEV, call('openai', 'gpt-6.3-astra', usage(1000, null)))).toMatchObject({
      status: 'missing-counts',
    });
    expect(priceUsage(MODELS_DEV, call('openai', 'gpt-6.3-astra', null))).toMatchObject({ status: 'missing-counts' });
    expect(priceUsage(MODELS_DEV, call('openai', 'gpt-6.3-astra', usage(100, 1, 80, 30)))).toMatchObject({
      status: 'missing-counts',
    });
  });

  it('takes no price from a similar id: only the exact id, or the same id without its release date', () => {
    expect(priceUsage(MODELS_DEV, call('anthropic', 'claude-sonnet-5-5-20261001', usage(1000, 100)))).toEqual({
      status: 'priced',
      usd: '0.003',
    });
    expect(priceUsage(MODELS_DEV, call('anthropic', 'claude-sonnet-5.5', usage(1000, 100)))).toMatchObject({
      status: 'no-price',
    });
    expect(priceUsage(MODELS_DEV, call('openai', 'gpt-6.3-astra-latest', usage(1000, 100)))).toMatchObject({
      status: 'no-price',
    });
  });

  it('refuses counts that cannot be', () => {
    for (const counts of [{ ...usage(1000, 1), reasoning: 1000 }, usage(1000, -5), usage(1000.5, 1), usage(-1, 1)])
      expect(priceUsage(MODELS_DEV, call('openai', 'gpt-6.3-astra', counts))).toMatchObject({
        status: 'missing-counts',
      });
  });

  it('keeps free, unknown and no catalog apart', () => {
    expect(priceUsage(MODELS_DEV, call('github-copilot', 'free-model', usage(1000, 100)))).toEqual({
      status: 'priced',
      usd: '0',
    });
    expect(priceUsage(MODELS_DEV, call('github-copilot', 'unknown', usage(1000, 100)))).toMatchObject({
      status: 'no-price',
    });
    expect(priceUsage(null, call('openai', 'gpt-6.3-astra', usage(1000, 100)))).toMatchObject({
      status: 'no-catalog',
    });
  });
});

describe('holds', () => {
  const facts = { context: 10, at: AT };
  it('answers true, false, or null for what Yana cannot know', () => {
    expect(holds({ context: { gt: 5 } }, facts)).toBe(true);
    expect(holds({ context: { gt: 10 } }, facts)).toBe(false);
    expect(holds({ holiday: { equals: 'CN' } }, facts)).toBeNull();
    expect(holds({ all: [{ context: { gt: 99 } }, { holiday: { equals: 'CN' } }] }, facts)).toBe(false);
    expect(holds({ any: [{ context: { gt: 5 } }, { holiday: { equals: 'CN' } }] }, facts)).toBe(true);
    expect(holds('nonsense', facts)).toBeNull();
    // An introductory price until a date.
    expect(holds({ date: { lt: '2027-05-17' } }, facts)).toBe(true);
    expect(holds({ date: { lt: '2026-12-16' } }, facts)).toBe(false);
  });
});
