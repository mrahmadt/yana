import { describe, expect, it } from 'vitest';
import { listModels } from './ai';
import { AiError, httpError, toAiError } from './errors';
import { json, stubFetch } from './test-helpers';

describe('httpError', () => {
  it.each([
    [401, '', 'auth'],
    [403, '', 'auth'],
    [400, '{"error":{"status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}', 'auth'],
    [402, '', 'rate_limited'],
    [400, 'Your credit balance is too low', 'rate_limited'],
    [429, 'Rate limit reached', 'rate_limited'],
    [404, '', 'not_found'],
    [500, '', 'provider'],
  ])('maps HTTP %i to %s', (status, text, code) => {
    expect(httpError(status, text, 'OpenAI').code).toBe(code);
  });

  it('tells a model that takes no pictures, and not a picture that is too large or damaged', () => {
    for (const text of [
      'No endpoints found that support image input',
      'This model does not support image input.',
      '{"error":"model does not support images"}',
      'Image input is not supported for this model',
    ])
      expect(httpError(400, text, 'OpenRouter').code).toBe('images');
    for (const text of ['Image is too large: at most 5 MB', 'Could not process image', 'Too many images: at most 20'])
      expect(httpError(400, text, 'OpenRouter').code).not.toBe('images');
  });

  it('never copies what the provider said', () => {
    const error = httpError(400, 'secret sk-abc123 in body', 'OpenAI');
    expect(error.message).toBe('OpenAI returned an error (HTTP 400).');
  });
});

describe('toAiError', () => {
  it('reads the status of an AI SDK error', () => {
    const error = toAiError({ statusCode: 401, message: 'Incorrect API key sk-xyz', responseBody: '{}' }, 'OpenAI');
    expect(error).toMatchObject({ code: 'auth' });
    expect(error.message).not.toContain('sk-xyz');
  });

  it('tells connection failures and timeouts apart', () => {
    const refused = new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) });
    expect(toAiError(refused, 'Groq')).toMatchObject({ code: 'network', message: 'Groq could not be reached.' });
    const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    expect(toAiError(timeout, 'Groq')).toMatchObject({ code: 'network', message: 'Groq did not answer in time.' });
  });

  it('keeps an AiError as it is', () => {
    const error = new AiError('unsupported', 'No.');
    expect(toAiError(error, 'X')).toBe(error);
  });
});

describe('listModels errors', () => {
  it('reports a rejected key as auth, without the key', async () => {
    const { fetch } = stubFetch(() => json({ error: { message: 'Incorrect API key provided: sk-bad' } }, 401));
    const error = await listModels({ provider: 'openai', apiKey: 'sk-bad' }, 'chat', { fetch }).catch((e) => e);
    expect(error).toBeInstanceOf(AiError);
    expect(error.code).toBe('auth');
    expect(error.message).not.toContain('sk-bad');
  });

  it('reports an address without a model list as not_found', async () => {
    const { fetch } = stubFetch(() => new Response('Not found', { status: 404 }));
    await expect(
      listModels({ provider: 'openai-compatible', baseUrl: 'http://localhost:9/v1' }, 'chat', { fetch }),
    ).rejects.toMatchObject({ code: 'not_found', message: 'The server has no model list at this address.' });
  });

  it('reports a server that cannot be reached as network', async () => {
    const { fetch } = stubFetch(() => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ENOTFOUND' }) });
    });
    await expect(listModels({ provider: 'mistral', apiKey: 'k' }, 'chat', { fetch })).rejects.toMatchObject({
      code: 'network',
      message: 'Mistral could not be reached.',
    });
  });

  it("rejects with the caller's abort reason", async () => {
    const controller = new AbortController();
    const reason = new Error('stopped');
    controller.abort(reason);
    const { fetch } = stubFetch(() => {
      throw new DOMException('aborted', 'AbortError');
    });
    await expect(
      listModels({ provider: 'openai', apiKey: 'k' }, 'chat', { fetch, signal: controller.signal }),
    ).rejects.toBe(reason);
  });
});
