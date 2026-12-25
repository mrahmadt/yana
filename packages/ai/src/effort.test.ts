import { describe, expect, it } from 'vitest';
import { listModels, testModel } from './ai';
import { type Call, chunk, json, sse, stubFetch } from './test-helpers';

function bodyOf(call: Call | undefined): Record<string, unknown> {
  return JSON.parse(call?.body ?? '{}');
}

const textReply = () => sse([chunk({ role: 'assistant', content: 'Ok.' }), chunk({}, 'stop')]);

describe('effort levels in model lists', () => {
  it('reads what OpenRouter reports', async () => {
    const { fetch } = stubFetch(() =>
      json({
        data: [
          { id: 'a/all', supported_parameters: ['reasoning'], reasoning: { supported_efforts: null } },
          {
            id: 'b/some',
            supported_parameters: ['reasoning'],
            reasoning: { supported_efforts: ['high', 'low', 'none'], mandatory: true },
          },
          { id: 'c/none', supported_parameters: ['tools'] },
          { id: 'd/unknown' },
        ],
      }),
    );
    const models = await listModels({ provider: 'openrouter', apiKey: 'k' }, 'chat', { fetch });
    expect(models.map(({ id, reasoningEffortLevels }) => [id, reasoningEffortLevels])).toEqual([
      ['a/all', ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']],
      ['b/some', ['low', 'high']],
      ['c/none', []],
      ['d/unknown', undefined],
    ]);
    expect(models[3]).not.toHaveProperty('reasoningEffortLevels');
  });

  it('reads what Anthropic reports', async () => {
    const { fetch } = stubFetch(() =>
      json({
        data: [
          {
            id: 'claude-haiku-5-5',
            capabilities: {
              effort: {
                supported: true,
                low: { supported: true },
                high: { supported: true },
                max: { supported: false },
              },
            },
          },
          { id: 'claude-haiku-4-5', capabilities: { effort: { supported: false } } },
          { id: 'claude-old' },
        ],
      }),
    );
    const models = await listModels({ provider: 'anthropic', apiKey: 'k' }, 'chat', { fetch });
    expect(models.map(({ reasoningEffortLevels }) => reasoningEffortLevels)).toEqual([['low', 'high'], [], undefined]);
  });

  it('reads what DeepSeek and xAI report', async () => {
    const deepseek = stubFetch(() =>
      json({ data: [{ id: 'deepseek-flash', effort: { supported_levels: ['high', 'low'] } }] }),
    );
    const [flash] = await listModels({ provider: 'deepseek', apiKey: 'k' }, 'chat', deepseek);
    expect(flash?.reasoningEffortLevels).toEqual(['none', 'low', 'high']);
    const xai = stubFetch(() =>
      json({ data: [{ id: 'grok-4.7', capabilities: { reasoning_effort: ['low', 'high'] } }] }),
    );
    const [grok] = await listModels({ provider: 'xai', apiKey: 'k' }, 'chat', xai);
    expect(grok?.reasoningEffortLevels).toEqual(['low', 'high']);
  });
});

describe('reasoning effort in requests', () => {
  it('sends reasoning_effort to an OpenAI-compatible server', async () => {
    const { fetch, calls } = stubFetch(textReply);
    const result = await testModel({ provider: 'groq', apiKey: 'k' }, 'openai/gpt-oss-20b', {
      fetch,
      reasoningEffort: 'low',
    });
    expect(result).toMatchObject({ ok: true });
    expect(bodyOf(calls[0]).reasoning_effort).toBe('low');
  });

  it('sends OpenRouter its reasoning object', async () => {
    const { fetch, calls } = stubFetch(textReply);
    await testModel({ provider: 'openrouter', apiKey: 'k' }, 'openai/gpt-5', { fetch, reasoningEffort: 'high' });
    expect(bodyOf(calls[0]).reasoning).toEqual({ effort: 'high' });
    expect(bodyOf(calls[0]).reasoning_effort).toBeUndefined();
  });

  it('turns DeepSeek thinking off for none', async () => {
    const { fetch, calls } = stubFetch(textReply);
    await testModel({ provider: 'deepseek', apiKey: 'k' }, 'deepseek-flash', { fetch, reasoningEffort: 'none' });
    expect(bodyOf(calls[0]).thinking).toEqual({ type: 'disabled' });
  });

  it('sends nothing without an effort', async () => {
    const { fetch, calls } = stubFetch(textReply);
    await testModel({ provider: 'groq', apiKey: 'k' }, 'llama', { fetch });
    expect(bodyOf(calls[0])).not.toHaveProperty('reasoning_effort');
  });

  it('sends the reasoning effort to OpenAI', async () => {
    const { fetch, calls } = stubFetch(() => json({ error: { message: 'stop' } }, 500));
    await testModel({ provider: 'openai', apiKey: 'k' }, 'gpt-5.4-nano', { fetch, reasoningEffort: 'low' });
    expect(bodyOf(calls[0]).reasoning).toMatchObject({ effort: 'low' });
    expect(bodyOf(calls[0]).store).toBe(false);
  });

  it('sends Anthropic its effort with adaptive thinking', async () => {
    const { fetch, calls } = stubFetch(() => json({ error: { message: 'stop' } }, 500));
    await testModel({ provider: 'anthropic', apiKey: 'k' }, 'claude-haiku-5-5', { fetch, reasoningEffort: 'low' });
    const body = bodyOf(calls[0]);
    expect(body.output_config).toMatchObject({ effort: 'low' });
    expect(body.thinking).toMatchObject({ type: 'adaptive' });
  });

  it('asks Anthropic to leave out thinking whose start changed, only on the models that check it', async () => {
    const sent = async (model: string, reasoningEffort?: 'low') => {
      const { fetch, calls } = stubFetch(() => json({ error: { message: 'stop' } }, 500));
      await testModel({ provider: 'anthropic', apiKey: 'k' }, model, { fetch, reasoningEffort });
      const beta = new Headers(calls[0]?.headers).get('anthropic-beta') ?? '';
      return [bodyOf(calls[0]).thinking, beta.includes('thinking-binding-controls-2026-08-01')];
    };
    const drops = { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } };
    expect(await sent('claude-sonnet-5-6')).toEqual([drops, true]);
    expect(await sent('claude-haiku-5-5', 'low')).toEqual([drops, true]);
    expect(await sent('claude-fable-5-2')).toEqual([drops, true]);
    expect(await sent('claude-opus-5')).toEqual([undefined, false]);
    expect(await sent('claude-sonnet-4-6', 'low')).toEqual([{ type: 'adaptive' }, false]);
  });

  it('sends Google its thinking level, and refuses a level that Google cannot take', async () => {
    const { fetch, calls } = stubFetch(() => json({ error: { message: 'stop' } }, 500));
    await testModel({ provider: 'google', apiKey: 'k' }, 'gemini-3-flash-preview', {
      fetch,
      reasoningEffort: 'minimal',
    });
    expect(bodyOf(calls[0]).generationConfig).toMatchObject({ thinkingConfig: { thinkingLevel: 'minimal' } });
    const result = await testModel({ provider: 'google', apiKey: 'k' }, 'gemini-3-flash-preview', {
      fetch,
      reasoningEffort: 'max',
    });
    expect(result).toMatchObject({ ok: false, message: 'This model does not support the selected reasoning effort.' });
  });
});
