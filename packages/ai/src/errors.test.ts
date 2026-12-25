import { say } from '@app/text';
import { APICallError } from 'ai';
import { describe, expect, it } from 'vitest';
import { listModels } from './ai';
import { AiError, cleanError, httpError, toAiError } from './errors';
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

  it('keeps the key of its text, also of "The server" in the place of a name', () => {
    const error = httpError(500, '', say('providers.theServer'));
    expect(error.message).toBe('The server returned an error (HTTP 500).');
    expect(error.said).toEqual({
      message: error.message,
      textKey: 'providers.httpError',
      textValues: { provider: { message: 'The server', textKey: 'providers.theServer' }, status: 500 },
    });
  });

  it('tells a model that takes no pictures, and not a picture that is too large or damaged', () => {
    for (const text of [
      'No endpoints found that support image input',
      'This model does not support image input.',
      '{"error":"model does not support images"}',
      'Image input is not supported for this model',
    ])
      expect(httpError(400, text, 'OpenRouter').code).toBe('images');
    for (const text of [
      'Image is too large: at most 5 MB',
      'This model does not support images larger than 5 MB',
      'Could not process image',
      'Too many images: at most 20',
      'This model does not support images in tool results',
    ])
      expect(httpError(400, text, 'OpenRouter').code).not.toBe('images');
    // Pictures in a tool's result, and a picture too large, are told apart; damage and count say nothing.
    expect(httpError(400, 'Image content is not supported in tool messages', 'X').code).toBe('tool_images');
    expect(httpError(400, 'This model does not support images in tool results', 'X').code).toBe('tool_images');
    expect(httpError(400, 'This model does not support images larger than 5 MB', 'X').code).toBe('too_large');
    expect(httpError(400, 'Could not process image', 'X').code).toBe('provider');
    expect(httpError(413, 'Request Entity Too Large', 'X').code).toBe('too_large');
    // Size and count come first and learn nothing of the model; one format the model does not take learns nothing.
    expect(httpError(413, 'Image in tool result exceeds 5 MB', 'X').code).toBe('too_large');
    // A 413 is the model's context only when it names a token limit.
    expect(httpError(413, 'Input too large', 'X').code).toBe('too_large');
    expect(toAiError(cleanError({ error: { message: 'Input too large', code: 413 } }), 'X').code).toBe('too_large');
    expect(httpError(413, 'Input is too long: the maximum context length is 200,000 tokens', 'X').code).toBe('context');
    expect(httpError(400, 'This request has 4 images, exceeding the maximum of three images', 'X').code).toBe(
      'too_large',
    );
    expect(httpError(400, 'This model does not support image/png', 'X').code).toBe('provider');
    expect(httpError(400, 'This model does not support WebP images', 'X').code).toBe('provider');
    // Named in a tool's result: only those.
    expect(httpError(400, 'Image input is not supported in tool messages', 'X').code).toBe('tool_images');
  });

  it('tells a model that takes no PDF from a PDF too long or too large, apart from pictures', () => {
    expect(httpError(400, 'This model does not support PDF input', 'X').code).toBe('pdf');
    expect(httpError(400, 'File input is not supported for this model', 'X').code).toBe('pdf');
    expect(httpError(400, 'PDF files are not supported in tool results', 'X').code).toBe('tool_pdf');
    expect(httpError(400, 'This PDF exceeds the maximum of 100 pages', 'X').code).toBe('too_large');
    expect(httpError(400, 'PDF is larger than 32 MB', 'X').code).toBe('too_large');
    expect(httpError(400, 'Could not process the PDF: it is corrupt', 'X').code).toBe('provider');
    // Plurals too.
    expect(httpError(400, 'This model does not support PDFs', 'X').code).toBe('pdf');
    expect(httpError(400, 'PDFs are not supported in tool results', 'X').code).toBe('tool_pdf');
    expect(httpError(400, 'Too many PDFs', 'X').code).toBe('too_large');
    // A picture refusal stays one.
    expect(httpError(400, 'This model does not support image input.', 'X').code).toBe('images');
  });

  it('keeps the message of a structured streamed failure, and what kind of failure it is', () => {
    const context = cleanError({ message: "This model's maximum context length is 32768 tokens.", code: 400 });
    expect(context).toBeInstanceOf(Error);
    expect((context as Error).message).toBe("This model's maximum context length is 32768 tokens.");
    expect(toAiError(context, 'OpenRouter')).toMatchObject({ code: 'context', limit: 32768 });
    const nested = cleanError({ error: { message: 'No endpoints found that support image input', code: 404 } });
    expect(toAiError(nested, 'OpenRouter').code).toBe('images');
    // A streamed 413 keeps its status: a refusal for size.
    const large = cleanError({ error: { message: 'Payload too large', code: 413 } });
    expect(large).toMatchObject({ statusCode: 413 });
    expect(toAiError(large, 'OpenRouter').code).toBe('too_large');
    expect(toAiError(cleanError({ message: 'Request rejected', status: 413 }), 'X').code).toBe('too_large');
    const unnamed = cleanError({ code: 'x', detail: 'model does not support images' });
    expect(toAiError(unnamed, 'OpenRouter').code).toBe('images');
  });

  it('keeps nothing of the request in a failure, and no long run of encoded data', () => {
    const picture = 'A'.repeat(5000);
    const failure = new APICallError({
      message: `Bad image data:image/jpeg;base64,${picture}`,
      url: 'https://api.example/v1',
      requestBodyValues: { messages: [{ content: [{ image_url: `data:image/jpeg;base64,${picture}` }] }] },
      statusCode: 400,
      responseBody: `{"error":"bad ${picture}"}`,
    });
    const clean = cleanError(failure);
    expect(APICallError.isInstance(clean)).toBe(true);
    expect(JSON.stringify(clean)).not.toContain('AAAAAAAAAA');
    expect(JSON.stringify({ ...(clean as object) })).not.toContain('AAAAAAAAAA');
    expect(clean).toMatchObject({ statusCode: 400, requestBodyValues: {} });
    const plain = cleanError(Object.assign(new Error(`stream ${picture}`), { statusCode: 400 }));
    expect(plain).toMatchObject({ statusCode: 400, message: 'stream [data]' });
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

  it('preserves a refused connection for a routine retry without saving the request or the nested diagnostic', () => {
    const cause = Object.assign(new Error('Private diagnostic'), { code: 'ECONNREFUSED' });
    const clean = cleanError(
      new APICallError({
        message: 'Cannot connect',
        url: 'http://localhost/v1',
        requestBodyValues: { input: 'Private request' },
        cause,
      }),
    );
    expect(toAiError(clean, 'Server').code).toBe('network');
    expect(JSON.stringify(clean)).not.toContain('Private');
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
