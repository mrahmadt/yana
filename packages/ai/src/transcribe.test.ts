import { describe, expect, it } from 'vitest';
import { json, stubFetch } from './test-helpers';
import { transcribe } from './transcribe';

const audio = new Uint8Array([1, 2, 3]);

describe('transcribe', () => {
  it.each([
    ['openai', 'https://api.openai.com/v1/audio/transcriptions'],
    ['groq', 'https://api.groq.com/openai/v1/audio/transcriptions'],
    ['xai', 'https://api.x.ai/v1/stt'],
  ])('sends the file to %s with the model before it', async (provider, url) => {
    let form: FormData | undefined;
    const { fetch: answer, calls } = stubFetch(() => json({ text: ' Hello there. ' }));
    const fetch: typeof answer = (input, init) => {
      form = init?.body as FormData;
      return answer(input, init);
    };
    expect(await transcribe({ provider, apiKey: 'k' }, 'm-1', audio, { fetch })).toBe('Hello there.');
    expect(calls[0]?.url).toBe(url);
    expect([...(form?.keys() ?? [])]).toEqual(['model', 'file']);
    expect(form?.get('file')).toMatchObject({ name: 'speech.m4a', size: 3 });
  });

  it("asks the person's own server without a key", async () => {
    const { fetch, calls } = stubFetch(() => json({ text: '' }));
    const own = { provider: 'openai-compatible', baseUrl: 'http://10.0.0.5:8000/v1/' };
    expect(await transcribe(own, 'whisper-1', audio, { fetch })).toBe('');
    expect(calls[0]?.url).toBe('http://10.0.0.5:8000/v1/audio/transcriptions');
  });

  it('sends Google the audio inside JSON', async () => {
    let body: unknown;
    const { fetch } = stubFetch((call) => {
      body = JSON.parse(call.body);
      return json({
        status: 'completed',
        steps: [{ type: 'model_output', content: [{ type: 'text', text: 'مرحبا' }] }],
      });
    });
    expect(await transcribe({ provider: 'google', apiKey: 'k' }, 'gemini-transcribe-1', audio, { fetch })).toBe(
      'مرحبا',
    );
    expect(body).toEqual({
      model: 'gemini-transcribe-1',
      input: [{ type: 'audio', data: 'AQID', mime_type: 'audio/m4a' }],
    });
  });

  it('says what went wrong', async () => {
    const { fetch } = stubFetch(() => json({ other: 1 }));
    await expect(transcribe({ provider: 'openai', apiKey: 'k' }, 'm', audio, { fetch })).rejects.toThrow(
      'OpenAI sent no text for this recording.',
    );
    await expect(transcribe({ provider: 'anthropic', apiKey: 'k' }, 'm', audio)).rejects.toThrow('cannot turn speech');
  });
});
