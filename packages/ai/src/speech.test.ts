import { describe, expect, it } from 'vitest';
import { listModels } from './ai';
import { checkWav, speak } from './speech';
import { json, stubFetch } from './test-helpers';

// A tiny valid WAV file: RIFF header, a 16-byte fmt chunk and a data chunk of `samples` bytes.
function wav(samples = 4): Buffer {
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0);
  fmt.writeUInt16LE(1, 2);
  fmt.writeUInt32LE(24000, 4);
  const data = Buffer.alloc(samples, 1);
  const chunk = (name: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.write(name, 0, 'ascii');
    head.writeUInt32LE(body.length, 4);
    return Buffer.concat([head, body]);
  };
  const body = Buffer.concat([Buffer.from('WAVE'), chunk('fmt ', fmt), chunk('data', data)]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

describe('transcription models', () => {
  it("keeps only the hosted provider's speech-to-text models", async () => {
    const { fetch } = stubFetch(() =>
      json({ data: [{ id: 'llama-3.3-70b' }, { id: 'whisper-large-v3' }, { id: 'distil-whisper-large-v3-en' }] }),
    );
    const models = await listModels({ provider: 'groq', apiKey: 'k' }, 'transcription', { fetch });
    expect(models.map(({ id }) => id)).toEqual(['whisper-large-v3']);
  });

  it("finds speech-to-text models on the person's own server by type or name", async () => {
    const { fetch } = stubFetch(() =>
      json({
        data: [
          { id: 'llama3' },
          { id: 'whisper-small' },
          { id: 'parakeet', type: 'transcription' },
          { id: 'gpt-realtime-whisper' },
        ],
      }),
    );
    const models = await listModels({ provider: 'openai-compatible', baseUrl: 'http://h/v1' }, 'transcription', {
      fetch,
    });
    expect(models.map(({ id }) => id)).toEqual(['whisper-small', 'parakeet']);
  });

  it('asks OpenRouter for its transcription models, lists Gemini transcribe, and none for others', async () => {
    const openrouter = stubFetch(() => json({ data: [{ id: 'mistralai/voxtral-mini-transcribe-3-0' }] }));
    await listModels({ provider: 'openrouter', apiKey: 'k' }, 'transcription', openrouter);
    expect(openrouter.calls[0]?.url).toBe('https://openrouter.ai/api/v1/models?output_modalities=transcription');
    const google = stubFetch(() =>
      json({ models: [{ name: 'models/gemini-3.5-transcribe' }, { name: 'models/gemini-3-flash' }] }),
    );
    const models = await listModels({ provider: 'google', apiKey: 'k' }, 'transcription', google);
    expect(models.map(({ id }) => id)).toEqual(['gemini-3.5-transcribe']);
    const none = stubFetch(() => json({ data: [] }));
    expect(await listModels({ provider: 'anthropic', apiKey: 'k' }, 'transcription', none)).toEqual([]);
    expect(await listModels({ provider: 'deepseek', apiKey: 'k' }, 'transcription', none)).toEqual([]);
    expect(none.calls).toHaveLength(0);
  });
});

describe('speak', () => {
  it("sends Groq's fixed voice and returns its WAV", async () => {
    const audio = wav();
    const { fetch, calls } = stubFetch(() => new Response(audio, { headers: { 'content-type': 'audio/wav' } }));
    const result = await speak({ provider: 'groq', apiKey: 'gsk' }, 'Hello there.', { fetch });
    expect(result).toEqual({ audio: new Uint8Array(audio), mimeType: 'audio/wav' });
    expect(calls[0]?.url).toBe('https://api.groq.com/openai/v1/audio/speech');
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer gsk');
    expect(JSON.parse(calls[0]?.body ?? '{}')).toEqual({
      model: 'canopylabs/orpheus-v1-english',
      voice: 'troy',
      input: 'Hello there.',
      response_format: 'wav',
    });
  });

  it("reads the base64 WAV of Google's interactions answer", async () => {
    const audio = wav();
    const { fetch, calls } = stubFetch(() =>
      json({
        status: 'completed',
        steps: [{ type: 'model_output', content: [{ type: 'audio', data: audio.toString('base64') }] }],
      }),
    );
    const result = await speak({ provider: 'google', apiKey: 'g' }, 'Hi.', { fetch });
    expect(result.audio).toEqual(new Uint8Array(audio));
    expect(calls[0]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    expect(calls[0]?.headers.get('x-goog-api-key')).toBe('g');
  });

  it('refuses audio that is not a playable WAV', async () => {
    expect(() => checkWav(wav(0), 'Groq')).toThrow('Groq did not return playable audio.');
    expect(() => checkWav(Buffer.from('RIFF....WAVEjunkjunkjunkjunkjunkjunkjunkjunkjunk'), 'Groq')).toThrow();
    const truncated = wav().subarray(0, 40);
    expect(() => checkWav(truncated, 'Groq')).toThrow();
    const { fetch } = stubFetch(() => new Response('not audio', { headers: { 'content-type': 'audio/wav' } }));
    await expect(speak({ provider: 'groq', apiKey: 'k' }, 'Hi.', { fetch })).rejects.toMatchObject({
      code: 'provider',
    });
  });

  it('maps a rejected key, and refuses providers without a voice', async () => {
    const { fetch } = stubFetch(() => json({ error: 'bad key' }, 401));
    await expect(speak({ provider: 'xai', apiKey: 'k' }, 'Hi.', { fetch })).rejects.toMatchObject({ code: 'auth' });
    await expect(speak({ provider: 'openai', apiKey: 'k' }, 'Hi.')).rejects.toMatchObject({ code: 'unsupported' });
  });
});
