import { say } from '@app/text';
import { AiError, httpError, type Label, toAiError } from './errors';
import type { AiOptions } from './types';

export type Answer = { status: number; ok: boolean; text: string; json: unknown };

const TIMEOUT_MS = 20_000;
// A server that a person names could send an endless answer, so at most 5 MiB of one is read.
const MAX_BODY_BYTES = 5 * 1024 * 1024;

// The body of an answer, at most `maxBytes` of it.
export async function readBytes(response: Response, label: Label, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (reader === undefined) return Buffer.alloc(0);
  const tooLarge = async () => {
    await reader.cancel().catch(() => undefined);
    return new AiError('provider', say('providers.answerTooLarge', { provider: label }));
  };
  if (Number(response.headers.get('content-length')) > maxBytes) throw await tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    size += chunk.value.byteLength;
    if (size > maxBytes) throw await tooLarge();
    chunks.push(chunk.value);
  }
  return Buffer.concat(chunks);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// Sends one request with a 20 s limit and reads the whole answer. It rejects with the reason of the caller's signal when
// that aborts, and with an AiError for any other failure. Whether the answer is a success is the caller's to judge.
export async function send(url: string, init: RequestInit, label: Label, options: AiOptions = {}): Promise<Answer> {
  const signals = [AbortSignal.timeout(TIMEOUT_MS), ...(options.signal ? [options.signal] : [])];
  try {
    const response = await (options.fetch ?? fetch)(url, { ...init, signal: AbortSignal.any(signals) });
    const text = new TextDecoder().decode(await readBytes(response, label));
    return { status: response.status, ok: response.ok, text, json: parseJson(text) };
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    throw toAiError(error, label);
  }
}

// Gets a model list. An address without one says nothing about any model, so a 404 is not reported as a missing model.
export async function getModelList(
  url: string,
  headers: Record<string, string>,
  label: Label,
  options: AiOptions = {},
): Promise<unknown> {
  const answer = await send(url, { headers: { accept: 'application/json', ...headers } }, label, options);
  if (answer.status === 404) {
    throw new AiError('not_found', say('providers.noModelList', { provider: label }));
  }
  if (!answer.ok) throw httpError(answer.status, answer.text, label);
  if (answer.json === undefined) throw new AiError('provider', say('providers.modelListUnread', { provider: label }));
  return answer.json;
}
