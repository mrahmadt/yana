import { AiError, httpError, isRecord, toAiError } from './errors';
import { readBytes } from './http';
import { KEY_PROVIDERS } from './providers';
import type { AiOptions, Credential } from './types';

export const SPEECH_PROVIDERS: readonly string[] = ['google', 'xai', 'groq', 'mistral', 'openrouter'];

const MAX_WAV = 8 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

// The fixed model and voice of each provider, as the archive used them.
function speechBody(provider: string, text: string) {
  switch (provider) {
    case 'google':
      return {
        model: 'gemini-3.8-flash-lite-tts',
        store: false,
        input: [{ type: 'user_input', content: [{ type: 'text', text }] }],
        response_format: { type: 'audio', mime_type: 'audio/wav' },
        generation_config: { speech_config: [{ voice: 'Kore' }] },
      };
    case 'xai':
      return { text, voice_id: 'eve', language: 'auto', output_format: { codec: 'wav' } };
    case 'groq':
      return { model: 'canopylabs/orpheus-v1-english', voice: 'troy', input: text, response_format: 'wav' };
    case 'mistral':
      return {
        model: 'voxtral-mini-tts-3-0',
        voice_id: 'gb_jane_neutral',
        input: text,
        response_format: 'wav',
        stream: false,
      };
    default:
      return {
        model: 'google/gemini-3.8-flash-lite-tts',
        voice: 'Kore',
        input: text,
        response_format: 'wav',
        output_delivery: 'stream',
      };
  }
}

function notPlayable(label: string): AiError {
  return new AiError('provider', `${label} did not return playable audio.`);
}

// The bytes, once they are a WAV file with a format and a non-empty data chunk.
export function checkWav(bytes: Buffer, label: string): Uint8Array {
  if (
    bytes.length <= 44 ||
    bytes.length > MAX_WAV ||
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw notPlayable(label);
  }
  let format = false;
  let samples = false;
  for (let offset = 12; offset + 8 <= bytes.length; ) {
    const chunk = bytes.toString('ascii', offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    if (offset + 8 + length > bytes.length) throw notPlayable(label);
    if (chunk === 'fmt ' && length >= 16) format = true;
    if (chunk === 'data' && length > 0) samples = true;
    offset += 8 + length + (length % 2);
  }
  if (!format || !samples) throw notPlayable(label);
  return new Uint8Array(bytes);
}

// The WAV in an answer: the body itself, or base64 in the JSON that Google, Mistral and xAI send.
function audioOf(provider: string, bytes: Buffer, binary: boolean, label: string): Uint8Array {
  if (binary) return checkWav(bytes, label);
  let result: unknown;
  try {
    result = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw notPlayable(label);
  }
  if (!isRecord(result)) throw notPlayable(label);
  if (provider === 'mistral' && typeof result.audio_data === 'string') {
    return checkWav(Buffer.from(result.audio_data, 'base64'), label);
  }
  if (provider === 'xai' && result.content_type === 'audio/wav' && typeof result.audio === 'string') {
    return checkWav(Buffer.from(result.audio, 'base64'), label);
  }
  if (provider === 'google' && result.status === 'completed' && Array.isArray(result.steps)) {
    const parts = result.steps
      .filter((step) => isRecord(step) && step.type === 'model_output' && Array.isArray(step.content))
      .flatMap((step) => step.content as unknown[])
      .filter((part) => isRecord(part) && part.type === 'audio');
    const [part] = parts;
    if (parts.length === 1 && isRecord(part) && typeof part.data === 'string') {
      return checkWav(Buffer.from(part.data, 'base64'), label);
    }
  }
  throw notPlayable(label);
}

// Reads `text` aloud with the provider's fixed voice, as a WAV file.
export async function speak(
  credential: Credential,
  text: string,
  options: AiOptions = {},
): Promise<{ audio: Uint8Array; mimeType: 'audio/wav' }> {
  const provider = KEY_PROVIDERS.find(({ id }) => id === credential.provider);
  const apiKey = 'apiKey' in credential ? credential.apiKey?.trim() : undefined;
  if (provider?.baseUrl == null || !SPEECH_PROVIDERS.includes(provider.id)) {
    throw new AiError('unsupported', 'This connection cannot read text aloud.');
  }
  const { id, label, baseUrl } = provider;
  if (!apiKey) throw new AiError('auth', `The ${label} connection has no API key.`);
  const groq = id === 'groq';
  const mistral = id === 'mistral';
  if (!text.trim() || text.length > (groq ? 200 : 4000)) {
    throw new AiError('unsupported', 'The text is empty or too long to read aloud.');
  }
  // Groq's and Mistral's voices read bracketed words as directions.
  if ((groq || mistral) && /[[\]]/.test(text)) {
    throw new AiError('unsupported', 'The text has brackets, which this voice reads as directions.');
  }
  const google = id === 'google';
  const path = google ? 'interactions' : id === 'xai' ? 'tts' : 'audio/speech';
  const signals = [AbortSignal.timeout(TIMEOUT_MS), ...(options.signal ? [options.signal] : [])];
  try {
    const response = await (options.fetch ?? fetch)(`${baseUrl}/${path}`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any(signals),
      headers: {
        ...(google ? { 'x-goog-api-key': apiKey } : { authorization: `Bearer ${apiKey}` }),
        'content-type': 'application/json',
        accept:
          google || mistral ? 'application/json' : id === 'openrouter' ? 'audio/wav' : 'audio/wav, application/json',
      },
      body: JSON.stringify(speechBody(id, text)),
    });
    if (!response.ok) throw httpError(response.status, await response.text().catch(() => ''), label);
    const mime = response.headers.get('content-type')?.split(';')[0];
    const binary = (!google && !mistral && mime === 'audio/wav') || (groq && mime === 'application/octet-stream');
    if (((groq || id === 'openrouter') && !binary) || (mistral && mime !== 'application/json')) {
      await response.body?.cancel().catch(() => undefined);
      throw notPlayable(label);
    }
    // JSON carries the audio as base64, a third larger.
    const bytes = await readBytes(response, label, binary ? MAX_WAV : MAX_WAV * 2);
    return { audio: audioOf(id, bytes, binary, label), mimeType: 'audio/wav' };
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    throw toAiError(error, label);
  }
}
