import { AiError, httpError, isRecord, toAiError } from './errors';
import { readBytes, send } from './http';
import { KEY_PROVIDERS } from './providers';
import type { AiOptions, Credential } from './types';

export const SPEECH_PROVIDERS: readonly string[] = ['google', 'xai', 'groq', 'mistral', 'openrouter'];

// A voice a connection offers. `description`: a few words about it, or ''.
export type Voice = { id: string; name: string; description: string };

const MAX_WAV = 8 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

// Groq lists no voices, so its voices are written here, each set with the model that speaks it.
const GROQ_MODELS: { model: string; voices: [string, string][] }[] = [
  {
    model: 'canopylabs/orpheus-v1-english',
    voices: [
      ['autumn', 'Female'],
      ['diana', 'Female'],
      ['hannah', 'Female'],
      ['austin', 'Male'],
      ['daniel', 'Male'],
      ['troy', 'Male'],
    ],
  },
  {
    model: 'canopylabs/orpheus-arabic-saudi',
    voices: [
      ['abdullah', 'Male'],
      ['fahad', 'Male'],
      ['sultan', 'Male'],
      ['lulwa', 'Female'],
      ['noura', 'Female'],
      ['aisha', 'Female'],
    ],
  },
];

const groqModel = (voice: string) =>
  GROQ_MODELS.find((item) => item.voices.some(([id]) => id === voice))?.model ?? 'canopylabs/orpheus-v1-english';

// Each provider's model, with `voice` or its standard voice, as the archive used them.
function speechBody(provider: string, text: string, voice: string | undefined) {
  switch (provider) {
    case 'google':
      return {
        model: 'gemini-3.8-flash-lite-tts',
        store: false,
        input: [{ type: 'user_input', content: [{ type: 'text', text }] }],
        response_format: { type: 'audio', mime_type: 'audio/wav' },
        generation_config: { speech_config: [{ voice: voice ?? 'Kore' }] },
      };
    case 'xai':
      return { text, voice_id: voice ?? 'eve', language: 'auto', output_format: { codec: 'wav' } };
    case 'groq':
      return { model: groqModel(voice ?? 'troy'), voice: voice ?? 'troy', input: text, response_format: 'wav' };
    case 'mistral':
      return {
        model: 'voxtral-mini-tts-3-0',
        voice_id: voice ?? 'gb_jane_neutral',
        input: text,
        response_format: 'wav',
        stream: false,
      };
    default:
      return {
        model: 'google/gemini-3.8-flash-lite-tts',
        voice: voice ?? 'Kore',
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

// The provider of a connection that can speak, and its API key.
function speaker(credential: Credential) {
  const provider = KEY_PROVIDERS.find(({ id }) => id === credential.provider);
  const apiKey = 'apiKey' in credential ? credential.apiKey?.trim() : undefined;
  if (provider?.baseUrl == null || !SPEECH_PROVIDERS.includes(provider.id)) {
    throw new AiError('unsupported', 'This connection cannot read text aloud.');
  }
  if (!apiKey) throw new AiError('auth', `The ${provider.label} connection has no API key.`);
  return { id: provider.id, label: provider.label, baseUrl: provider.baseUrl, apiKey };
}

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

// Gets one page of a voice list, as JSON.
async function voicePage(
  url: string,
  headers: Record<string, string>,
  label: string,
  options: AiOptions,
): Promise<Record<string, unknown>> {
  const answer = await send(
    url,
    { headers: { accept: 'application/json', ...headers }, redirect: 'error' },
    label,
    options,
  );
  if (!answer.ok) throw httpError(answer.status, answer.text, label);
  if (!isRecord(answer.json)) throw new AiError('provider', `${label} sent a voice list that could not be read.`);
  return answer.json;
}

// The voices a connection can read aloud with, sorted by name. Google and Mistral send theirs in pages.
export async function listVoices(credential: Credential, options: AiOptions = {}): Promise<Voice[]> {
  const { id, label, baseUrl, apiKey } = speaker(credential);
  const bearer = { authorization: `Bearer ${apiKey}` };
  const voices: Voice[] = [];
  const pages = async (first: string, read: (page: Record<string, unknown>) => unknown) => {
    // A provider that keeps sending pages is stopped after 20.
    for (let url: string | null = first, count = 0; url && count < 20; count++) {
      const page = await voicePage(url, id === 'google' ? { 'x-goog-api-key': apiKey } : bearer, label, options);
      const token = str(read(page));
      url = token ? `${first}&page_token=${encodeURIComponent(token)}` : null;
    }
  };
  switch (id) {
    case 'google':
      await pages(`${baseUrl}/voices?page_size=1000`, (page) => {
        for (const voice of Array.isArray(page.voices) ? page.voices : []) {
          if (!isRecord(voice) || !str(voice.id)) continue;
          // The persona's first words, such as "Storyteller & Narrator".
          const persona = str(voice.persona).split(/ \/ | \(| \|/)[0] ?? '';
          const description = [capital(str(voice.gender)), persona].filter(Boolean).join(', ');
          voices.push({ id: str(voice.id), name: str(voice.display_name) || str(voice.id), description });
        }
        return page.next_page_token;
      });
      break;
    case 'mistral':
      await pages(`${baseUrl.replace(/\/v1$/, '/v2')}/audio/voices?page_size=100&type=all`, (page) => {
        for (const voice of Array.isArray(page.data) ? page.data : []) {
          // A preset is spoken by its slug; a voice of the person's own has none, and is spoken by its id.
          const voiceId = isRecord(voice) ? str(voice.slug) || str(voice.id) : '';
          if (!isRecord(voice) || !voiceId) continue;
          voices.push({ id: voiceId, name: str(voice.name) || voiceId, description: capital(str(voice.gender)) });
        }
        return page.next_page_token;
      });
      break;
    case 'xai': {
      const page = await voicePage(`${baseUrl}/tts/voices`, bearer, label, options);
      for (const voice of Array.isArray(page.voices) ? page.voices : []) {
        if (!isRecord(voice) || !str(voice.voice_id)) continue;
        voices.push({ id: str(voice.voice_id), name: str(voice.name) || str(voice.voice_id), description: '' });
      }
      break;
    }
    case 'openrouter': {
      const page = await voicePage(
        `${baseUrl}/audio/speech/models/google/gemini-3.8-flash-lite-tts`,
        bearer,
        label,
        options,
      );
      const parameters = isRecord(page.supported_parameters) ? page.supported_parameters : {};
      const voice = isRecord(parameters.voice) ? parameters.voice : {};
      for (const name of Array.isArray(voice.enum) ? voice.enum : []) {
        if (str(name)) voices.push({ id: str(name), name: str(name), description: '' });
      }
      break;
    }
    default:
      for (const { voices: set } of GROQ_MODELS)
        for (const [voice, description] of set) voices.push({ id: voice, name: capital(voice), description });
  }
  if (voices.length === 0) throw new AiError('provider', `${label} sent no voices.`);
  return voices.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

// Reads `text` aloud with `voice`, else the provider's standard voice, as a WAV file.
export async function speak(
  credential: Credential,
  text: string,
  options: AiOptions & { voice?: string } = {},
): Promise<{ audio: Uint8Array; mimeType: 'audio/wav' }> {
  const { id, label, baseUrl, apiKey } = speaker(credential);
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
      body: JSON.stringify(speechBody(id, text, options.voice)),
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
