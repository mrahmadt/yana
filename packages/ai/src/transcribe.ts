import { say } from '@app/text';
import { AiError, httpError, isRecord, toAiError } from './errors';
import { readBytes } from './http';
import { hasTranscription } from './list-models';
import { KEY_PROVIDERS } from './providers';
import type { AiOptions, Credential } from './types';

const TIMEOUT_MS = 120_000;

// The words of a recording in the M4A format, '' when nobody speaks in it. The model finds the language itself. Every
// provider takes the file as OpenAI does, except Google, which takes it inside JSON.
export async function transcribe(
  credential: Credential,
  model: string,
  audio: Uint8Array<ArrayBuffer>,
  options: AiOptions = {},
): Promise<string> {
  const provider = KEY_PROVIDERS.find(({ id }) => id === credential.provider);
  if (!provider || 'tokens' in credential || !hasTranscription(provider.id))
    throw new AiError('unsupported', say('providers.writesNoSpeech'));
  const label = provider.kind === 'server' ? say('providers.theServer') : provider.label;
  const baseUrl = (provider.baseUrl ?? credential.baseUrl?.trim() ?? '').replace(/\/+$/, '');
  const apiKey = credential.apiKey?.trim();
  if (!baseUrl) throw new AiError('provider', say('providers.noAddress'));
  if (!apiKey && provider.kind === 'api_key') throw new AiError('auth', say('providers.noKey', { provider: label }));

  const google = provider.id === 'google';
  const headers: Record<string, string> = { accept: 'application/json' };
  if (google) Object.assign(headers, { 'x-goog-api-key': apiKey, 'content-type': 'application/json' });
  else if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  let body: string | FormData;
  if (google) {
    const data = Buffer.from(audio).toString('base64');
    body = JSON.stringify({ model, input: [{ type: 'audio', data, mime_type: 'audio/m4a' }] });
  } else {
    body = new FormData();
    body.append('model', model);
    // xAI reads only the fields that come before the file.
    body.append('file', new Blob([audio], { type: 'audio/mp4' }), 'speech.m4a');
  }
  const path = google ? 'interactions' : provider.id === 'xai' ? 'stt' : 'audio/transcriptions';
  try {
    const response = await (options.fetch ?? fetch)(`${baseUrl}/${path}`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(options.signal ? [options.signal] : [])]),
      headers,
      body,
    });
    const answer = (await readBytes(response, label)).toString('utf8');
    if (!response.ok) throw httpError(response.status, answer, label);
    const text = wordsOf(google, answer);
    if (text === null) throw new AiError('provider', say('providers.noTranscript', { provider: label }));
    return text.trim();
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    throw toAiError(error, label);
  }
}

function wordsOf(google: boolean, answer: string): string | null {
  let result: unknown;
  try {
    result = JSON.parse(answer);
  } catch {
    return null;
  }
  if (!isRecord(result)) return null;
  if (!google) return typeof result.text === 'string' ? result.text : null;
  if (result.status !== 'completed' || !Array.isArray(result.steps)) return null;
  return result.steps
    .filter((step) => isRecord(step) && step.type === 'model_output' && Array.isArray(step.content))
    .flatMap((step) => step.content as unknown[])
    .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
    .join('');
}
