import { describe, expect, it } from 'vitest';
import { AiError, contextRefusal, httpError, toAiError } from './errors';

describe('contextRefusal', () => {
  it('knows the providers’ refusals for length, and reads only a limit tied to the context or the input', () => {
    const cases: [string, number | undefined][] = [
      // OpenAI
      [
        "This model's maximum context length is 128000 tokens. However, your messages resulted in 130512 tokens. Please reduce the length of the messages.",
        128000,
      ],
      [
        '{"error":{"code":"context_length_exceeded","message":"Input tokens exceed the configured limit of 272000 tokens."}}',
        undefined,
      ],
      // Anthropic
      ['prompt is too long: 215000 tokens > 200000 maximum', 200000],
      // Google
      ['The input token count (1048577) exceeds the maximum number of tokens allowed (1048576).', undefined],
      // vLLM, with the output counted too
      [
        "This model's maximum context length is 32768 tokens. However, you requested 34000 tokens (29904 in the messages, 4096 in the completion).",
        32768,
      ],
      // Ollama, LM Studio
      ['the input is too long for the context window of 40960 tokens', 40960],
      [
        'Trying to keep the first 5000 tokens when context the overflows. However, the model is loaded with context length of 4096',
        4096,
      ],
      // OpenRouter
      ["This endpoint's maximum context length is 65,536 tokens. However, you requested about 70,000 tokens.", 65536],
    ];
    for (const [text, limit] of cases)
      expect(contextRefusal(text), text).toEqual(limit === undefined ? expect.any(Object) : { limit });
    // Google's numbers are not tied to "context" or "input" by the patterns; it is still a refusal.
    expect(
      contextRefusal('The input token count (1048577) exceeds the maximum number of tokens allowed (1048576).'),
    ).not.toBeNull();
  });

  it('is not a rate, a quota or an output limit', () => {
    for (const text of [
      'Rate limit reached for gpt-6.1-terra: Limit 30000, Requested 34000. Too many input tokens per minute.',
      'You exceeded your current quota, please check your plan and billing details.',
      'max_tokens: 64000 > 32000, which is the maximum allowed number of output tokens for claude-haiku-5-5',
      'Too many tokens',
    ])
      expect(contextRefusal(text), text).toBeNull();
  });

  it('becomes an AiError of its own kind, from an HTTP answer or a streamed failure', () => {
    const http = httpError(400, 'prompt is too long: 215000 tokens > 200000 maximum', 'Anthropic');
    expect(http).toMatchObject({ code: 'context', limit: 200000 });
    expect(httpError(429, 'context length exceeded', 'OpenAI').code).toBe('rate_limited');
    const streamed = toAiError({ message: 'Input is too long for requested model.' }, 'Ollama');
    expect(streamed).toBeInstanceOf(AiError);
    expect(streamed).toMatchObject({ code: 'context', limit: undefined });
  });
});
