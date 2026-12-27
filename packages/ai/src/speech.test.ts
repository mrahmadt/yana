import { describe, expect, it } from 'vitest';
import { listModels } from './ai';
import { checkWav, listVoices, speak } from './speech';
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

  it("puts Google's streamed sound together as a WAV", async () => {
    const part = (data: string, finishReason?: string) =>
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/l16; rate=24000; channels=1', data } }] }, finishReason }] })}\r\n\r\n`;
    const streamed = (end?: string) =>
      stubFetch(({ url }) =>
        url.includes(':streamGenerateContent')
          ? new Response(part('AQID') + part('BAUG', end), { headers: { 'content-type': 'text/event-stream' } })
          : json({ error: 'busy' }, 500),
      );
    const { fetch, calls } = streamed('STOP');
    const { audio } = await speak({ provider: 'google', apiKey: 'g' }, 'Hi.', { fetch, voice: 'Puck' });
    expect([...audio.slice(44)]).toEqual([1, 2, 3, 4, 5, 6]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers.get('x-goog-api-key')).toBe('g');
    expect(calls[0]?.body).toContain('"voiceName":"Puck"');
    // A sound that broke off is not read: the other way is asked.
    const cut = streamed('MAX_TOKENS');
    await expect(speak({ provider: 'google', apiKey: 'g' }, 'Hi.', cut)).rejects.toBeInstanceOf(Error);
    expect(cut.calls).toHaveLength(2);
  });

  it("reads the base64 WAV of Google's interactions answer when the streamed one is refused", async () => {
    const audio = wav();
    const { fetch, calls } = stubFetch(({ url }) => {
      if (url.includes(':streamGenerateContent')) return json({ error: 'quota' }, 429);
      return json({
        status: 'completed',
        steps: [{ type: 'model_output', content: [{ type: 'audio', data: audio.toString('base64') }] }],
      });
    });
    const result = await speak({ provider: 'google', apiKey: 'g' }, 'Hi.', { fetch });
    expect(result.audio).toEqual(new Uint8Array(audio));
    expect(calls[1]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    expect(calls[1]?.headers.get('x-goog-api-key')).toBe('g');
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

describe('voices', () => {
  const body = (call: { body: string }) => JSON.parse(call.body);
  const voiced = (provider: string, voice?: string) => {
    const { fetch, calls } = stubFetch(() =>
      provider === 'google'
        ? json({
            status: 'completed',
            steps: [{ type: 'model_output', content: [{ type: 'audio', data: wav().toString('base64') }] }],
          })
        : provider === 'mistral'
          ? json({ audio_data: wav().toString('base64') })
          : provider === 'xai'
            ? json({ content_type: 'audio/wav', audio: wav().toString('base64') })
            : new Response(wav(), { headers: { 'content-type': 'audio/wav' } }),
    );
    return { run: () => speak({ provider, apiKey: 'k' }, 'Hi.', { fetch, voice }), calls };
  };

  it("puts the chosen voice in each provider's own field", async () => {
    const google = voiced('google', 'achernar');
    await google.run();
    expect(body(google.calls[1] ?? { body: '' }).generation_config).toEqual({ speech_config: [{ voice: 'achernar' }] });
    const openrouter = voiced('openrouter', 'Puck');
    await openrouter.run();
    expect(body(openrouter.calls[0] ?? { body: '' }).voice).toBe('Puck');
    const xai = voiced('xai', 'leo');
    await xai.run();
    expect(body(xai.calls[0] ?? { body: '' }).voice_id).toBe('leo');
    const mistral = voiced('mistral', 'voice_478');
    await mistral.run();
    expect(body(mistral.calls[0] ?? { body: '' }).voice_id).toBe('voice_478');
  });

  it('speaks a Groq voice with the model that has it', async () => {
    const saudi = voiced('groq', 'noura');
    await saudi.run();
    expect(body(saudi.calls[0] ?? { body: '' })).toMatchObject({
      model: 'canopylabs/orpheus-arabic-saudi',
      voice: 'noura',
    });
    const english = voiced('groq', 'hannah');
    await english.run();
    expect(body(english.calls[0] ?? { body: '' })).toMatchObject({
      model: 'canopylabs/orpheus-v1-english',
      voice: 'hannah',
    });
  });

  it("lists Groq's written voices without a call", async () => {
    const { fetch, calls } = stubFetch(() => json({}));
    const voices = await listVoices({ provider: 'groq', apiKey: 'k' }, { fetch });
    expect(calls).toHaveLength(0);
    expect(voices).toHaveLength(12);
    expect(voices[0]).toEqual({ id: 'abdullah', name: 'Abdullah', description: 'Male' });
    expect(voices.find((voice) => voice.id === 'troy')).toEqual({ id: 'troy', name: 'Troy', description: 'Male' });
  });

  it("follows Google's pages, sorted by name, with gender and the persona's first words", async () => {
    const { fetch, calls } = stubFetch((call) =>
      call.url.includes('page_token=next')
        ? json({ voices: [{ id: 'ar-001-tutor-1', display_name: 'Tutor 1', gender: 'female' }] })
        : json({
            voices: [
              {
                id: 'achernar',
                display_name: 'Achernar',
                gender: 'female',
                persona: 'High-Trust Advisor / Authoritative Advisor (Lawyer)',
              },
              { id: 'plain' },
            ],
            next_page_token: 'next',
          }),
    );
    const voices = await listVoices({ provider: 'google', apiKey: 'g' }, { fetch });
    expect(calls.map((call) => call.url)).toEqual([
      'https://generativelanguage.googleapis.com/v1beta/voices?page_size=1000',
      'https://generativelanguage.googleapis.com/v1beta/voices?page_size=1000&page_token=next',
    ]);
    expect(calls[0]?.headers.get('x-goog-api-key')).toBe('g');
    expect(voices).toEqual([
      { id: 'achernar', name: 'Achernar', description: 'Female, High-Trust Advisor' },
      { id: 'plain', name: 'plain', description: '' },
      { id: 'ar-001-tutor-1', name: 'Tutor 1', description: 'Female' },
    ]);
  });

  it("follows Mistral's pages and speaks a preset by its slug", async () => {
    const { fetch, calls } = stubFetch((call) =>
      call.url.includes('page_token=')
        ? json({ data: [{ id: 'f3a1', slug: null, name: 'My voice', gender: null }], next_page_token: null })
        : json({
            data: [{ id: 'uuid-1', slug: 'voice_478', name: 'Sheila', gender: 'female' }],
            next_page_token: 'c2',
          }),
    );
    const voices = await listVoices({ provider: 'mistral', apiKey: 'm' }, { fetch });
    expect(calls[0]?.url).toBe('https://api.mistral.ai/v2/audio/voices?page_size=100&type=all');
    expect(calls[1]?.url).toBe('https://api.mistral.ai/v2/audio/voices?page_size=100&type=all&page_token=c2');
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer m');
    expect(voices).toEqual([
      { id: 'f3a1', name: 'My voice', description: '' },
      { id: 'voice_478', name: 'Sheila', description: 'Female' },
    ]);
  });

  it("reads xAI's and OpenRouter's lists, and reports a failed one", async () => {
    const xai = stubFetch(() => json({ voices: [{ voice_id: 'eve', name: 'Eve', language: 'en' }] }));
    expect(await listVoices({ provider: 'xai', apiKey: 'x' }, xai)).toEqual([
      { id: 'eve', name: 'Eve', description: '' },
    ]);
    expect(xai.calls[0]?.url).toBe('https://api.x.ai/v1/tts/voices');
    const openrouter = stubFetch(() =>
      json({ supported_parameters: { voice: { type: 'string', enum: ['Puck', 'Kore'] } } }),
    );
    expect((await listVoices({ provider: 'openrouter', apiKey: 'o' }, openrouter)).map((voice) => voice.id)).toEqual([
      'Kore',
      'Puck',
    ]);
    expect(openrouter.calls[0]?.url).toBe(
      'https://openrouter.ai/api/v1/audio/speech/models/google/gemini-3.8-flash-lite-tts',
    );
    const failed = stubFetch(() => json({ error: 'bad key' }, 401));
    await expect(listVoices({ provider: 'xai', apiKey: 'x' }, failed)).rejects.toMatchObject({ code: 'auth' });
    await expect(listVoices({ provider: 'openai', apiKey: 'k' })).rejects.toMatchObject({ code: 'unsupported' });
  });
});
